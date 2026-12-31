const crypto = require('crypto');
const { withTransaction, getPool, toSqlDate } = require('../config/db');
const { newId, assertObjectId } = require('../utils/ids');
const { ValidationError } = require('../utils/errors');
const Product = require('../models/Product');
const Pricing = require('../models/Pricing');
const Order = require('../models/Order');
const razorpay = require('./razorpay');
const emails = require('./orderEmails');
const { paise, quote } = require('./pricing');
const { LABELS, rank, nextStatus, customerCanCancel, adminCanCancel } = require('./orderStatus');

const httpError = (status, message) => Object.assign(new Error(message), { status });
const clean = (v, max) => String(v ?? '').trim().slice(0, max);

const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

function customerFields(body) {
  const f = {
    customer_name: clean(body.fullName, 191), customer_email: clean(body.email, 191).toLowerCase(),
    customer_phone: clean(body.phone, 20).replace(/[\s-]/g, ''), address: clean(body.address, 1000),
    city: clean(body.city, 100), state: clean(body.state, 100), pincode: clean(body.pincode, 10), notes: clean(body.notes, 1000),
  };
  const errors = [];
  if (f.customer_name.length < 2) errors.push('Enter your full name.');
  if (!f.customer_email) errors.push('Email address is required.');
  else if (String(body.email).trim().length > 191 || !EMAIL.test(f.customer_email)) errors.push('Enter a valid email address, for example name@example.com.');
  if (!/^(\+91|91|0)?[6-9]\d{9}$/.test(f.customer_phone)) errors.push('Enter a valid 10 digit mobile number.');
  if (f.address.length < 10) errors.push('Enter your complete address.');
  if (!f.city) errors.push('Enter your city.');
  if (!f.state) errors.push('Enter your state.');
  if (!/^[1-9]\d{5}$/.test(f.pincode)) errors.push('Enter a valid 6 digit PIN code.');
  if (errors.length) throw new ValidationError(errors);
  return f;
}

async function priceRequest(productId, quantity, colour, conn) {
  const product = await Product.findById(productId, conn);
  const pricing = product ? await Pricing.find(product._id, conn) : null;
  const q = quote(product, pricing, quantity);
  let chosen = null;
  if (product.colors.length) {
    chosen = product.colors.find((c) => c.name === colour);
    if (!chosen) throw new ValidationError('Please choose a colour.');
  }
  return { product, quote: q, colour: chosen?.name || '', image: chosen?.images?.[0] || product.images[0] || '' };
}

const orderNumber = () => `JKW-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

// The same checkoutKey from the same customer always returns the same order.
async function createOrder(userId, body) {
  const checkoutKey = clean(body.checkoutKey, 64);
  if (checkoutKey.length < 8) throw new ValidationError('Missing checkout reference. Please reload the page.');
  const existing = async () => {
    const [rows] = await getPool().execute('SELECT id FROM orders WHERE user_id = ? AND checkout_key = ?', [userId, checkoutKey]);
    return rows[0] ? Order.findById(rows[0].id) : null;
  };
  const before = await existing();
  if (before) return before;
  const fields = customerFields(body);
  try {
    const order = await withTransaction(async (conn) => {
      const p = await priceRequest(assertObjectId(body.productId), body.quantity, body.colour, conn);
      const id = newId();
      const row = { id, order_number: orderNumber(), user_id: userId, checkout_key: checkoutKey,
        subtotal: p.quote.subtotal, delivery_charge: p.quote.delivery, total: p.quote.total, ...fields };
      const keys = Object.keys(row);
      await conn.execute(`INSERT INTO orders (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map((k) => row[k]));
      await conn.execute(
        'INSERT INTO order_items (order_id, product_id, product_name, colour, image_url, price_unit, unit_price, quantity, line_total) VALUES (?,?,?,?,?,?,?,?,?)',
        [id, p.product._id, p.product.name, p.colour, p.image, p.quote.unit, p.quote.unitPrice, p.quote.quantity, p.quote.subtotal]);
      await Order.addHistory(conn, id, 'placed', 'customer');
      const created = await Order.findById(id, conn);
      await emails.toCustomer(conn, created, 'placed');
      return created;
    });
    emails.kick();
    return order;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') { const again = await existing(); if (again) return again; }
    throw err;
  }
}

/* ---------------- refunds ---------------- */

// Writes the refund intent inside the caller's transaction. One live refund per payment.
async function reserveRefund(conn, order, paymentId, amount, reason) {
  const [live] = await conn.execute("SELECT id FROM refunds WHERE razorpay_payment_id = ? AND status <> 'failed' FOR UPDATE", [paymentId]);
  if (live.length) return null;
  const id = newId();
  await conn.execute('INSERT INTO refunds (id, order_id, razorpay_payment_id, amount, reason) VALUES (?,?,?,?,?)',
    [id, order._id, paymentId, amount, clean(reason, 500)]);
  if (paymentId === order.razorpayPaymentId) await Order.update(conn, order._id, { refund_status: 'initiated' });
  return { id, paymentId, amount };
}

// Applies what Razorpay says about a refund. Safe to call repeatedly.
async function applyRefund(refundRowId, entity) {
  await withTransaction(async (conn) => {
    const [[first]] = await conn.execute('SELECT order_id FROM refunds WHERE id = ?', [refundRowId]);
    if (!first) return;
    const order = await Order.findById(first.order_id, conn, true);
    const [[row]] = await conn.execute('SELECT * FROM refunds WHERE id = ? FOR UPDATE', [refundRowId]);
    const status = ['processed', 'failed'].includes(entity.status) ? entity.status : 'pending';
    if (row.status === 'processed' || (row.status === status && row.razorpay_refund_id)) return;
    await conn.execute('UPDATE refunds SET razorpay_refund_id = ?, status = ?, error = NULL WHERE id = ?', [entity.id, status, refundRowId]);
    const main = row.razorpay_payment_id === order.razorpayPaymentId;
    if (main) {
      await Order.update(conn, order._id, { refund_status: status === 'pending' ? 'initiated' : status,
        ...(status === 'processed' ? { payment_status: 'refunded' } : {}) });
      await Order.addHistory(conn, order._id, `refund_${status}`, 'razorpay', entity.id);
    }
    const fresh = await Order.findById(order._id, conn);
    if (status !== 'failed') await emails.toCustomer(conn, fresh, 'refund_initiated', `:${entity.id}`);
    if (status === 'processed') await emails.toCustomer(conn, fresh, 'refund_completed', `:${entity.id}`);
    if (status === 'failed') await emails.toAdmin(conn, fresh, `refundfail:${entity.id}`, 'Refund failed', 'Please retry this refund from the admin panel.');
  });
  emails.kick();
}

async function failRefund(refund, message) {
  await withTransaction(async (conn) => {
    const [[row]] = await conn.execute('SELECT order_id, razorpay_payment_id FROM refunds WHERE id = ?', [refund.id]);
    const order = await Order.findById(row.order_id, conn, true);
    await conn.execute("UPDATE refunds SET status='failed', error=? WHERE id=?", [String(message).slice(0, 500), refund.id]);
    if (row.razorpay_payment_id === order.razorpayPaymentId) await Order.update(conn, order._id, { refund_status: 'failed' });
    await emails.toAdmin(conn, order, `refundfail:${refund.id}`, 'Refund failed', `Razorpay rejected the refund: ${message}`);
  });
}

// Checks Razorpay for an existing refund before creating one, so a timeout can never cause a double refund.
async function sendRefund(refund) {
  try {
    const rzp = razorpay.getClient();
    const list = await rzp.payments.fetchMultipleRefund(refund.paymentId, {});
    let entity = (list.items || []).find((r) => r.notes?.refund_ref === refund.id);
    if (!entity) entity = await rzp.payments.refund(refund.paymentId, { amount: paise(refund.amount), notes: { refund_ref: refund.id } });
    await applyRefund(refund.id, entity);
  } catch (err) {
    const message = err.error?.description || err.message;
    // A definite rejection is marked failed. Network errors stay "initiating" and can be re-checked by the admin.
    if (err.statusCode >= 400 && err.statusCode < 500 && err.statusCode !== 429) await failRefund(refund, message);
    else console.error('Refund not confirmed yet:', message);
  }
}

// Admin "start / retry / check refund" button.
async function refundOrder(orderId) {
  const refund = await withTransaction(async (conn) => {
    const order = await Order.findById(orderId, conn, true);
    if (!order) throw httpError(404, 'Order not found');
    if (order.status !== 'cancelled') throw new ValidationError('Cancel the order before refunding it.');
    if (!order.razorpayPaymentId || order.paymentStatus !== 'paid') throw new ValidationError('There is no captured payment left to refund.');
    const [live] = await conn.execute("SELECT id, amount FROM refunds WHERE razorpay_payment_id = ? AND status <> 'failed'", [order.razorpayPaymentId]);
    if (live.length) return { id: live[0].id, paymentId: order.razorpayPaymentId, amount: Number(live[0].amount) };
    return reserveRefund(conn, order, order.razorpayPaymentId, order.total, order.cancelReason || 'Cancelled by admin');
  });
  await sendRefund(refund);
}

/* ---------------- payments ---------------- */

async function startPayment(userId, orderId) {
  const order = await Order.findById(assertObjectId(orderId));
  if (!order || order.userId !== userId) throw httpError(404, 'Order not found');
  if (order.status !== 'placed' || !['pending', 'failed'].includes(order.paymentStatus)) throw new ValidationError('This order cannot be paid.');
  const item = order.items[0];
  if (!item.productId) throw new ValidationError('This product is no longer available.');
  // Re-check stock and price before taking money.
  const current = await priceRequest(item.productId, item.quantity, item.colour);
  if (paise(current.quote.total) !== paise(order.total)) throw new ValidationError('The price has changed. Please place a new order.');
  let rzpOrderId = order.razorpayOrderId;
  if (!rzpOrderId) {
    const rzpOrder = await razorpay.getClient().orders.create({ amount: paise(order.total), currency: 'INR', receipt: order.orderNumber, notes: { order_id: order._id } });
    await getPool().execute('UPDATE orders SET razorpay_order_id = ? WHERE id = ? AND razorpay_order_id IS NULL', [rzpOrder.id, order._id]);
    rzpOrderId = (await Order.findById(order._id)).razorpayOrderId;
  }
  return { keyId: process.env.RAZORPAY_KEY_ID, razorpayOrderId: rzpOrderId, amount: paise(order.total), currency: 'INR', order };
}

async function recordPayment(conn, order, payment, status) {
  // A captured payment is never downgraded by a late "failed" event.
  await conn.execute(
    `INSERT INTO payments (razorpay_payment_id, order_id, razorpay_order_id, amount, status, method, error) VALUES (?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE status = IF(status = 'captured', status, VALUES(status)), method = VALUES(method), error = VALUES(error)`,
    [payment.id, order._id, order.razorpayOrderId, payment.amount / 100, status, payment.method || null, payment.error_description?.slice(0, 500) || null]);
}

// The only place an order becomes paid. Called by both /verify and the webhook; duplicates do nothing.
// `payment` must come from Razorpay (API fetch or signed webhook), never from the browser.
async function settleCapturedPayment(payment) {
  let refund = null;
  const found = await Order.findBy('razorpay_order_id', payment.order_id || '');
  if (!found) return null;
  await withTransaction(async (conn) => {
    refund = null;
    const order = await Order.findById(found._id, conn, true);
    if (payment.status !== 'captured' || payment.currency !== 'INR' || payment.amount !== paise(order.total)) throw new ValidationError('Payment does not match this order.');
    if (order.razorpayPaymentId === payment.id) return;
    await recordPayment(conn, order, payment, 'captured');

    if (order.razorpayPaymentId) { // a second successful payment for the same order
      refund = await reserveRefund(conn, order, payment.id, order.total, 'Duplicate payment');
      return;
    }
    await Order.update(conn, order._id, { payment_status: 'paid', razorpay_payment_id: payment.id, paid_at: toSqlDate(new Date()) });
    order.razorpayPaymentId = payment.id;

    let reason = order.status === 'cancelled' ? 'Payment received after cancellation' : null;
    const item = order.items[0];
    let stockRow = null;
    if (!reason) {
      [[stockRow]] = await conn.execute('SELECT stock, name FROM products WHERE id = ? FOR UPDATE', [item.productId || '']);
      if (!stockRow || Number(stockRow.stock) < item.quantity) reason = 'Item went out of stock before payment completed';
    }
    if (reason) {
      await Order.update(conn, order._id, { status: 'cancelled', cancel_reason: order.cancelReason || reason, cancelled_by: order.cancelledBy || 'system' });
      await Order.addHistory(conn, order._id, 'cancelled', 'system', reason);
      refund = await reserveRefund(conn, order, payment.id, order.total, reason);
      const cancelled = await Order.findById(order._id, conn);
      await emails.toCustomer(conn, cancelled, 'cancelled');
      await emails.toAdmin(conn, cancelled, 'autocancel', 'Paid order auto-cancelled', reason);
      return;
    }
    const left = Math.round((Number(stockRow.stock) - item.quantity) * 100) / 100;
    await conn.execute('UPDATE products SET stock = ? WHERE id = ?', [left, item.productId]);
    await Order.update(conn, order._id, { status: 'confirmed', stock_deducted: 1 });
    await Order.addHistory(conn, order._id, 'confirmed', 'system', 'Payment verified');
    const paid = await Order.findById(order._id, conn);
    await emails.toCustomer(conn, paid, 'confirmed');
    await emails.toAdmin(conn, paid, 'new', 'New Order Notification');
    const threshold = Number(process.env.LOW_STOCK_THRESHOLD || 10);
    if (left <= threshold) await emails.lowStock(conn, order._id, item.productId, stockRow.name, left);
  });
  emails.kick();
  if (refund) await sendRefund(refund);
  return Order.findById(found._id);
}

// Browser callback: check the signature, then ask Razorpay what really happened.
async function verifyPayment(userId, body) {
  const order = await Order.findById(assertObjectId(body.orderId));
  if (!order || order.userId !== userId) throw httpError(404, 'Order not found');
  const paymentId = String(body.razorpay_payment_id || '');
  if (!order.razorpayOrderId || body.razorpay_order_id !== order.razorpayOrderId
    || !razorpay.verifyCheckoutSignature(order.razorpayOrderId, paymentId, body.razorpay_signature)) {
    throw httpError(400, 'Payment verification failed.');
  }
  const rzp = razorpay.getClient();
  let payment = await rzp.payments.fetch(paymentId);
  if (payment.order_id !== order.razorpayOrderId) throw httpError(400, 'Payment verification failed.');
  if (payment.status === 'authorized') {
    try { payment = await rzp.payments.capture(paymentId, payment.amount, payment.currency); }
    catch (_) { payment = await rzp.payments.fetch(paymentId); } // may have been auto-captured meanwhile
  }
  if (payment.status !== 'captured') return { pending: true, order };
  return { pending: false, order: await settleCapturedPayment(payment) };
}

async function markPaymentFailed(payment) {
  const found = await Order.findBy('razorpay_order_id', payment.order_id || '');
  if (!found) return;
  await withTransaction(async (conn) => {
    const order = await Order.findById(found._id, conn, true);
    await recordPayment(conn, order, payment, 'failed');
    if (order.paymentStatus === 'pending') await Order.update(conn, order._id, { payment_status: 'failed' });
  });
}

async function handleWebhook(event) {
  const payment = event.payload?.payment?.entity;
  const refund = event.payload?.refund?.entity;
  if (['payment.captured', 'order.paid'].includes(event.event) && payment) return settleCapturedPayment(payment);
  if (event.event === 'payment.failed' && payment) return markPaymentFailed(payment);
  if (event.event?.startsWith('refund.') && refund) {
    const [rows] = await getPool().execute('SELECT id FROM refunds WHERE razorpay_refund_id = ? OR id = ? LIMIT 1', [refund.id, refund.notes?.refund_ref || '']);
    if (rows[0]) return applyRefund(rows[0].id, refund);
  }
  return null;
}

/* ---------------- status changes ---------------- */

async function cancelOrder(orderId, { by, userId, reason, refund: wantRefund = true }) {
  const text = clean(reason, 500);
  if (!text) throw new ValidationError('Please give a cancellation reason.');
  let refund = null;
  await withTransaction(async (conn) => {
    refund = null;
    const order = await Order.findById(assertObjectId(orderId), conn, true);
    if (!order || (by === 'customer' && order.userId !== userId)) throw httpError(404, 'Order not found');
    const allowed = by === 'customer' ? customerCanCancel(order.status) : adminCanCancel(order.status);
    if (!allowed) throw httpError(409, 'This order can no longer be cancelled.');
    const fields = { status: 'cancelled', cancel_reason: text, cancelled_by: by };
    const item = order.items[0];
    // Stock goes back only if the goods had not left yet, and only once.
    if (order.stockDeducted && !order.stockRestored && rank(order.status) < rank('shipped') && item.productId) {
      await conn.execute('UPDATE products SET stock = ROUND(stock + ?, 2) WHERE id = ?', [item.quantity, item.productId]);
      fields.stock_restored = 1;
    }
    await Order.update(conn, order._id, fields);
    await Order.addHistory(conn, order._id, 'cancelled', by, text);
    if (wantRefund && order.paymentStatus === 'paid') refund = await reserveRefund(conn, order, order.razorpayPaymentId, order.total, text);
    const fresh = await Order.findById(order._id, conn);
    await emails.toCustomer(conn, fresh, 'cancelled');
    await emails.toAdmin(conn, fresh, 'cancelled', 'Order cancelled');
  });
  emails.kick();
  if (refund) await sendRefund(refund);
  return Order.detail(orderId);
}

async function changeStatus(orderId, status) {
  await withTransaction(async (conn) => {
    const order = await Order.findById(assertObjectId(orderId), conn, true);
    if (!order) throw httpError(404, 'Order not found');
    if (status !== nextStatus(order)) {
      throw httpError(409, `Cannot change ${LABELS[order.status]} to ${LABELS[status] || 'that status'}. Orders move one step at a time and must be paid.`);
    }
    await Order.update(conn, order._id, { status });
    await Order.addHistory(conn, order._id, status, 'admin');
    await emails.toCustomer(conn, await Order.findById(order._id, conn), status);
  });
  emails.kick();
  return Order.detail(orderId);
}

module.exports = { priceRequest, createOrder, startPayment, verifyPayment, markPaymentFailed, settleCapturedPayment, handleWebhook, cancelOrder, changeStatus, refundOrder, httpError };

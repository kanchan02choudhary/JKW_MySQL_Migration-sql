const { getPool, toSqlDate } = require('../config/db');
const { assertObjectId } = require('../utils/ids');
const Order = require('../models/Order');
const Product = require('../models/Product');
const service = require('../services/orderService');
const razorpay = require('../services/razorpay');
const { streamInvoice } = require('../services/invoice');
const { customerCanCancel, nextStatus, adminCanCancel, LABELS } = require('../services/orderStatus');

const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (err) { next(err); } };
const forCustomer = (o) => ({ ...o, canCancel: customerCanCancel(o.status) });
const forAdmin = (o) => ({ ...o, nextStatus: nextStatus(o), canCancel: adminCanCancel(o.status) });

async function ownOrder(req) {
  const order = await Order.detail(assertObjectId(req.params.id));
  if (!order || order.userId !== req.authUser.id) throw service.httpError(404, 'Order not found');
  return order;
}

const quote = wrap(async (req, res) => {
  const { productId, quantity, colour } = req.body;
  const p = await service.priceRequest(assertObjectId(productId), quantity, colour);
  res.json({ success: true, quote: p.quote, product: { _id: p.product._id, name: p.product.name, slug: p.product.slug, image: p.image }, colour: p.colour });
});
const create = wrap(async (req, res) => res.status(201).json({ success: true, order: await service.createOrder(req.authUser.id, req.body) }));
const myOrders = wrap(async (req, res) => {
  const [rows] = await getPool().execute('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', [req.authUser.id]);
  res.json({ success: true, orders: (await Order.withItems(rows.map(Order.hydrate))).map(forCustomer) });
});
const getOne = wrap(async (req, res) => res.json({ success: true, order: forCustomer(await ownOrder(req)) }));
const cancel = wrap(async (req, res) => {
  const order = await service.cancelOrder(req.params.id, { by: 'customer', userId: req.authUser.id, reason: req.body.reason });
  res.json({ success: true, order: forCustomer(order) });
});
const invoice = wrap(async (req, res) => streamInvoice(await ownOrder(req), res));

/* payments */
const createPayment = wrap(async (req, res) => res.json({ success: true, ...(await service.startPayment(req.authUser.id, req.body.orderId)) }));
const verifyPayment = wrap(async (req, res) => res.json({ success: true, ...(await service.verifyPayment(req.authUser.id, req.body)) }));
// Records a failed/closed checkout for display. It can never mark an order paid; the payment is re-read from Razorpay.
const paymentFailed = wrap(async (req, res) => {
  const order = await Order.findById(assertObjectId(req.body.orderId));
  if (!order || order.userId !== req.authUser.id) throw service.httpError(404, 'Order not found');
  const paymentId = String(req.body.razorpay_payment_id || '');
  if (paymentId) {
    const payment = await razorpay.getClient().payments.fetch(paymentId);
    if (payment.order_id === order.razorpayOrderId && payment.status === 'failed') await service.markPaymentFailed(payment);
  }
  res.json({ success: true });
});
const webhook = wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !razorpay.verifyWebhookSignature(req.body, req.headers['x-razorpay-signature'])) {
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }
  await service.handleWebhook(JSON.parse(req.body.toString('utf8'))); // an error returns 500, so Razorpay retries
  return res.json({ success: true });
});

/* admin */
function filters(q) {
  const where = [];
  const params = [];
  if (q.status && LABELS[q.status]) { where.push('o.status = ?'); params.push(q.status); }
  if (['pending', 'paid', 'failed', 'refunded'].includes(q.payment)) { where.push('o.payment_status = ?'); params.push(q.payment); }
  // Dates are entered in Indian time; the database stores UTC.
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (day.test(q.from || '')) { where.push('o.created_at >= ?'); params.push(toSqlDate(new Date(`${q.from}T00:00:00+05:30`))); }
  if (day.test(q.to || '')) { where.push('o.created_at <= ?'); params.push(toSqlDate(new Date(`${q.to}T23:59:59.999+05:30`))); }
  if (q.search) {
    const like = `%${String(q.search).trim().replace(/[!%_]/g, '!$&')}%`;
    where.push("(o.order_number LIKE ? ESCAPE '!' OR o.customer_name LIKE ? ESCAPE '!' OR o.customer_email LIKE ? ESCAPE '!' OR o.customer_phone LIKE ? ESCAPE '!')");
    params.push(like, like, like, like);
  }
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

async function stats() {
  const [[row]] = await getPool().query(`SELECT COUNT(*) total,
    SUM(created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY) newOrders,
    SUM(payment_status IN ('pending','failed') AND status <> 'cancelled') pendingPayments,
    SUM(status='confirmed') confirmed, SUM(status='processing') processing, SUM(status='shipped') shipped,
    SUM(status='out_for_delivery') outForDelivery, SUM(status='delivered') delivered, SUM(status='cancelled') cancelled,
    SUM(IF(payment_status='paid', total, 0)) revenue FROM orders`);
  const [lowStock] = await getPool().query(`SELECT p.id, p.name, p.stock, pp.price_unit unit FROM products p
    JOIN product_pricing pp ON pp.product_id = p.id WHERE pp.buy_enabled = 1 AND p.stock <= ? ORDER BY p.stock LIMIT 20`,
    [Number(process.env.LOW_STOCK_THRESHOLD || 10)]);
  return { ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v || 0)])), lowStock };
}

const adminList = wrap(async (req, res) => {
  const { clause, params } = filters(req.query);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const [rows] = await getPool().execute(`SELECT o.* FROM orders o ${clause} ORDER BY o.created_at DESC, o.id DESC LIMIT 20 OFFSET ${(page - 1) * 20}`, params);
  const [[{ total }]] = await getPool().execute(`SELECT COUNT(*) total FROM orders o ${clause}`, params);
  res.json({ success: true, orders: await Order.withItems(rows.map(Order.hydrate)), stats: await stats(),
    pagination: { page, total: Number(total), pages: Math.ceil(total / 20) || 1 } });
});
const adminGet = wrap(async (req, res) => {
  const order = await Order.detail(assertObjectId(req.params.id));
  if (!order) throw service.httpError(404, 'Order not found');
  res.json({ success: true, order: forAdmin(order) });
});
const adminStatus = wrap(async (req, res) => res.json({ success: true, order: forAdmin(await service.changeStatus(req.params.id, req.body.status)) }));
const adminCancel = wrap(async (req, res) => {
  const order = await service.cancelOrder(req.params.id, { by: 'admin', reason: req.body.reason, refund: req.body.refund !== false });
  res.json({ success: true, order: forAdmin(order) });
});
const adminRefund = wrap(async (req, res) => {
  await service.refundOrder(assertObjectId(req.params.id));
  res.json({ success: true, order: forAdmin(await Order.detail(req.params.id)) });
});
const adminInvoice = wrap(async (req, res) => {
  const order = await Order.findById(assertObjectId(req.params.id));
  if (!order) throw service.httpError(404, 'Order not found');
  streamInvoice(order, res);
});

// Quote every cell and neutralise spreadsheet formulas typed by customers.
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
const adminExport = wrap(async (req, res) => {
  const { clause, params } = filters(req.query);
  const [rows] = await getPool().execute(`SELECT o.* FROM orders o ${clause} ORDER BY o.created_at DESC LIMIT 5000`, params);
  const orders = await Order.withItems(rows.map(Order.hydrate));
  const head = ['Order ID', 'Date (UTC)', 'Customer', 'Email', 'Mobile', 'Product', 'Colour', 'Quantity', 'Unit', 'Total', 'Payment', 'Status', 'Refund', 'Razorpay Payment ID', 'Address', 'City', 'State', 'PIN'];
  const lines = orders.map((o) => {
    const i = o.items[0] || {};
    return [o.orderNumber, o.createdAt.toISOString(), o.customerName, o.customerEmail, o.customerPhone, i.productName, i.colour, i.quantity, i.unit,
      o.total.toFixed(2), o.paymentStatus, LABELS[o.status], o.refundStatus, o.razorpayPaymentId, o.address, o.city, o.state, o.pincode].map(csvCell).join(',');
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="orders.csv"');
  res.send(`\uFEFF${[head.map(csvCell).join(','), ...lines].join('\r\n')}`);
});

// Saves only the prices the admin typed. Nothing is generated automatically.
const Pricing = require('../models/Pricing');
const { parsePricing } = require('../services/pricing');
const { withTransaction } = require('../config/db');
const bulkPricing = wrap(async (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 500) : [];
  await withTransaction(async (conn) => {
    for (const item of items) {
      const product = await Product.findById(assertObjectId(item.productId), conn);
      if (!product) continue;
      const pricing = parsePricing(item);
      if (pricing) await Pricing.save(product._id, pricing, conn);
      else {
        // Blank price with Buy Now off: keep any stored price, but make sure the switch really turns off.
        const current = await Pricing.find(product._id, conn);
        if (current) await Pricing.save(product._id, { ...current, buyEnabled: false }, conn);
      }
      if (item.stock !== undefined && item.stock !== '') {
        const stock = Number(item.stock);
        if (!(stock >= 0)) throw service.httpError(400, `Invalid stock for ${product.name}`);
        await conn.execute('UPDATE products SET stock = ? WHERE id = ?', [stock, product._id]);
      }
    }
  });
  res.json({ success: true, updated: items.length });
});

module.exports = { quote, create, myOrders, getOne, cancel, invoice, createPayment, verifyPayment, paymentFailed, webhook,
  adminList, adminGet, adminStatus, adminCancel, adminRefund, adminInvoice, adminExport, bulkPricing };

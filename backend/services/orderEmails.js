// Order emails use a transactional outbox: rows are written in the same transaction as the order change,
// then sent in the background with retries. A mail failure can never affect payments or orders.
const { getPool, toSqlDate } = require('../config/db');
const { postToResend, escapeHtml, DEFAULT_FROM } = require('./emailService');
const { LABELS } = require('./orderStatus');

const MAX_ATTEMPTS = 6;
const adminAddress = () => process.env.CONTACT_EMAIL || 'jkwtextile@gmail.com';

const CUSTOMER = {
  placed: ['We received your order', 'Your order has been placed and is awaiting payment.'],
  confirmed: ['Order confirmed', 'Your payment was successful and your order is confirmed. We will start preparing it soon.'],
  processing: ['Your order is being processed', 'We are preparing your fabric.'],
  packed: ['Your order is packed', 'Your order has been packed and is ready for dispatch.'],
  shipped: ['Your order has shipped', 'Your order is on its way.'],
  out_for_delivery: ['Out for delivery', 'Your order is out for delivery.'],
  delivered: ['Order delivered', 'Your order has been delivered. Thank you for shopping with us.'],
  cancelled: ['Order cancelled', 'Your order has been cancelled.'],
  refund_initiated: ['Refund initiated', 'Your refund has been initiated. It is not complete until Razorpay confirms it.'],
  refund_completed: ['Refund completed', 'Razorpay has confirmed your refund. Your bank may take a few working days to show it.'],
};

const siteUrl = () => (process.env.SITE_URL || 'https://www.jkwtextiles.com').replace(/\/$/, '');

// Product photos are served by the backend, so email clients need its public address (API_PUBLIC_URL).
function imageUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return encodeURI(path);
  const origin = (process.env.API_PUBLIC_URL || '').replace(/\/(api\/?)?$/, '');
  return origin ? encodeURI(`${origin}${path}`) : '';
}

function layout(heading, body) {
  return `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#222;border:1px solid #eee">
  <div style="padding:14px 24px;border-bottom:3px solid #1A1A70"><img src="${escapeHtml(`${siteUrl()}/logo/jkw-logo.png`)}" alt="JKW Textiles" height="48" style="height:48px;width:auto;color:#1A1A70;font-size:20px;font-weight:bold"></div>
  <div style="padding:24px;line-height:1.6"><h2 style="color:#1A1A70;margin-top:0">${escapeHtml(heading)}</h2>${body}</div>
  <div style="background:#F7EBD3;padding:14px 24px;font-size:12px">Questions? Write to ${escapeHtml(adminAddress())}</div></div>`;
}

function details(order, forAdmin) {
  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top">${k}</td><td>${escapeHtml(v)}</td></tr>`;
  const rupees = (n) => `Rs. ${Number(n).toFixed(2)}`;
  const items = order.items.map((i) => {
    const src = imageUrl(i.imageUrl);
    return `${src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(i.productName)}" width="120" style="border-radius:8px;display:block;margin-bottom:8px">` : ''}<table>${
      row('Product', i.productName)}${i.colour ? row('Colour', i.colour) : ''}${row('Quantity', `${i.quantity} ${i.unit}`)}${row(`Price per ${i.unit}`, rupees(i.unitPrice))}</table>`;
  }).join('');
  return `${items}<table>${row('Order ID', order.orderNumber)}${row('Subtotal', rupees(order.subtotal))}${row('Delivery charges', order.deliveryCharge ? rupees(order.deliveryCharge) : 'Free')}
  ${row(order.paymentStatus === 'paid' ? 'Amount paid' : 'Order total', rupees(order.total))}${row('Order status', LABELS[order.status])}
  ${row('Payment status', order.paymentStatus)}${order.razorpayPaymentId ? row('Payment ID', order.razorpayPaymentId) : ''}
  ${forAdmin ? row('Customer', order.customerName) + row('Email', order.customerEmail) + row('Phone', order.customerPhone) : ''}
  ${row('Deliver to', `${order.customerName}, ${order.address}, ${order.city}, ${order.state} - ${order.pincode}. Mobile: ${order.customerPhone}`)}
  ${order.cancelReason ? row('Cancellation reason', order.cancelReason) : ''}</table>`;
}

async function insert(conn, key, orderId, recipient, subject, html) {
  await conn.execute('INSERT IGNORE INTO email_outbox (dedupe_key, order_id, recipient, subject, html) VALUES (?,?,?,?,?)',
    [key, orderId, recipient, subject.slice(0, 255), html]);
}

async function toCustomer(conn, order, kind, suffix = '') {
  const [subject, message] = CUSTOMER[kind];
  const body = `<p>Hi ${escapeHtml(order.customerName)},</p><p>${message}</p>${details(order, false)}<p><a href="${siteUrl()}/orders/${order._id}">Track your order</a></p>`;
  await insert(conn, `${order._id}:${kind}${suffix}`, order._id, order.customerEmail, `${subject} - ${order.orderNumber}`, layout(subject, body));
}

async function toAdmin(conn, order, kind, subject, note = '') {
  await insert(conn, `${order._id}:admin:${kind}`, order._id, adminAddress(), `${subject} - ${order.orderNumber}`,
    layout(subject, `${note ? `<p>${escapeHtml(note)}</p>` : ''}${details(order, true)}`));
}

async function lowStock(conn, orderId, productId, name, stock) {
  await insert(conn, `${orderId}:low:${productId}`, orderId, adminAddress(), `Low stock: ${name}`.slice(0, 255),
    layout('Low stock', `<p>${escapeHtml(name)} has ${escapeHtml(stock)} left in stock.</p>`));
}

let running = false;
async function flush() {
  if (running) return;
  running = true;
  try {
    const pool = getPool();
    await pool.execute("UPDATE email_outbox SET status='pending' WHERE status='sending' AND updated_at < (CURRENT_TIMESTAMP(3) - INTERVAL 10 MINUTE)");
    if (!process.env.RESEND_API_KEY) return; // emails stay queued until Resend is configured
    const [rows] = await pool.execute("SELECT * FROM email_outbox WHERE status='pending' AND next_attempt_at <= ? ORDER BY id LIMIT 20", [toSqlDate(new Date())]);
    for (const mail of rows) {
      const [claim] = await pool.execute("UPDATE email_outbox SET status='sending', attempts=attempts+1 WHERE id=? AND status='pending'", [mail.id]);
      if (!claim.affectedRows) continue;
      try {
        await postToResend({ from: process.env.RESEND_FROM_EMAIL || DEFAULT_FROM, to: [mail.recipient], reply_to: adminAddress(), subject: mail.subject, html: mail.html },
          process.env.RESEND_API_KEY, `jkw-${mail.dedupe_key}`);
        await pool.execute("UPDATE email_outbox SET status='sent', last_error=NULL WHERE id=?", [mail.id]);
      } catch (err) {
        const attempts = mail.attempts + 1;
        const next = toSqlDate(new Date(Date.now() + 60000 * 4 ** (attempts - 1)));
        await pool.execute('UPDATE email_outbox SET status=?, next_attempt_at=?, last_error=? WHERE id=?',
          [attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', next, String(err.message).slice(0, 500), mail.id]);
        console.error(`Order email ${mail.id} failed (attempt ${attempts}):`, err.message);
      }
      await new Promise((r) => setTimeout(r, 600)); // stay within Resend's rate limit
    }
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') console.error('Email queue error:', err.message);
  } finally { running = false; }
}

const kick = () => setImmediate(() => { flush(); });
const startWorker = () => { kick(); setInterval(flush, 30000).unref(); };

module.exports = { toCustomer, toAdmin, lowStock, flush, kick, startWorker };

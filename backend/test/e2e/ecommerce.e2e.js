// End-to-end test against a THROWAWAY database (it inserts data). Razorpay is faked.
// Run: E2E_DB_HOST=127.0.0.1 E2E_DB_NAME=jkw E2E_DB_USER=t E2E_DB_PASSWORD=t node test/e2e/ecommerce.e2e.js
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const path = require('path');

if (!process.env.E2E_DB_NAME) { console.log('Set E2E_DB_* to run.'); process.exit(0); }
Object.assign(process.env, {
  DB_HOST: process.env.E2E_DB_HOST, DB_NAME: process.env.E2E_DB_NAME, DB_USER: process.env.E2E_DB_USER, DB_PASSWORD: process.env.E2E_DB_PASSWORD, DB_SSL: 'false',
  JWT_SECRET: 'test-secret', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'key-secret', RAZORPAY_WEBHOOK_SECRET: 'hook-secret',
  RESEND_API_KEY: '', PORT: '5099', DELIVERY_CHARGE: '0',
});
const root = path.join(__dirname, '..', '..');

// Fake Razorpay, injected into the server process through `node -r`.
if (process.env.E2E_FAKE) {
  const payments = new Map(); const refunds = []; let n = 0;
  require(path.join(root, 'services/razorpay')).setClient({
    orders: { create: async (o) => ({ id: `order_${++n}`, ...o }) },
    payments: {
      fetch: async (id) => { const [, orderId, amount, status] = id.split('.'); return payments.get(id) || { id, order_id: orderId, amount: Number(amount), currency: 'INR', status, method: 'upi' }; },
      capture: async (id) => ({ id, status: 'captured' }),
      fetchMultipleRefund: async (pid) => ({ items: refunds.filter((r) => r.payment_id === pid) }),
      refund: async (pid, body) => { const r = { id: `rfnd_${++n}`, payment_id: pid, status: 'pending', ...body }; refunds.push(r); return r; },
    },
  });
  return;
}

const api = 'http://127.0.0.1:5099/api';
const sign = (data, key) => crypto.createHmac('sha256', key).update(data).digest('hex');
async function call(method, url, { token, body, raw, headers = {}, expect = 200 } = {}) {
  const res = await fetch(api + url, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body || raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw || (body ? JSON.stringify(body) : undefined) });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  assert.strictEqual(res.status, expect, `${method} ${url} -> ${res.status} ${data.message || ''}`);
  return data;
}
const webhook = (event, payload, expect = 200, secret = 'hook-secret') => { const raw = JSON.stringify({ event, payload }); return call('POST', '/payments/webhook', { raw, headers: { 'x-razorpay-signature': sign(raw, secret) }, expect }); };

(async () => {
  execFileSync('node', ['scripts/migrate.js'], { cwd: root });
  execFileSync('node', ['scripts/migrate.js'], { cwd: root }); // repeatable
  const server = spawn('node', ['-r', __filename, 'server.js'], { cwd: root, env: { ...process.env, E2E_FAKE: '1' }, stdio: ['ignore', 'ignore', 'inherit'] });
  const { connectDB, getPool, closeDB } = require(path.join(root, 'config/db'));
  let passed = 0;
  const step = async (name, fn) => { await fn(); passed += 1; console.log('PASS', name); };
  try {
    await connectDB();
    for (let i = 0; i < 40; i += 1) { try { await fetch(`${api}/health`); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    const run = Date.now();
    await require(path.join(root, 'models/Admin')).create({ name: 'A', email: `a${run}@t.in`, password: 'secret12' });
    const admin = (await call('POST', '/auth/login', { body: { email: `a${run}@t.in`, password: 'secret12', accountType: 'admin' } })).token;
    const user = (await call('POST', '/auth/register', { body: { name: 'Cust', email: `c${run}@t.in`, password: 'secret12' }, expect: 201 })).token;
    const other = (await call('POST', '/auth/register', { body: { name: 'Other', email: `o${run}@t.in`, password: 'secret12' }, expect: 201 })).token;
    const Product = require(path.join(root, 'models/Product'));
    const product = await Product.create({ name: 'Old Cotton', category: 'Cotton', stock: 0, images: [], colors: [] });
    const stockOf = async () => (await Product.findById(product._id)).stock;
    const edit = (fields, expect) => { const fd = new FormData(); Object.entries({ name: 'Old Cotton', category: 'Cotton', ...fields }).forEach(([k, v]) => fd.append(k, v)); return fetch(`${api}/products/${product._id}`, { method: 'PUT', headers: { Authorization: `Bearer ${admin}` }, body: fd }).then(async (r) => { assert.strictEqual(r.status, expect || 200); return r.json(); }); };

    await step('existing product has no invented price', async () => assert.strictEqual((await call('GET', `/products/${product._id}`)).product.pricing, null));
    await step('admin adds price by editing', async () => {
      await edit({ price: '450', salePrice: '399', priceUnit: 'meter', moq: '5', buyEnabled: 'true', stock: '500' });
      assert.strictEqual((await call('GET', `/products/${product._id}`)).product.pricing.salePrice, 399);
    });
    await step('invalid sale price rejected', () => edit({ price: '100', salePrice: '150' }, 400));
    await step('edit without price/stock keeps both', async () => { await edit({}); assert.strictEqual(await stockOf(), 500); assert.strictEqual((await call('GET', `/products/${product._id}`)).product.pricing.price, 450); });

    const form = { fullName: 'Test Buyer', email: `c${run}@t.in`, phone: '9876543210', address: '12 Long Street, Block A', city: 'Jaipur', state: 'Rajasthan', pincode: '302029' };
    let key = 0;
    const newOrder = async (quantity = 5, expect = 201) => (await call('POST', '/orders', { token: user, expect, body: { ...form, productId: product._id, quantity, total: 1, checkoutKey: `key-${run}-${++key}` } })).order;
    const start = async (order) => call('POST', '/payments/create-order', { token: user, body: { orderId: order._id } });
    const pid = (s, status = 'captured', tag = '') => `pay${tag}${++key}.${s.razorpayOrderId}.${s.amount}.${status}`;
    const verify = (order, s, paymentId, expect = 200, signature) => call('POST', '/payments/verify', { token: user, expect, body: { orderId: order._id, razorpay_order_id: s.razorpayOrderId, razorpay_payment_id: paymentId, razorpay_signature: signature || sign(`${s.razorpayOrderId}|${paymentId}`, 'key-secret') } });
    const paid = async (quantity) => { const o = await newOrder(quantity); const s = await start(o); const p = pid(s); await verify(o, s, p); return { o, s, p }; };
    const get = async (o) => (await call('GET', `/admin/orders/${o._id}`, { token: admin })).order;

    await step('MOQ and stock enforced by server', async () => { await newOrder(4, 400); await newOrder(501, 400); });
    let first;
    await step('amount comes from database, not browser', async () => { first = await newOrder(5); assert.strictEqual(first.total, 1995); assert.strictEqual((await start(first)).amount, 199500); });
    await step('same checkout key gives same order', async () => {
      const body = { ...form, productId: product._id, quantity: 5, checkoutKey: `dup-${run}` };
      const [a, b] = await Promise.all([0, 1].map(() => call('POST', '/orders', { token: user, body, expect: 201 })));
      assert.strictEqual(a.order._id, b.order._id);
    });
    await step('other customer cannot read or cancel', async () => { await call('GET', `/orders/${first._id}`, { token: other, expect: 404 }); await call('POST', `/orders/${first._id}/cancel`, { token: other, body: { reason: 'x' }, expect: 404 }); await call('GET', '/admin/orders', { token: user, expect: 403 }); });
    await step('bad signature does not mark paid', async () => { const s = await start(first); await verify(first, s, pid(s), 400, 'bad'); assert.strictEqual((await get(first)).paymentStatus, 'pending'); });
    await step('failed payment recorded, stock untouched', async () => {
      const s = await start(first);
      await webhook('payment.failed', { payment: { entity: { id: `payf${run}`, order_id: s.razorpayOrderId, amount: s.amount, currency: 'INR', status: 'failed' } } });
      assert.strictEqual((await get(first)).paymentStatus, 'failed'); assert.strictEqual(await stockOf(), 500);
    });
    await step('verify + repeated webhooks deduct stock once', async () => {
      const s = await start(first); const p = pid(s);
      const entity = { id: p, order_id: s.razorpayOrderId, amount: s.amount, currency: 'INR', status: 'captured' };
      await Promise.all([verify(first, s, p), webhook('payment.captured', { payment: { entity } }), webhook('order.paid', { payment: { entity } })]);
      await webhook('payment.captured', { payment: { entity } });
      const o = await get(first); assert.strictEqual(o.status, 'confirmed'); assert.strictEqual(o.paymentStatus, 'paid'); assert.strictEqual(await stockOf(), 495);
      const [[mail]] = await getPool().query("SELECT COUNT(*) n FROM email_outbox WHERE order_id=? AND dedupe_key LIKE '%:admin:new'", [first._id]); assert.strictEqual(Number(mail.n), 1);
    });
    await step('forged webhook rejected', () => webhook('payment.captured', {}, 400, 'wrong'));
    await step('status moves one step only', async () => {
      await call('PATCH', `/admin/orders/${first._id}/status`, { token: admin, body: { status: 'shipped' }, expect: 409 });
      for (const status of ['processing', 'packed', 'shipped']) await call('PATCH', `/admin/orders/${first._id}/status`, { token: admin, body: { status } });
      await call('POST', `/orders/${first._id}/cancel`, { token: user, body: { reason: 'late' }, expect: 409 });
    });
    await step('customer cancel refunds once and restores stock', async () => {
      const { o } = await paid(10); assert.strictEqual(await stockOf(), 485);
      await call('POST', `/orders/${o._id}/cancel`, { token: user, body: { reason: 'changed mind' } });
      await call('POST', `/orders/${o._id}/cancel`, { token: user, body: { reason: 'again' }, expect: 409 });
      await call('POST', `/admin/orders/${o._id}/refund`, { token: admin });
      let d = await get(o); assert.strictEqual(d.refunds.length, 1); assert.strictEqual(d.refundStatus, 'initiated'); assert.strictEqual(d.paymentStatus, 'paid'); assert.strictEqual(await stockOf(), 495);
      await webhook('refund.processed', { refund: { entity: { id: d.refunds[0].razorpayRefundId, status: 'processed' } } });
      d = await get(o); assert.strictEqual(d.refundStatus, 'processed'); assert.strictEqual(d.paymentStatus, 'refunded');
    });
    await step('admin cancel of unpaid order creates no refund', async () => {
      const o = await newOrder(); await call('POST', `/admin/orders/${o._id}/cancel`, { token: admin, body: { reason: 'test' } });
      assert.strictEqual((await get(o)).refunds.length, 0);
    });
    await step('out of stock at capture cancels and refunds', async () => {
      const o = await newOrder(5); const s = await start(o);
      await getPool().query('UPDATE products SET stock=2 WHERE id=?', [product._id]);
      await verify(o, s, pid(s)); const d = await get(o);
      assert.strictEqual(d.status, 'cancelled'); assert.strictEqual(d.refunds.length, 1); assert.strictEqual(await stockOf(), 2);
    });
    await step('list, filters, CSV, PDF invoice', async () => {
      const list = await call('GET', `/admin/orders?search=${first.orderNumber}`, { token: admin }); assert.strictEqual(list.orders.length, 1); assert.ok(list.stats.revenue > 0);
      assert.ok((await call('GET', '/admin/orders/export', { token: admin })).toString().includes(first.orderNumber));
      assert.strictEqual((await call('GET', `/orders/${first._id}/invoice`, { token: user })).subarray(0, 4).toString(), '%PDF');
      assert.ok((await call('GET', '/orders/my-orders', { token: user })).orders.length >= 4);
    });
    await step('bulk pricing', async () => { await call('PATCH', '/admin/pricing/bulk', { token: admin, body: { items: [{ productId: product._id, price: 500, priceUnit: 'piece', moq: 2, buyEnabled: true, stock: 40 }] } }); assert.strictEqual(await stockOf(), 40); });
    const save = async (method, url, fields, status) => {
      const fd = new FormData(); Object.entries({ name: 'Switch Test', category: 'Cotton', ...fields }).forEach(([k, v]) => fd.append(k, v));
      const r = await fetch(api + url, { method, headers: { Authorization: `Bearer ${admin}` }, body: fd }); const d = await r.json();
      assert.strictEqual(r.status, status, `${url} ${d.message}`); return d.product;
    };
    const pricingOf = async (id) => (await call('GET', `/products/${id}`)).product.pricing;
    const full = { price: '200', salePrice: '', priceUnit: 'meter', moq: '1', stock: '50' };
    const none = { price: '', salePrice: '', priceUnit: 'meter', moq: '1', stock: '50' };
    const tryBuy = (productId, expect, extra = {}) => call('POST', '/orders', { token: user, expect, body: { ...form, productId, quantity: 2, checkoutKey: `sw-${run}-${++key}`, ...extra } });
    let onId; let noPriceId;
    await step('new product, price + Buy Now ON can be ordered', async () => { onId = (await save('POST', '/products', { ...full, buyEnabled: 'true' }, 201))._id; assert.strictEqual((await pricingOf(onId)).buyEnabled, true); await tryBuy(onId, 201); });
    await step('new product, price + Buy Now OFF is refused', async () => { const p = await save('POST', '/products', { ...full, buyEnabled: 'false' }, 201); assert.strictEqual((await pricingOf(p._id)).buyEnabled, false); await tryBuy(p._id, 400); });
    await step('new product, no price + Buy Now ON keeps the switch and refuses payment', async () => {
      noPriceId = (await save('POST', '/products', { ...none, buyEnabled: 'true' }, 201))._id;
      const p = await pricingOf(noPriceId); assert.strictEqual(p.buyEnabled, true); assert.strictEqual(p.price, null);
      assert.match((await tryBuy(noPriceId, 400)).message, /Price not available/);
      await call('POST', '/orders/quote', { token: user, body: { productId: noPriceId, quantity: 2 }, expect: 400 });
    });
    await step('zero price rejected', () => save('PUT', `/products/${noPriceId}`, { ...none, price: '0', buyEnabled: 'true' }, 400));
    await step('existing product without price can be switched ON and OFF', async () => {
      const old = await Product.create({ name: `Legacy ${run}`, category: 'Cotton', stock: 0, images: [], colors: [] });
      assert.strictEqual(await pricingOf(old._id), null);
      await save('PUT', `/products/${old._id}`, { ...none, buyEnabled: 'true' }, 200); assert.strictEqual((await pricingOf(old._id)).buyEnabled, true);
      await save('PUT', `/products/${old._id}`, { ...none, buyEnabled: 'false' }, 200); assert.strictEqual(await pricingOf(old._id), null);
    });
    await step('admin switches ON to OFF to ON and price is kept', async () => {
      for (const on of [false, true]) {
        await call('PATCH', '/admin/pricing/bulk', { token: admin, body: { items: [{ productId: onId, ...full, stock: undefined, buyEnabled: on }] } });
        const p = await pricingOf(onId); assert.strictEqual(p.buyEnabled, on); assert.strictEqual(p.price, 200);
        await tryBuy(onId, on ? 201 : 400);
      }
      await call('PATCH', '/admin/pricing/bulk', { token: admin, body: { items: [{ productId: noPriceId, ...none, stock: undefined, buyEnabled: false }] } });
      assert.strictEqual((await pricingOf(noPriceId))?.buyEnabled ?? false, false);
    });
    await step('price removed after order creation blocks payment', async () => {
      const { order } = await tryBuy(onId, 201);
      await save('PUT', `/products/${onId}`, { ...none, buyEnabled: 'true' }, 200);
      await call('POST', '/payments/create-order', { token: user, body: { orderId: order._id }, expect: 400 });
      await save('PUT', `/products/${onId}`, { ...full, buyEnabled: 'true' }, 200);
    });
    await step('checkout without or with invalid email is refused', async () => {
      for (const email of ['', '   ', 'abc', 'a@b', 'a@@b.com', 'a..b@x.com', 'a@x.c']) await tryBuy(onId, 400, { email });
      await tryBuy(onId, 201, { email: 'first.last+tag@mail.example.co.in' });
    });
    await step('one confirmation to the entered email, one admin mail, mail per status', async () => {
      const { order } = await tryBuy(onId, 201, { email: 'buyer@example.com' }); const s = await start(order); const p = pid(s);
      await verify(order, s, p); await verify(order, s, p);
      await webhook('payment.captured', { payment: { entity: { id: p, order_id: s.razorpayOrderId, amount: s.amount, currency: 'INR', status: 'captured' } } });
      for (const status of ['processing', 'packed', 'shipped', 'out_for_delivery', 'delivered']) await call('PATCH', `/admin/orders/${order._id}/status`, { token: admin, body: { status } });
      const [mails] = await getPool().query('SELECT * FROM email_outbox WHERE order_id=?', [order._id]);
      const kinds = mails.map((m) => m.dedupe_key.slice(order._id.length + 1)).sort();
      assert.deepStrictEqual(kinds, ['admin:new', 'confirmed', 'delivered', 'out_for_delivery', 'packed', 'placed', 'processing', 'shipped']);
      const c = mails.find((m) => m.dedupe_key.endsWith(':confirmed'));
      assert.strictEqual(c.recipient, 'buyer@example.com');
      for (const text of ['jkw-logo.png', order.orderNumber, 'Switch Test', 'Price per meter', 'Subtotal', 'Delivery charges', 'Amount paid', p, '12 Long Street', `/orders/${order._id}`]) assert.ok(c.html.includes(text), `email is missing ${text}`);
    });
    await step('failed email is retried without touching orders', async () => {
      const [[before]] = await getPool().query('SELECT COUNT(*) n FROM orders');
      const mailer = require(path.join(root, 'services/emailService'));
      let fail = true; mailer.postToResend = async () => { if (fail) throw new Error('simulated outage'); return {}; };
      process.env.RESEND_API_KEY = 're_test';
      await getPool().query("DELETE FROM email_outbox"); await getPool().query("INSERT INTO email_outbox (dedupe_key, recipient, subject, html) VALUES ('retry-test','a@b.co','s','h')");
      const { flush } = require(path.join(root, 'services/orderEmails'));
      const row = async () => (await getPool().query("SELECT status, attempts FROM email_outbox WHERE dedupe_key='retry-test'"))[0][0];
      await flush(); assert.deepStrictEqual({ ...(await row()) }, { status: 'pending', attempts: 1 });
      fail = false; await getPool().query("UPDATE email_outbox SET next_attempt_at='2000-01-01'"); await flush(); assert.strictEqual((await row()).status, 'sent');
      const [[after]] = await getPool().query('SELECT COUNT(*) n FROM orders'); assert.strictEqual(after.n, before.n);
    });
    console.log(`\n${passed} end-to-end checks passed`);
  } finally { server.kill(); await closeDB(); }
})().catch((e) => { console.error(e.message); process.exit(1); });

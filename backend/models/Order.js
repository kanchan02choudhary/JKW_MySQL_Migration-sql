const { getPool, fromSqlDate } = require('../config/db');

const exec = (conn) => conn || getPool();
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const MONEY = ['subtotal', 'delivery_charge', 'total', 'amount', 'unit_price', 'line_total', 'quantity'];
const DATES = ['created_at', 'updated_at', 'paid_at'];

function hydrate(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (MONEY.includes(key)) out[camel(key)] = Number(value);
    else if (DATES.includes(key)) out[camel(key)] = fromSqlDate(value);
    else out[camel(key)] = value;
  }
  if (row.order_number) { out._id = row.id; delete out.id; delete out.checkoutKey; }
  if (row.price_unit) out.unit = row.price_unit;
  return out;
}

async function withItems(orders, conn) {
  if (!orders.length) return orders;
  const ids = orders.map((o) => o._id);
  const [items] = await exec(conn).execute(`SELECT * FROM order_items WHERE order_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ids);
  return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o._id).map(hydrate) }));
}

// `lock` must only be used inside a transaction: it serialises every change to one order.
async function findBy(column, value, conn, lock = false) {
  if (!['id', 'razorpay_order_id', 'razorpay_payment_id'].includes(column)) throw new Error('Unsupported lookup');
  const [rows] = await exec(conn).execute(`SELECT * FROM orders WHERE ${column} = ?${lock ? ' FOR UPDATE' : ''}`, [value]);
  return rows[0] ? (await withItems([hydrate(rows[0])], conn))[0] : null;
}

const findById = (id, conn, lock) => findBy('id', id, conn, lock);

async function update(conn, id, fields) {
  const keys = Object.keys(fields);
  await conn.execute(`UPDATE orders SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
}

async function addHistory(conn, orderId, status, changedBy, note = '') {
  await conn.execute('INSERT INTO order_status_history (order_id, status, note, changed_by) VALUES (?,?,?,?)',
    [orderId, status, String(note).slice(0, 500), changedBy]);
}

// Order plus history, payment transactions and refunds.
async function detail(id) {
  const order = await findById(id);
  if (!order) return null;
  const list = async (table) => (await getPool().execute(`SELECT * FROM ${table} WHERE order_id = ? ORDER BY created_at, ${table === 'order_status_history' ? 'id' : 'razorpay_payment_id'}`, [id]))[0].map(hydrate);
  return { ...order, history: await list('order_status_history'), payments: await list('payments'), refunds: await list('refunds') };
}

module.exports = { hydrate, withItems, findBy, findById, update, addHistory, detail };

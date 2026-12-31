const { getPool } = require('../config/db');
const { ValidationError } = require('../utils/errors');

const exec = (conn) => conn || getPool();
const hydrate = (r) => ({
  price: r.price === null ? null : Number(r.price), salePrice: r.sale_price === null ? null : Number(r.sale_price),
  unit: r.price_unit, moq: Number(r.moq), buyEnabled: !!r.buy_enabled,
});

async function findMany(ids, conn) {
  if (!ids.length) return new Map();
  try {
    const [rows] = await exec(conn).execute(`SELECT * FROM product_pricing WHERE product_id IN (${ids.map(() => '?').join(',')})`, ids);
    return new Map(rows.map((r) => [r.product_id, hydrate(r)]));
  } catch (err) {
    // The catalogue must keep working even before the migration has been run.
    if (err.code === 'ER_NO_SUCH_TABLE') return new Map();
    throw err;
  }
}

const find = async (id, conn) => (await findMany([id], conn)).get(id) || null;

// Adds `pricing` (object or null) to product documents.
async function attach(products, conn) {
  const map = await findMany(products.map((p) => p._id), conn);
  return products.map((p) => ({ ...p, pricing: map.get(p._id) || null }));
}

async function save(productId, pricing, conn) {
  if (!pricing) return exec(conn).execute('DELETE FROM product_pricing WHERE product_id = ?', [productId]);
  const values = [pricing.price, pricing.salePrice, pricing.unit, pricing.moq, pricing.buyEnabled ? 1 : 0];
  try {
    return await exec(conn).execute(
    `INSERT INTO product_pricing (product_id, price, sale_price, price_unit, moq, buy_enabled) VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE price = ?, sale_price = ?, price_unit = ?, moq = ?, buy_enabled = ?`,
    [productId, ...values, ...values]);
  } catch (err) {
    if (err.code === 'ER_BAD_NULL_ERROR') throw new ValidationError('The database needs an update before Buy Now can be saved without a price. Run: npm run db:migrate');
    throw err;
  }
}

module.exports = { find, findMany, attach, save };

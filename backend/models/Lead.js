const { getPool, toSqlDate, fromSqlDate, legacyFields, legacyMeta } = require('../config/db');
const { newId, assertObjectId, isObjectId } = require('../utils/ids');
const { ValidationError } = require('../utils/errors');

const exec = (conn) => conn || getPool();
const STATUSES = ['New', 'Contacted', 'Converted', 'Closed'];

// populate = true reproduces `.populate('product', 'name slug')`: {_id,name,slug}, or null when the product no longer exists.
function hydrate(row, populate = false) {
  if (!row) return null;
  const doc = { ...legacyFields(row.legacy_extra), _id: row.id, name: row.name, email: row.email, phone: row.phone ?? '', company: row.company ?? '', message: row.message };
  const dangling = legacyMeta(row.legacy_extra, 'dangling_productId'); // product that was already missing in MongoDB
  if (row.product_id) doc.product = populate ? (row.p_id ? { _id: row.p_id, name: row.p_name, slug: row.p_slug } : null) : row.product_id;
  else if (dangling) doc.product = populate ? null : dangling;
  doc.status = row.status;
  doc.createdAt = fromSqlDate(row.created_at);
  doc.updatedAt = fromSqlDate(row.updated_at);
  return doc;
}

const SELECT_POPULATED = `SELECT l.*, p.id AS p_id, p.name AS p_name, p.slug AS p_slug FROM leads l LEFT JOIN products p ON p.id = l.product_id`;

function check(doc) {
  const errors = [];
  if (!doc.name) errors.push('Path `name` is required.');
  if (!doc.email) errors.push('Path `email` is required.');
  if (!doc.message) errors.push('Path `message` is required.');
  if (!STATUSES.includes(doc.status)) errors.push(`\`${doc.status}\` is not a valid enum value for path \`status\`.`);
  if (doc.product && !isObjectId(String(doc.product))) errors.push(`Cast to ObjectId failed for value "${doc.product}" (type string) at path "product" because of "BSONError"`);
  if (errors.length) throw new ValidationError(errors);
}

// A lead may point at a product that has since been deleted (MongoDB had no foreign keys). Never reject a customer's
// enquiry because of that: the link is simply dropped.
async function existingProductId(id) {
  if (!id) return null;
  const [rows] = await exec().execute('SELECT id FROM products WHERE id = ?', [String(id).toLowerCase()]);
  return rows[0] ? rows[0].id : null;
}

async function create(input) {
  const doc = {
    name: String(input.name ?? '').trim(), email: String(input.email ?? '').trim().toLowerCase(),
    phone: String(input.phone ?? '').trim(), company: String(input.company ?? '').trim(),
    message: String(input.message ?? '').trim(), product: input.product || null, status: 'New',
  };
  check(doc);
  const id = newId();
  const now = toSqlDate(new Date());
  await exec().execute(
    `INSERT INTO leads (id, name, email, phone, company, message, product_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [id, doc.name, doc.email, doc.phone, doc.company, doc.message, await existingProductId(doc.product), doc.status, now, now]);
  return findById(id, false);
}

async function list({ status }, pageNum, limitNum) {
  const where = status && status !== 'All' ? 'WHERE l.status = ?' : '';
  const params = where ? [status] : [];
  const [rows] = await exec().execute(`${SELECT_POPULATED} ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT ${limitNum} OFFSET ${(pageNum - 1) * limitNum}`, params);
  const [[{ total }]] = await exec().execute(`SELECT COUNT(*) AS total FROM leads l ${where}`, params);
  return { leads: rows.map((r) => hydrate(r, true)), total: Number(total) };
}

async function findById(id, populate = true) {
  const [rows] = await exec().execute(`${SELECT_POPULATED} WHERE l.id = ?`, [assertObjectId(id)]);
  return hydrate(rows[0], populate);
}

// Equivalent of findByIdAndUpdate(id, body, {new:true, runValidators:true}); unknown body fields are ignored (strict schema).
async function update(id, body) {
  const [rows] = await exec().execute('SELECT * FROM leads WHERE id = ?', [assertObjectId(id)]);
  const row = rows[0];
  if (!row) return null;
  const doc = {
    name: body.name !== undefined ? String(body.name).trim() : row.name,
    email: body.email !== undefined ? String(body.email).trim().toLowerCase() : row.email,
    phone: body.phone !== undefined ? String(body.phone).trim() : row.phone,
    company: body.company !== undefined ? String(body.company).trim() : row.company,
    message: body.message !== undefined ? String(body.message).trim() : row.message,
    product: body.product !== undefined ? body.product : row.product_id,
    status: body.status !== undefined ? body.status : row.status,
  };
  check(doc);
  await exec().execute(
    `UPDATE leads SET name=?, email=?, phone=?, company=?, message=?, product_id=?, status=?, updated_at=? WHERE id=?`,
    [doc.name, doc.email, doc.phone, doc.company, doc.message, await existingProductId(doc.product), doc.status, toSqlDate(new Date()), row.id]);
  return findById(id, false);
}

async function remove(id) {
  const [res] = await exec().execute('DELETE FROM leads WHERE id = ?', [assertObjectId(id)]);
  return res.affectedRows > 0;
}

async function count() {
  const [[{ n }]] = await exec().execute('SELECT COUNT(*) AS n FROM leads');
  return Number(n);
}

async function recent(limit = 5) {
  const [rows] = await exec().execute(`SELECT * FROM leads ORDER BY created_at DESC, id DESC LIMIT ${Number(limit)}`);
  return rows.map((r) => hydrate(r, false));
}

module.exports = { create, list, findById, update, remove, count, recent, STATUSES };

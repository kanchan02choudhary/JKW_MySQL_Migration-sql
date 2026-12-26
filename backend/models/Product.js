const slugify = require('slugify');
const { getPool, toSqlDate, fromSqlDate, parseJson, toJson, legacyFields } = require('../config/db');
const { DESIGN_ORDER, NEWEST_FIRST } = require('../utils/designOrder');
const { newId, assertObjectId, isObjectId } = require('../utils/ids');
const { ValidationError } = require('../utils/errors');
const { PRODUCT_CATEGORIES, getProductCategoryFilter } = require('../constants/productCategories');

const exec = (conn) => conn || getPool();
const STATUSES = ['active', 'inactive'];

// ---- row <-> API document ------------------------------------------------------------------------------------------
// Produces exactly the JSON the old Mongoose documents produced (including the defaults Mongoose filled in).
function hydrate(row) {
  if (!row) return null;
  const doc = {
    ...legacyFields(row.legacy_extra),
    _id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? '',
    price: row.price ?? 0,
    category: row.category,
    subcategory: row.subcategory ?? '',
    spec: row.spec ?? '',
    images: parseJson(row.images, []),
    colors: parseJson(row.colors, []),
    stock: row.stock ?? 0,
    featured: !!row.featured,
    status: row.status,
    tags: parseJson(row.tags, []),
    createdAt: fromSqlDate(row.created_at),
    updatedAt: fromSqlDate(row.updated_at),
  };
  if (row.sale_price !== null && row.sale_price !== undefined) doc.salePrice = row.sale_price;
  if (row.sku !== null && row.sku !== undefined) doc.sku = row.sku;
  return doc;
}

// ---- validation (same rules + messages as the old Mongoose schema) -------------------------------------------------
function normalize(input) {
  const str = (v) => (v === undefined || v === null ? v : String(v).trim());
  return {
    name: str(input.name),
    description: str(input.description) ?? '',
    price: input.price === undefined ? 0 : Number(input.price),
    salePrice: input.salePrice === undefined || input.salePrice === null ? null : Number(input.salePrice),
    category: str(input.category),
    subcategory: str(input.subcategory) ?? '',
    spec: str(input.spec) ?? '',
    images: Array.isArray(input.images) ? input.images.map(String) : [],
    colors: Array.isArray(input.colors) ? input.colors.map((c) => ({
      _id: c._id && isObjectId(String(c._id)) ? String(c._id).toLowerCase() : newId(),
      name: String(c.name ?? '').trim(),
      hex: String(c.hex ?? '#1A1A70').trim() || '#1A1A70',
      images: Array.isArray(c.images) ? c.images.map(String) : [],
    })) : [],
    stock: input.stock === undefined ? 0 : Number(input.stock),
    sku: input.sku === undefined || input.sku === null ? null : String(input.sku).trim(),
    featured: !!input.featured,
    status: input.status === undefined ? 'active' : input.status,
    tags: Array.isArray(input.tags) ? input.tags.map(String) : [],
  };
}

function validate(doc) {
  const errors = [];
  if (!doc.name) errors.push('Path `name` is required.');
  if (!doc.category) errors.push('Path `category` is required.');
  else if (!PRODUCT_CATEGORIES.includes(doc.category)) errors.push(`\`${doc.category}\` is not a valid enum value for path \`category\`.`);
  if (!STATUSES.includes(doc.status)) errors.push(`\`${doc.status}\` is not a valid enum value for path \`status\`.`);
  if (Number.isNaN(doc.price)) errors.push('Cast to Number failed for value "NaN" (type number) at path "price"');
  else if (doc.price < 0) errors.push(`Path \`price\` (${doc.price}) is less than minimum allowed value (0).`);
  if (doc.salePrice !== null && doc.salePrice < 0) errors.push(`Path \`salePrice\` (${doc.salePrice}) is less than minimum allowed value (0).`);
  if (Number.isNaN(doc.stock)) errors.push('Cast to Number failed for value "NaN" (type number) at path "stock"');
  else if (doc.stock < 0) errors.push(`Path \`stock\` (${doc.stock}) is less than minimum allowed value (0).`);
  doc.colors.forEach((c, i) => { if (!c.name) errors.push(`Path \`colors.${i}.name\` is required.`); });
  if (errors.length) throw new ValidationError(errors);
}

const makeSlug = (name) => `${slugify(name, { lower: true, strict: true })}-${Date.now().toString(36)}`;

// ---- filters (translation of the old MongoDB regex/$or queries) ----------------------------------------------------
// LIKE wildcards typed by a visitor (% _) are escaped so a search behaves like the old escaped-regex substring match.
const likeEscape = (s) => String(s).replace(/[!%_]/g, '!$&');
const contains = (s) => `%${likeEscape(s)}%`;
const BIN = 'COLLATE utf8mb4_bin';

function publicWhere({ category, subcategory, search, featured }) {
  const where = ["status = 'active'"];
  const params = [];
  if (category && category !== 'All') {
    if (category === 'Yarn Dyed') {
      where.push(`(category ${BIN} = 'Yarn Dyed' OR (category ${BIN} = 'Dyed' AND REPLACE(subcategory, ' ', '') = 'yarndyed'))`);
    } else {
      const f = getProductCategoryFilter(category);
      if (typeof f === 'string') { where.push(`category ${BIN} = ?`); params.push(f); }
      else { where.push(`category ${BIN} IN (${f.$in.map(() => '?').join(',')})`); params.push(...f.$in); }
    }
  }
  if (subcategory && String(subcategory).trim()) {
    const sub = String(subcategory).trim();
    // substring on subcategory OR exact (case-insensitive) match of one tag
    where.push(`(subcategory LIKE ? ESCAPE '!' OR LOWER(CAST(tags AS CHAR CHARACTER SET utf8mb4)) COLLATE utf8mb4_unicode_ci LIKE ? ESCAPE '!')`);
    params.push(contains(sub), `%"${likeEscape(JSON.stringify(sub).slice(1, -1).toLowerCase())}"%`);
  }
  if (featured === 'true') where.push('featured = 1');
  if (search && String(search).trim()) {
    const like = contains(String(search).trim());
    where.push("(name LIKE ? ESCAPE '!' OR description LIKE ? ESCAPE '!' OR category LIKE ? ESCAPE '!' OR subcategory LIKE ? ESCAPE '!' OR spec LIKE ? ESCAPE '!')");
    params.push(like, like, like, like, like);
  }
  return { where, params };
}

function adminWhere({ category, status, search }) {
  const where = [];
  const params = [];
  if (category && category !== 'All') {
    const f = getProductCategoryFilter(category);
    if (typeof f === 'string') { where.push(`category ${BIN} = ?`); params.push(f); }
    else { where.push(`category ${BIN} IN (${f.$in.map(() => '?').join(',')})`); params.push(...f.$in); }
  }
  if (status && status !== 'All') { where.push('status = ?'); params.push(status); }
  if (search) { where.push("name LIKE ? ESCAPE '!'"); params.push(contains(search)); }
  return { where, params };
}

async function page({ where, params }, pageNum, limitNum, orderBy = DESIGN_ORDER) {
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await exec().execute(
    `SELECT * FROM products ${clause} ORDER BY ${orderBy} LIMIT ${limitNum} OFFSET ${(pageNum - 1) * limitNum}`, params);
  const [[{ total }]] = await exec().execute(`SELECT COUNT(*) AS total FROM products ${clause}`, params);
  return { products: rows.map(hydrate), total: Number(total) };
}

// The homepage "featured" strip keeps its previous newest-first order.
const findPublic = (query, pageNum, limitNum) => page(publicWhere(query), pageNum, limitNum,
  query.featured === 'true' ? NEWEST_FIRST : DESIGN_ORDER);
const findAdmin = (query, pageNum, limitNum) => page(adminWhere(query), pageNum, limitNum);

async function findById(id, conn) {
  const [rows] = await exec(conn).execute('SELECT * FROM products WHERE id = ?', [assertObjectId(id)]);
  return hydrate(rows[0]);
}

async function findBySlug(slug) {
  const [rows] = await exec().execute('SELECT * FROM products WHERE slug = ? LIMIT 1', [String(slug)]);
  return hydrate(rows[0]);
}

async function findByIdOrSlug(idOrSlug) {
  return isObjectId(idOrSlug) ? findById(idOrSlug) : findBySlug(idOrSlug);
}

async function names(id) {
  const [rows] = await exec().execute('SELECT name FROM products WHERE id = ?', [assertObjectId(id)]);
  return rows[0] ? rows[0].name : null;
}

const columnsFor = (d) => [d.name, d.description, d.price, d.salePrice, d.category, d.subcategory, d.spec, toJson(d.images), toJson(d.colors),
  d.stock, d.sku === '' ? '' : d.sku, d.featured ? 1 : 0, d.status, toJson(d.tags)];

async function create(input, conn) {
  const doc = normalize(input);
  validate(doc);
  const id = newId();
  const now = toSqlDate(new Date());
  const slug = makeSlug(doc.name);
  await exec(conn).execute(
    `INSERT INTO products (id, slug, name, description, price, sale_price, category, subcategory, spec, images, colors, stock, sku,
       featured, status, tags, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, slug, ...columnsFor(doc), now, now]);
  return findById(id, conn);
}

async function update(id, input, conn) {
  const existing = await findById(id, conn);
  if (!existing) return null;
  const doc = normalize(input);
  validate(doc);
  const slug = doc.name !== existing.name ? makeSlug(doc.name) : existing.slug; // slug only changes when the name changes
  await exec(conn).execute(
    `UPDATE products SET slug = ?, name = ?, description = ?, price = ?, sale_price = ?, category = ?, subcategory = ?, spec = ?,
       images = ?, colors = ?, stock = ?, sku = ?, featured = ?, status = ?, tags = ?, updated_at = ? WHERE id = ?`,
    [slug, ...columnsFor(doc), toSqlDate(new Date()), existing._id]);
  return findById(id, conn);
}

async function remove(id, conn) {
  const [res] = await exec(conn).execute('DELETE FROM products WHERE id = ?', [assertObjectId(id)]);
  return res.affectedRows > 0;
}

async function count(where = '', params = []) {
  const [[{ n }]] = await exec().execute(`SELECT COUNT(*) AS n FROM products ${where}`, params);
  return Number(n);
}

async function recent(limit = 5) {
  const [rows] = await exec().execute(`SELECT * FROM products ORDER BY created_at DESC, id DESC LIMIT ${Number(limit)}`);
  return rows.map(hydrate);
}

module.exports = { findPublic, findAdmin, findById, findBySlug, findByIdOrSlug, names, create, update, remove, count, recent, hydrate, validate, normalize, STATUSES };

/*
 * MongoDB document  ->  MySQL row transformation for the 7 JKW Textiles collections.
 * Pure functions (no I/O) so they are shared by the migrator AND the independent verifier.
 *
 * Principles
 *  - Never drop data. Anything that does not fit a column goes to `legacy_extra` (JSON) and is reported as a warning.
 *  - Keep IDs exactly (ObjectId -> 24-char lowercase hex).
 *  - Keep timestamps exactly (Date -> UTC DATETIME(3)).
 *  - A problem with a record never aborts the run: it is returned as an error so it can be reported.
 */

// Mongoose pluralised the model names like this (verified with mongoose.pluralize() on the original code).
const COLLECTIONS = {
  admins: 'admins',
  users: 'users',
  products: 'products',
  productimages: 'product_images',
  sitemedias: 'site_media',
  sitesettings: 'site_settings',
  leads: 'leads',
};

// Migration order respects foreign keys: images before site_media, products before leads.
const ORDER = ['productimages', 'products', 'sitemedias', 'sitesettings', 'admins', 'users', 'leads'];

const HEX24 = /^[0-9a-f]{24}$/;

// ---- BSON helpers -----------------------------------------------------------------------------------------------
const isBinary = (v) => v && v._bsontype === 'Binary';
const isObjectIdLike = (v) => v && (v._bsontype === 'ObjectId' || v._bsontype === 'ObjectID');

function binaryToBuffer(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return v;
  if (isBinary(v)) return Buffer.from(v.buffer.subarray(0, v.position));
  if (v instanceof Uint8Array) return Buffer.from(v);
  return null;
}

// Converts any BSON value tree into plain JSON-safe data (ObjectId -> hex, Date -> ISO, Binary -> {$binary}).
function toPlain(v) {
  if (v === null || v === undefined) return null;
  if (isObjectIdLike(v)) return v.toHexString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (isBinary(v)) return { $binary: binaryToBuffer(v).toString('base64') };
  if (Array.isArray(v)) return v.map(toPlain);
  if (typeof v === 'object') {
    if (v._bsontype === 'Decimal128' || v._bsontype === 'Long') return v.toString();
    if (v._bsontype === 'Int32' || v._bsontype === 'Double') return Number(v.valueOf());
    const out = {};
    for (const k of Object.keys(v)) out[k] = toPlain(v[k]);
    return out;
  }
  return v;
}

function idOf(doc) {
  const id = isObjectIdLike(doc._id) ? doc._id.toHexString() : String(doc._id);
  if (!HEX24.test(id)) throw new Error(`_id "${id}" is not a 24-character hex ObjectId`);
  return id;
}

function objectIdTime(doc) {
  return isObjectIdLike(doc._id) ? doc._id.getTimestamp() : new Date(0);
}

function sqlDate(value, fallback) {
  const d = value instanceof Date ? value : value ? new Date(value) : null;
  const use = d && !Number.isNaN(d.getTime()) ? d : fallback;
  const year = use.getUTCFullYear();
  if (year < 1000 || year > 9999) throw new Error(`Date out of MySQL range: ${use.toISOString()}`);
  return use.toISOString().replace('T', ' ').replace('Z', '');
}

const str = (v, fallback = '') => (v === undefined || v === null ? fallback : typeof v === 'string' ? v : String(v));
const strOrNull = (v) => (v === undefined || v === null ? null : str(v));
const num = (v, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const json = (v) => JSON.stringify(v);

function extras(doc, known, extra = {}) {
  const out = { ...extra };
  for (const key of Object.keys(doc)) {
    if (key === '__v' || known.includes(key)) continue; // __v is Mongoose's internal version counter, not data
    out[key] = toPlain(doc[key]);
  }
  return Object.keys(out).length ? out : null;
}

function timestamps(doc, warnings) {
  const created = sqlDate(doc.createdAt, objectIdTime(doc));
  if (!(doc.createdAt instanceof Date)) warnings.push('createdAt missing: derived from _id timestamp');
  const updated = sqlDate(doc.updatedAt, new Date(created.replace(' ', 'T') + 'Z'));
  return { created_at: created, updated_at: updated };
}

// ---- per-collection transforms -----------------------------------------------------------------------------------
// ctx = { imageIds:Set, productIds:Set }  (ids that exist in the SOURCE database; used to detect dangling references)
const T = {};

T.admins = (doc) => {
  const warnings = [];
  const known = ['_id', 'name', 'fullName', 'email', 'password', 'passwordHash', 'role', 'createdAt', 'updatedAt'];
  const password = doc.password || doc.passwordHash;
  if (!password) throw new Error('admin has no password hash in `password` or `passwordHash`');
  return { warnings, row: {
    id: idOf(doc), name: str(doc.name || doc.fullName), email: str(doc.email), password: str(password), role: str(doc.role, 'admin'),
    legacy_extra: (x => (x ? json(x) : null))(extras(doc, known)), ...timestamps(doc, warnings) } };
};

T.users = (doc) => {
  const warnings = [];
  const known = ['_id', 'name', 'fullName', 'email', 'password', 'passwordHash', 'phone', 'mobile', 'createdAt', 'updatedAt'];
  const password = doc.password || doc.passwordHash;
  if (!password) throw new Error('user has no password hash in `password` or `passwordHash`');
  return { warnings, row: {
    id: idOf(doc), name: str(doc.name || doc.fullName), email: str(doc.email), password: str(password), phone: str(doc.phone || doc.mobile),
    legacy_extra: (x => (x ? json(x) : null))(extras(doc, known)), ...timestamps(doc, warnings) } };
};

T.productimages = (doc) => {
  const warnings = [];
  const known = ['_id', 'data', 'thumbnailData', 'thumbnailContentType', 'sectionData', 'sectionContentType', 'heroData', 'heroContentType',
    'contentType', 'filename', 'createdAt', 'updatedAt'];
  const data = binaryToBuffer(doc.data);
  if (!data) throw new Error('image document has no binary `data` field');
  if (!doc.contentType) warnings.push('contentType missing: stored as application/octet-stream');
  const x = extras(doc, known);
  return { warnings, row: {
    id: idOf(doc),
    data,
    thumbnail_data: binaryToBuffer(doc.thumbnailData), thumbnail_content_type: strOrNull(doc.thumbnailContentType),
    section_data: binaryToBuffer(doc.sectionData), section_content_type: strOrNull(doc.sectionContentType),
    hero_data: binaryToBuffer(doc.heroData), hero_content_type: strOrNull(doc.heroContentType),
    content_type: str(doc.contentType, 'application/octet-stream'), filename: str(doc.filename),
    legacy_extra: x ? json(x) : null, ...timestamps(doc, warnings) } };
};

T.products = (doc) => {
  const warnings = [];
  const known = ['_id', 'name', 'slug', 'description', 'price', 'salePrice', 'category', 'subcategory', 'spec', 'images', 'colors', 'stock',
    'sku', 'featured', 'status', 'tags', 'createdAt', 'updatedAt'];
  const invalid = {};
  const id = idOf(doc);
  const numeric = (field, fallback) => {
    if (doc[field] === undefined || doc[field] === null) return fallback;
    const n = Number(doc[field]);
    if (Number.isFinite(n)) return n;
    invalid[field] = toPlain(doc[field]); warnings.push(`${field} is not numeric; original kept in legacy_extra`);
    return fallback;
  };
  const arrayOf = (field, mapper = (x) => x) => {
    if (doc[field] === undefined || doc[field] === null) return [];
    if (Array.isArray(doc[field])) return doc[field].map(mapper);
    invalid[field] = toPlain(doc[field]); warnings.push(`${field} is not an array; original kept in legacy_extra`);
    return [];
  };
  if (!doc.slug) warnings.push('slug missing: generated from _id');
  if (!doc.name) warnings.push('name missing');
  if (!doc.category) warnings.push('category missing');
  const row = {
    id,
    slug: doc.slug ? str(doc.slug) : `legacy-${id}`,
    name: str(doc.name), description: str(doc.description),
    price: numeric('price', 0), sale_price: doc.salePrice === undefined || doc.salePrice === null ? null : numeric('salePrice', null),
    category: str(doc.category), subcategory: str(doc.subcategory), spec: str(doc.spec),
    images: json(arrayOf('images', (x) => str(x))),
    colors: json(arrayOf('colors', (c) => toPlain(c))),
    stock: numeric('stock', 0),
    sku: doc.sku === undefined || doc.sku === null ? null : str(doc.sku),
    featured: doc.featured ? 1 : 0, status: str(doc.status, 'active'),
    tags: json(arrayOf('tags', (x) => str(x))),
  };
  // `invalid` is filled while the fields above are mapped, so legacy_extra is computed afterwards.
  const extra = extras(doc, known, Object.keys(invalid).length ? { _invalid: invalid } : {});
  row.legacy_extra = extra ? json(extra) : null;
  Object.assign(row, timestamps(doc, warnings));
  return { warnings, row };
};

T.sitemedias = (doc, ctx) => {
  const warnings = [];
  const known = ['_id', 'key', 'label', 'group', 'url', 'alt', 'imageId', 'createdAt', 'updatedAt'];
  let imageId = isObjectIdLike(doc.imageId) ? doc.imageId.toHexString() : doc.imageId ? str(doc.imageId) : null;
  const dangling = {};
  if (imageId && !(ctx.imageIds && ctx.imageIds.has(imageId))) {
    dangling.dangling_imageId = imageId; imageId = null;
    warnings.push('imageId points to an image that does not exist in MongoDB: image_id set to NULL, original id kept in legacy_extra');
  }
  const x = extras(doc, known, dangling);
  return { warnings, row: {
    id: idOf(doc), media_key: str(doc.key), label: str(doc.label), group_name: str(doc.group, 'Website'), url: str(doc.url), alt: str(doc.alt),
    image_id: imageId, legacy_extra: x ? json(x) : null, ...timestamps(doc, warnings) } };
};

T.sitesettings = (doc) => {
  const warnings = [];
  const known = ['_id', 'key', 'company', 'hero', 'resources', 'homeMediaVersion', 'megaMenuMediaVersion', 'createdAt', 'updatedAt'];
  const section = (v) => (v === undefined || v === null ? null : json(toPlain(v)));
  const x = extras(doc, known);
  return { warnings, row: {
    id: idOf(doc), settings_key: str(doc.key, 'global'), company: section(doc.company), hero: section(doc.hero), resources: section(doc.resources),
    home_media_version: Math.trunc(num(doc.homeMediaVersion, 0)), mega_menu_media_version: Math.trunc(num(doc.megaMenuMediaVersion, 0)),
    legacy_extra: x ? json(x) : null, ...timestamps(doc, warnings) } };
};

T.leads = (doc, ctx) => {
  const warnings = [];
  const known = ['_id', 'name', 'email', 'phone', 'company', 'message', 'product', 'status', 'createdAt', 'updatedAt'];
  let productId = isObjectIdLike(doc.product) ? doc.product.toHexString() : doc.product ? str(doc.product) : null;
  const dangling = {};
  if (productId && !(ctx.productIds && ctx.productIds.has(productId))) {
    dangling.dangling_productId = productId; productId = null;
    warnings.push('product points to a product that does not exist in MongoDB: product_id set to NULL, original id kept in legacy_extra');
  }
  const x = extras(doc, known, dangling);
  return { warnings, row: {
    id: idOf(doc), name: str(doc.name), email: str(doc.email), phone: str(doc.phone), company: str(doc.company), message: str(doc.message),
    product_id: productId, status: str(doc.status, 'New'), legacy_extra: x ? json(x) : null, ...timestamps(doc, warnings) } };
};

// Column order used for INSERT statements (must match database/schema.sql).
const COLUMNS = {
  admins: ['id', 'name', 'email', 'password', 'role', 'legacy_extra', 'created_at', 'updated_at'],
  users: ['id', 'name', 'email', 'password', 'phone', 'legacy_extra', 'created_at', 'updated_at'],
  productimages: ['id', 'data', 'thumbnail_data', 'thumbnail_content_type', 'section_data', 'section_content_type', 'hero_data', 'hero_content_type',
    'content_type', 'filename', 'legacy_extra', 'created_at', 'updated_at'],
  products: ['id', 'slug', 'name', 'description', 'price', 'sale_price', 'category', 'subcategory', 'spec', 'images', 'colors', 'stock', 'sku',
    'featured', 'status', 'tags', 'legacy_extra', 'created_at', 'updated_at'],
  sitemedias: ['id', 'media_key', 'label', 'group_name', 'url', 'alt', 'image_id', 'legacy_extra', 'created_at', 'updated_at'],
  sitesettings: ['id', 'settings_key', 'company', 'hero', 'resources', 'home_media_version', 'mega_menu_media_version', 'legacy_extra', 'created_at', 'updated_at'],
  leads: ['id', 'name', 'email', 'phone', 'company', 'message', 'product_id', 'status', 'legacy_extra', 'created_at', 'updated_at'],
};

const BLOB_COLUMNS = ['data', 'thumbnail_data', 'section_data', 'hero_data'];

module.exports = { COLLECTIONS, ORDER, COLUMNS, BLOB_COLUMNS, transform: T, toPlain, binaryToBuffer, idOf, HEX24 };

const crypto = require('crypto');
const { getPool, getMaxPacket, toSqlDate } = require('../config/db');
const { newId, assertObjectId } = require('../utils/ids');
const { readChunkedBlob, fingerprintChunkedBlob } = require('../migration/lib/chunkedBlob');

/*
 * Image storage in MySQL (LONGBLOB columns).
 *
 * A MySQL server cannot store or build ANY single value larger than `max_allowed_packet` (shared hosting often keeps
 * this small, e.g. 4 MB). So a blob that is too big for one statement is stored as ordered <= 1 MB chunk rows in
 * `product_image_chunks`, and `product_images.chunked_columns` records which column(s) are stored that way. Reading
 * reassembles them transparently. Blobs under the limit (nearly all images) stay inline in their LONGBLOB column.
 *
 * Every write is all-or-nothing (one transaction), so a failure never leaves a truncated image behind.
 */
const COLUMNS = ['data', 'thumbnail_data', 'section_data', 'hero_data'];
const exec = (conn) => conn || getPool();
const isPool = (c) => c && typeof c.getConnection === 'function';

// Largest value written inline in one statement. Capped at 4 MiB so that InnoDB's "BLOB larger than 10% of the redo log"
// limit (48 MB logs on MySQL 5.7 defaults) can never be hit either.
function inlineMax() {
  const maxPacket = getMaxPacket();
  const usable = Math.min(4 * 1024 * 1024, maxPacket - 72 * 1024);
  if (usable < 64 * 1024) throw new Error('MySQL max_allowed_packet is too small for safe image writes');
  return usable;
}
function chunkSize() { return Math.min(1024 * 1024, inlineMax()); }

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Writes one blob column of an existing row (inline when it fits, chunk rows otherwise).
async function writeBlob(conn, id, column, buffer) {
  if (!COLUMNS.includes(column)) throw new Error(`Invalid blob column ${column}`);
  if (buffer.length <= inlineMax()) {
    await conn.execute(`UPDATE product_images SET \`${column}\` = ? WHERE id = ?`, [buffer, id]);
    return false;
  }
  const size = chunkSize();
  await conn.execute('DELETE FROM product_image_chunks WHERE image_id = ? AND col = ?', [id, column]);
  for (let offset = 0, seq = 0; offset < buffer.length; offset += size, seq += 1) {
    await conn.execute('INSERT INTO product_image_chunks (image_id, col, seq, chunk) VALUES (?,?,?,?)', [id, column, seq, buffer.subarray(offset, offset + size)]);
  }
  await conn.execute(`UPDATE product_images SET \`${column}\` = ? WHERE id = ?`, [Buffer.alloc(0), id]);
  const [[row]] = await conn.execute('SELECT chunked_columns FROM product_images WHERE id = ?', [id]);
  const set = new Set(String(row.chunked_columns || '').split(',').filter(Boolean));
  set.add(column);
  await conn.execute('UPDATE product_images SET chunked_columns = ? WHERE id = ?', [[...set].join(','), id]);
  return true;
}

async function insertInTx(conn, img) {
  const id = img.id || newId();
  const created = toSqlDate(img.createdAt || new Date());
  const updated = toSqlDate(img.updatedAt || img.createdAt || new Date());
  const blobs = { data: img.data, thumbnail_data: img.thumbnailData || null, section_data: img.sectionData || null, hero_data: img.heroData || null };
  const total = Object.values(blobs).reduce((n, b) => n + (b ? b.length : 0), 0);
  const meta = [img.thumbnailContentType || null, img.sectionContentType || null, img.heroContentType || null, img.contentType, img.filename || ''];
  const legacy = img.legacyExtra ? JSON.stringify(img.legacyExtra) : null;

  if (total + 8192 <= inlineMax()) {
    await conn.execute(
      `INSERT INTO product_images (id, data, thumbnail_data, thumbnail_content_type, section_data, section_content_type,
        hero_data, hero_content_type, content_type, filename, legacy_extra, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, blobs.data, blobs.thumbnail_data, meta[0], blobs.section_data, meta[1], blobs.hero_data, meta[2], meta[3], meta[4], legacy, created, updated]);
  } else {
    await conn.execute(
      `INSERT INTO product_images (id, data, thumbnail_content_type, section_content_type, hero_content_type, content_type, filename,
        legacy_extra, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [id, Buffer.alloc(0), meta[0], meta[1], meta[2], meta[3], meta[4], legacy, created, updated]);
    for (const [column, buffer] of Object.entries(blobs)) if (buffer) await writeBlob(conn, id, column, buffer);
  }
  return id;
}

// Inserts one image. Pass a transaction connection to join the caller's transaction, or the pool to get its own.
async function insertImage(connOrPool, img) {
  if (!isPool(connOrPool)) return insertInTx(connOrPool, img);
  const conn = await connOrPool.getConnection();
  try {
    await conn.beginTransaction();
    const id = await insertInTx(conn, img);
    await conn.commit();
    return id;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* connection gone */ }
    throw err;
  } finally { conn.release(); }
}

async function readBlob(id, column, conn) {
  if (!COLUMNS.includes(column)) throw new Error(`Invalid blob column ${column}`);
  id = assertObjectId(id);
  const [[row]] = await exec(conn).execute(`SELECT OCTET_LENGTH(\`${column}\`) AS len, chunked_columns FROM product_images WHERE id = ?`, [id]);
  if (!row || row.len === null) return null;
  if (String(row.chunked_columns || '').split(',').includes(column)) return readChunkedBlob(exec(conn), id, column);
  const [[r]] = await exec(conn).execute(`SELECT \`${column}\` AS blob_data FROM product_images WHERE id = ?`, [id]);
  return r.blob_data;
}

// Light metadata lookup: no blob bytes are transferred.
async function getMeta(id) {
  const [[row]] = await exec().execute(
    `SELECT content_type, OCTET_LENGTH(thumbnail_data) AS thumb_len, OCTET_LENGTH(section_data) AS section_len,
            OCTET_LENGTH(hero_data) AS hero_len FROM product_images WHERE id = ?`, [assertObjectId(id)]);
  if (!row) return null;
  return { contentType: row.content_type, hasThumbnail: row.thumb_len !== null, hasSection: row.section_len !== null, hasHero: row.hero_len !== null };
}

// Stores a generated variant only if it is still missing (same race-safe behaviour as the old `$exists:false` update).
async function saveVariantIfMissing(id, column, buffer, contentType) {
  const typeColumn = column.replace('_data', '_content_type');
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.execute(`SELECT OCTET_LENGTH(\`${column}\`) AS len FROM product_images WHERE id = ? FOR UPDATE`, [id]);
    if (row && row.len === null) {
      await writeBlob(conn, id, column, buffer);
      await conn.execute(`UPDATE product_images SET \`${typeColumn}\` = ? WHERE id = ?`, [contentType, id]);
    }
    await conn.commit();
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* ignore */ }
    throw err;
  } finally { conn.release(); }
}

// Length + SHA-256 of every blob column, for integrity checks. Inline columns are hashed by MySQL itself (no download);
// the rare chunked columns are reassembled and hashed here.
async function fingerprint(id, conn) {
  id = assertObjectId(id);
  const [[row]] = await exec(conn).execute(
    'SELECT chunked_columns, OCTET_LENGTH(data) AS l0, SHA2(data,256) AS h0, OCTET_LENGTH(thumbnail_data) AS l1, SHA2(thumbnail_data,256) AS h1, ' +
    'OCTET_LENGTH(section_data) AS l2, SHA2(section_data,256) AS h2, OCTET_LENGTH(hero_data) AS l3, SHA2(hero_data,256) AS h3 FROM product_images WHERE id = ?', [id]);
  if (!row) return null;
  const chunked = new Set(String(row.chunked_columns || '').split(',').filter(Boolean));
  const out = {};
  for (let i = 0; i < COLUMNS.length; i++) {
    const col = COLUMNS[i];
    if (row[`l${i}`] === null) { out[col] = null; continue; }
    if (chunked.has(col)) out[col] = await fingerprintChunkedBlob(exec(conn), id, col);
    else out[col] = { length: Number(row[`l${i}`]), sha256: row[`h${i}`] };
  }
  return out;
}

async function deleteByIds(ids, conn) {
  const valid = ids.filter((v) => /^[0-9a-fA-F]{24}$/.test(v)).map((v) => v.toLowerCase());
  if (!valid.length) return 0;
  const [res] = await exec(conn).execute(`DELETE FROM product_images WHERE id IN (${valid.map(() => '?').join(',')})`, valid); // chunks cascade
  return res.affectedRows;
}

async function exists(id) {
  const [rows] = await exec().execute('SELECT 1 FROM product_images WHERE id = ?', [assertObjectId(id)]);
  return rows.length > 0;
}

// Subset of the given images whose `column` variant is still missing (used by the startup optimiser).
async function missingVariantIds(ids, column) {
  if (!ids.length) return [];
  const [rows] = await exec().execute(
    `SELECT id FROM product_images WHERE id IN (${ids.map(() => '?').join(',')}) AND content_type <> 'image/gif' AND \`${column}\` IS NULL`, ids);
  return rows.map((r) => r.id);
}

module.exports = { insertImage, readBlob, getMeta, saveVariantIfMissing, fingerprint, deleteByIds, exists, missingVariantIds, COLUMNS, inlineMax, chunkSize, sha256 };

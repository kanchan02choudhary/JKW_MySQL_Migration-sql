const { getPool, toSqlDate, fromSqlDate, legacyFields, legacyMeta } = require('../config/db');
const { newId, assertObjectId } = require('../utils/ids');

const exec = (conn) => conn || getPool();

function hydrate(row) {
  if (!row) return null;
  const doc = { ...legacyFields(row.legacy_extra), _id: row.id, key: row.media_key, label: row.label, group: row.group_name, url: row.url, alt: row.alt ?? '',
    createdAt: fromSqlDate(row.created_at), updatedAt: fromSqlDate(row.updated_at) };
  const imageId = row.image_id || legacyMeta(row.legacy_extra, 'dangling_imageId'); // a reference that was already dangling in MongoDB is reported as before
  if (imageId) doc.imageId = imageId;
  return doc;
}

async function list() {
  const [rows] = await exec().execute('SELECT * FROM site_media ORDER BY group_name ASC, label ASC');
  return rows.map(hydrate);
}

async function findByKey(key, conn) {
  const [rows] = await exec(conn).execute('SELECT * FROM site_media WHERE media_key = ?', [String(key)]);
  return hydrate(rows[0]);
}

async function findByKeys(keys) {
  if (!keys.length) return [];
  const [rows] = await exec().execute(`SELECT * FROM site_media WHERE media_key IN (${keys.map(() => '?').join(',')})`, keys);
  return rows.map(hydrate);
}

// Equivalent of findOneAndUpdate({key}, {...}, {upsert:true, new:true}): keeps _id and createdAt of an existing slot.
async function upsert({ key, label, group = 'Website', alt = '', url, imageId = null }, conn) {
  const now = toSqlDate(new Date());
  await exec(conn).execute(
    `INSERT INTO site_media (id, media_key, label, group_name, url, alt, image_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE label = VALUES(label), group_name = VALUES(group_name), url = VALUES(url), alt = VALUES(alt),
       image_id = VALUES(image_id), updated_at = VALUES(updated_at)`,
    [newId(), key, label, group, url, alt, imageId, now, now]);
  return findByKey(key, conn);
}

async function removeByKey(key, conn) {
  const [res] = await exec(conn).execute('DELETE FROM site_media WHERE media_key = ?', [String(key)]);
  return res.affectedRows > 0;
}

async function removeByKeys(keys, conn) {
  if (!keys.length) return;
  await exec(conn).execute(`DELETE FROM site_media WHERE media_key IN (${keys.map(() => '?').join(',')})`, keys);
}

module.exports = { list, findByKey, findByKeys, upsert, removeByKey, removeByKeys, assertObjectId };

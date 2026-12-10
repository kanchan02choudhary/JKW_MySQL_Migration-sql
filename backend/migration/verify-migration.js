#!/usr/bin/env node
/*
 * Independent verification of a MongoDB -> MySQL migration. READ-ONLY on both sides.
 *
 * For every JKW collection it re-reads each MongoDB document, recomputes the row it should have become
 * (same transform library as the migrator), loads the actual MySQL row and compares EVERY column.
 * Product images are compared by byte length and SHA-256 of the original and of every stored variant.
 * It then checks relationships (product -> image URLs, site_media -> image, leads -> product).
 *
 *   node migration/verify-migration.js            exit code 0 = everything matches, 1 = differences found
 *   options: --sample=N   only compare the first N documents of each collection (default: ALL)
 */
const {
  loadBackendEnv,
  requireSourceDatabaseName,
  selectSourceDatabase,
} = require('./lib/sourceConfig');
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');
const { COLLECTIONS, ORDER, COLUMNS, BLOB_COLUMNS, transform, idOf } = require('./lib/transform');
const { missingCollections, compareIds, compareBlob } = require('./lib/safetyChecks');
const { withMongoReadRetry, streamFindWithRetry } = require('./lib/mongoReadRetry');
const db = require('../config/db');
const ProductImage = require('../models/ProductImage');

const IMG_URL = /\/api\/images\/([0-9a-f]{24})/i;

// JSON columns per table ('company' is JSON in site_settings but plain text in leads).
const JSON_COLS = { products: ['images', 'colors', 'tags'], sitesettings: ['company', 'hero', 'resources'] };
const isJsonCol = (table, col) => col === 'legacy_extra' || (JSON_COLS[table] || []).includes(col);

function normalize(table, col, v) {
  if (v === null || v === undefined) return null;
  if (isJsonCol(table, col)) {
    const parsed = typeof v === 'string' ? JSON.parse(v) : Buffer.isBuffer(v) ? JSON.parse(v.toString('utf8')) : v;
    return JSON.stringify(parsed); // key order is preserved by both JSON.stringify calls
  }
  if (col.endsWith('_at')) return String(v).slice(0, 23);
  if (col === 'featured') return Number(v);
  return typeof v === 'number' ? v : String(v);
}
function expectedNorm(table, col, v) {
  if (v === null || v === undefined) return null;
  if (isJsonCol(table, col)) return JSON.stringify(JSON.parse(v));
  if (col.endsWith('_at')) return String(v).slice(0, 23);
  return typeof v === 'number' ? v : String(v);
}

async function runVerification(dependencies = {}) {
  const environment = dependencies.env || process.env;
  if (dependencies.loadEnvironment) await dependencies.loadEnvironment();
  const databaseName = requireSourceDatabaseName(environment);
  const args = Object.fromEntries((dependencies.argv || process.argv.slice(2)).map((a) => {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return match ? [match[1], match[2] === undefined ? true : match[2]] : [a, true];
  }));
  const sample = args.sample ? Number(args.sample) : Infinity;
  const uri = environment.MONGODB_URI || environment.MONGO_URI;
  if (!uri) throw new Error('Set MONGODB_URI (or MONGO_URI).');
  const MongoClientFactory = dependencies.createMongoClient || ((connectionUri, options) => new MongoClient(connectionUri, options));
  const client = MongoClientFactory(uri, {
    readPreference: 'secondaryPreferred',
    appName: 'jkw-verify',
    retryReads: true,
    connectTimeoutMS: 15000,
    serverSelectionTimeoutMS: 30000,
    socketTimeoutMS: 0,
  });
  const mysqlDb = dependencies.mysql || db;
  try {
  const mongo = selectSourceDatabase(client, databaseName);
  await withMongoReadRetry(() => client.connect(), dependencies.mongoRetry);
  await mysqlDb.connectDB();
  const pool = mysqlDb.getPool();
  const imageStore = dependencies.ProductImage || ProductImage;
  const existing = await withMongoReadRetry(
    async () => (await mongo.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
    dependencies.mongoRetry
  );

  const ctx = { imageIds: new Set(), productIds: new Set() };
  if (existing.includes('productimages')) {
    for await (const d of streamFindWithRetry(mongo.collection('productimages'), {}, {
      findOptions: { projection: { _id: 1 } }, sort: { _id: 1 }, batchSize: 500, ...dependencies.mongoRetry,
    })) ctx.imageIds.add(idOf(d));
  }
  if (existing.includes('products')) {
    for await (const d of streamFindWithRetry(mongo.collection('products'), {}, {
      findOptions: { projection: { _id: 1 } }, sort: { _id: 1 }, batchSize: 500, ...dependencies.mongoRetry,
    })) ctx.productIds.add(idOf(d));
  }

  const problems = [];
  const summary = [];
  const bad = (collection, id, msg) => { problems.push({ collection, id, msg }); if (problems.length <= 40) console.error(`  MISMATCH ${collection} ${id}: ${msg}`); };
  for (const name of missingCollections(ORDER, existing)) bad(name, '-', 'required source collection is missing');

  for (const name of ORDER) {
    if (!existing.includes(name)) continue;
    const table = COLLECTIONS[name];
    const srcCount = await withMongoReadRetry(() => mongo.collection(name).countDocuments({}), dependencies.mongoRetry);
    const [[{ n: dstCount }]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
    let compared = 0; let blobsChecked = 0; let blobBytes = 0;
    let missingIds = 0; let unexpectedIds = 0;
    let passwordHashesVerified = 0;
    const accountStatuses = [];
    if (Number(dstCount) !== srcCount) bad(name, '-', `row count: MongoDB ${srcCount} vs MySQL ${dstCount}`);

    const sourceIds = [];
    for await (const sourceId of streamFindWithRetry(mongo.collection(name), {}, {
      findOptions: { projection: { _id: 1 } }, sort: { _id: 1 }, batchSize: 500, ...dependencies.mongoRetry,
    })) {
      try { sourceIds.push(idOf(sourceId)); } catch (_) { sourceIds.push(String(sourceId._id)); }
    }
    const [targetIdRows] = await pool.query(`SELECT id FROM \`${table}\``);
    const idDiff = compareIds(sourceIds, targetIdRows.map((row) => row.id));
    missingIds = idDiff.missing.length;
    unexpectedIds = idDiff.unexpected.length;
    for (const id of idDiff.missing) bad(name, id, 'source ID is missing in MySQL');
    for (const id of idDiff.unexpected) bad(name, id, 'unexpected target ID in MySQL');

    const cursor = streamFindWithRetry(mongo.collection(name), {}, {
      batchSize: name === 'productimages' ? 1 : 200,
      ...dependencies.mongoRetry,
    });
    for await (const doc of cursor) {
      if (compared >= sample) break;
      compared++;
      let expected;
      try { expected = transform[name](doc, ctx).row; } catch (e) {
        if (name === 'admins' || name === 'users') {
          accountStatuses.push({ id: String(doc._id), status: /no password hash/.test(e.message) ? 'missing_password_hash_source' : 'untransformable_source' });
        }
        bad(name, String(doc._id), `cannot be transformed: ${e.message}`);
        continue;
      }

      if (name === 'productimages') {
        const fp = await imageStore.fingerprint(expected.id);
        if (!fp) continue;
        for (const col of BLOB_COLUMNS) {
          const want = expected[col];
          const have = fp[col];
          const result = compareBlob(want, have);
          if (want) { blobsChecked++; blobBytes += want.length; }
          if (result.status === 'match') continue;
          if (result.status === 'unexpected_data') bad(name, expected.id, `${col}: unexpected bytes in MySQL`);
          else if (result.status === 'missing_data') bad(name, expected.id, `${col}: missing in MySQL (${result.expectedLength} bytes expected)`);
          else if (result.status === 'length_mismatch') {
            bad(name, expected.id, `${col}: byte length ${result.actualLength} != expected ${result.expectedLength}`);
            if (result.hashMismatch) bad(name, expected.id, `${col}: SHA-256 mismatch`);
          }
          else if (result.status === 'hash_mismatch') bad(name, expected.id, `${col}: SHA-256 mismatch`);
        }
        const [metaRows] = await pool.query(
          'SELECT thumbnail_content_type, section_content_type, hero_content_type, content_type, filename, legacy_extra, created_at, updated_at FROM product_images WHERE id = ?',
          [expected.id]
        );
        const meta = metaRows[0];
        if (!meta) { bad(name, expected.id, 'missing image metadata in MySQL'); continue; }
        for (const col of ['thumbnail_content_type', 'section_content_type', 'hero_content_type', 'content_type', 'filename', 'legacy_extra', 'created_at', 'updated_at']) {
          if (normalize(name, col, meta[col]) !== expectedNorm(name, col, expected[col])) {
            bad(name, expected.id, `${col}: value differs (value redacted)`);
          }
        }
        continue;
      }

      const [rows] = await pool.query(`SELECT * FROM \`${table}\` WHERE id = ?`, [expected.id]);
      if (!rows[0]) {
        if (name === 'admins' || name === 'users') accountStatuses.push({ id: expected.id, status: 'missing_from_mysql' });
        continue;
      }
      let accountHashMatches = false;
      for (const col of COLUMNS[name]) {
        const a = normalize(name, col, rows[0][col]); const b = expectedNorm(name, col, expected[col]);
        if (a !== b) {
          if (col === 'legacy_extra') {
            bad(name, expected.id, 'legacy metadata differs (value redacted)');
          } else if ((name === 'admins' || name === 'users') && col === 'password') {
            bad(name, expected.id, 'password hash differs (value redacted)');
          } else {
            bad(name, expected.id, `${col}: value differs (value redacted)`);
          }
        } else if ((name === 'admins' || name === 'users') && col === 'password' && typeof b === 'string' && b.length > 0) {
          passwordHashesVerified++;
          accountHashMatches = true;
        }
      }
      if (name === 'admins' || name === 'users') {
        const targetHasPassword = typeof rows[0].password === 'string' && rows[0].password.length > 0;
        accountStatuses.push({
          id: expected.id,
          status: accountHashMatches ? 'password_hash_preserved' : targetHasPassword ? 'password_hash_mismatch' : 'missing_password_hash_mysql',
        });
      }
    }
    summary.push({
      collection: name, table, mongo: srcCount, mysql: Number(dstCount), compared, idsChecked: sourceIds.length,
      sourceIdCount: sourceIds.length, missingIds, unexpectedIds,
      ...(name === 'admins' || name === 'users' ? { passwordHashesVerified, accountStatuses } : {}),
      imageBlobsChecked: blobsChecked, imageMB: +(blobBytes / 1048576).toFixed(1),
    });
    console.log(`${name.padEnd(14)} MongoDB ${String(srcCount).padStart(4)} | MySQL ${String(dstCount).padStart(4)} | compared ${String(compared).padStart(4)} documents` + (blobsChecked ? ` | ${blobsChecked} blobs SHA-256 verified (${(blobBytes / 1048576).toFixed(1)} MB)` : ''));
  }

  // ---- relationships ----
  console.log('\nRelationship checks');
  const [imgRows] = await pool.query('SELECT id FROM product_images');
  const have = new Set(imgRows.map((r) => r.id));
  let urls = 0; let missingUrls = 0; let sourceMissing = 0;
  const [prods] = await pool.query('SELECT id, images, colors FROM products');
  for (const p of prods) {
    const list = [...(mysqlDb.parseJson(p.images, []) || []), ...((mysqlDb.parseJson(p.colors, []) || []).flatMap((c) => c.images || []))];
    for (const u of list) { const m = IMG_URL.exec(String(u)); if (!m) continue; urls++; if (!have.has(m[1])) { missingUrls++; if (!ctx.imageIds.has(m[1])) sourceMissing++; else bad('products', p.id, `image reference ${m[1]} not in MySQL`); } }
  }
  console.log(`  product image URLs: ${urls} checked, ${missingUrls} not found (${sourceMissing} of those were already missing in MongoDB)`);
  const [[orph1]] = await pool.query('SELECT COUNT(*) AS n FROM site_media m LEFT JOIN product_images i ON i.id = m.image_id WHERE m.image_id IS NOT NULL AND i.id IS NULL');
  const [[orph2]] = await pool.query('SELECT COUNT(*) AS n FROM leads l LEFT JOIN products p ON p.id = l.product_id WHERE l.product_id IS NOT NULL AND p.id IS NULL');
  console.log(`  site_media -> image: ${orph1.n} broken | leads -> product: ${orph2.n} broken (foreign keys enforce this)`);
  if (Number(orph1.n) > 0) bad('site_media', '-', `${orph1.n} image relationships are broken`);
  if (Number(orph2.n) > 0) bad('leads', '-', `${orph2.n} product relationships are broken`);
  const [[chunkOrphans]] = await pool.query('SELECT COUNT(*) AS n FROM product_images WHERE chunked_columns IS NOT NULL');
  console.log(`  images stored in overflow chunks: ${chunkOrphans.n} (each verified above by SHA-256)`);

  const out = { verifiedAt: new Date().toISOString(), summary, problems };
  const reportDir = path.resolve(dependencies.reportDir || 'migration-reports');
  fs.mkdirSync(reportDir, { recursive: true });
  const file = path.join(reportDir, `verify-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\nReport: ${file}`);
  console.log(problems.length ? `VERIFICATION FAILED: ${problems.length} difference(s).` : 'VERIFICATION PASSED: every document and every image byte matches.');
  return { exitCode: problems.length ? 1 : 0, out, file };
  } finally {
    try {
      await client.close();
    } finally {
      await mysqlDb.closeDB();
    }
  }
}

function reportVerificationError(error) {
  const code = error && error.code ? ` (${error.code})` : '';
  console.error(`VERIFY ABORTED: ${error && error.name ? error.name : 'unexpected error'}${code}`);
  if (error && error.code === 'MIGRATION_SOURCE_DATABASE_INVALID') {
    console.error('Set MONGODB_DB=test to select the required MongoDB source database.');
  }
}

if (require.main === module) {
  runVerification({ env: process.env, loadEnvironment: loadBackendEnv })
    .then((result) => { process.exitCode = result.exitCode; })
    .catch((error) => {
      reportVerificationError(error);
      process.exitCode = 1;
    });
}

module.exports = { runVerification, normalize, expectedNorm };

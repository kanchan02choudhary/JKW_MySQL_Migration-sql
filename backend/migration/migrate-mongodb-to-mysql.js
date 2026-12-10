#!/usr/bin/env node
/*
 * JKW Textiles: MongoDB Atlas  ->  MySQL migration.
 *
 * SAFETY
 *  - MongoDB is only ever READ (find / countDocuments / listCollections). Nothing is written, updated or deleted there.
 *    Tip: connect with a read-only Atlas database user for extra certainty.
 *  - A full encrypted, binary-safe backup of every selected JKW collection is verified before any MySQL insert.
 *  - MySQL rows are only INSERTED when their id does not exist yet. Existing rows are never overwritten or deleted,
 *    so the script can be re-run safely (new documents added in MongoDB in the meantime are picked up).
 *  - Every image is verified with SHA-256 inside its insert transaction; a mismatch rolls back the row and chunks.
 *  - Only the 7 collections this project uses are touched. Other collections in the same database are listed and ignored.
 *
 * USAGE
 *   node migration/migrate-mongodb-to-mysql.js --dry-run            read MongoDB only: counts, sizes, problems
 *   node migration/migrate-mongodb-to-mysql.js                      migrate into MySQL (DB_* variables)
 *   node migration/migrate-mongodb-to-mysql.js --mode=sql --out=./sql-dump
 *                                                                   no MySQL connection: write encrypted .sql.enc files
 *   options: --only=products,leads  --batch-size=100  --backup-dir=DIR  --max-file-mb=8
 *
 * ENVIRONMENT  MONGODB_URI (or MONGO_URI), MONGODB_DB=test; DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD [DB_SSL=true];
 *              MIGRATION_BACKUP_KEY (64 hex characters, required for non-dry runs)
 */
const {
  loadBackendEnv,
  requireSourceDatabaseName,
  selectSourceDatabase,
} = require('./lib/sourceConfig');
const fs = require('fs');
const path = require('path');
const mysqlLib = require('mysql2');
const { MongoClient } = require('mongodb');
const { COLLECTIONS, ORDER, COLUMNS, BLOB_COLUMNS, transform, idOf } = require('./lib/transform');
const { scanSource } = require('./lib/preflight');
const { missingCollections, backupDiskRequirement, availableDiskBytes } = require('./lib/safetyChecks');
const { ignoredCollectionNames, countReviewCollections } = require('./lib/ignoredCollections');
const { writeEncryptedBackup } = require('./lib/encryptedBackup');
const { EncryptedFileWriter, parseEncryptionKey } = require('./lib/secureFile');
const { insertImageAndVerify } = require('./lib/insertImageAndVerify');
const { withMongoReadRetry, streamFindWithRetry } = require('./lib/mongoReadRetry');

// ---- CLI -----------------------------------------------------------------------------------------------------------
function parseArgs(argv) {
  return Object.fromEntries(argv.map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  }));
}

const mb = (n) => (n / 1048576).toFixed(1);

// ---- sinks ---------------------------------------------------------------------------------------------------------
class MysqlSink {
  constructor(database, productImageModel) {
    this.db = database || require('../config/db');
    this.ProductImage = productImageModel;
  }
  async init() {
    await this.db.connectDB();
    this.pool = this.db.getPool();
    if (!this.ProductImage) this.ProductImage = require('../models/ProductImage');
    this.maxAllowedPacket = this.db.getMaxPacket();
    this.inlineLimit = this.ProductImage.inlineMax();
    this.chunkLimit = this.ProductImage.chunkSize();
  }
  async existingIds(table, ids) {
    if (!ids.length) return new Set();
    const [rows] = await this.pool.query(`SELECT id FROM \`${table}\` WHERE id IN (?)`, [ids]);
    return new Set(rows.map((r) => r.id));
  }
  async allIds(table) { const [rows] = await this.pool.query(`SELECT id FROM \`${table}\``); return new Set(rows.map((r) => r.id)); }
  async count(table) { const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``); return Number(n); }

  async insertRowsTx(table, columns, rows) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const placeholders = `(${columns.map(() => '?').join(',')})`;
      await conn.execute(`INSERT INTO \`${table}\` (${columns.map((c) => `\`${c}\``).join(',')}) VALUES ${rows.map(() => placeholders).join(',')}`,
        rows.flatMap((r) => columns.map((c) => (r[c] === undefined ? null : r[c]))));
      await conn.commit();
    } catch (err) {
      try { await conn.rollback(); } catch (_) { /* ignore */ }
      throw err;
    } finally { conn.release(); }
  }

  async insertImage(row) {
    await insertImageAndVerify(this.pool, this.ProductImage, row);
  }
  async close() { await this.db.closeDB(); }
}

// Writes encrypted SQL files instead of talking to MySQL (fallback when the database is not reachable remotely).
class SqlSink {
  constructor(dir, maxBytes, key) { this.dir = dir; this.maxBytes = maxBytes; this.key = key; this.files = []; this.cur = null; this.curBytes = 0; this.seq = 0; this.table = ''; }
  async init() { fs.mkdirSync(this.dir, { recursive: true }); }
  async existingIds() { return new Set(); }
  async allIds() { return new Set(); }
  async count() { return null; }
  esc(v) { return mysqlLib.escape(v); }
  open(table) {
    if (this.cur) this.cur.close();
    this.seq += 1;
    const name = path.join(this.dir, `${String(this.seq).padStart(3, '0')}_${table}.sql.enc`);
    this.files.push(name);
    this.cur = new EncryptedFileWriter(name, this.key);
    this.curBytes = 0;
    this.write("SET NAMES utf8mb4;\nSET SESSION sql_mode = TRIM(BOTH ',' FROM CONCAT(@@SESSION.sql_mode, ',STRICT_ALL_TABLES'));\n");
  }
  write(text) { this.cur.write(text); this.curBytes += Buffer.byteLength(text); }
  ensure(table, nextBytes) {
    if (!this.cur || table !== this.table || this.curBytes + nextBytes > this.maxBytes) { this.table = table; this.open(table); }
  }
  async insertRowsTx(table, columns, rows) {
    const stmt = `INSERT INTO \`${table}\` (${columns.map((c) => `\`${c}\``).join(',')}) VALUES\n` +
      rows.map((r) => `(${columns.map((c) => this.esc(r[c] === undefined ? null : r[c])).join(',')})`).join(',\n') + ';\n';
    this.ensure(table, Buffer.byteLength(stmt));
    this.write(stmt);
  }
  async insertImage(row) {
    // The target server's max_allowed_packet is unknown here, so be conservative: values up to 256 KB go inline, larger ones are
    // written as 256 KB rows of product_image_chunks (a hex literal is twice the size of the data it carries).
    const LIMIT = 256 * 1024;
    const base = { ...row }; const chunked = [];
    for (const c of BLOB_COLUMNS) { if (row[c] && row[c].length > LIMIT) { chunked.push(c); base[c] = c === 'data' ? Buffer.alloc(0) : Buffer.alloc(0); } }
    base.chunked_columns = chunked.length ? chunked.join(',') : null;
    const cols = [...COLUMNS.productimages.slice(0, 11), 'chunked_columns', ...COLUMNS.productimages.slice(11)];
    const insert = `INSERT INTO \`product_images\` (${cols.map((c) => `\`${c}\``).join(',')}) VALUES (${cols.map((c) => this.esc(base[c] === undefined ? null : base[c])).join(',')});\n`;
    const start = `START TRANSACTION;\n${insert}`;
    let transactionBytes = Buffer.byteLength(start) + Buffer.byteLength('COMMIT;\n');
    for (const col of chunked) {
      const buf = row[col];
      for (let o = 0, seq = 0; o < buf.length; o += LIMIT, seq++) {
        const stmt = `INSERT INTO \`product_image_chunks\` (image_id, col, seq, chunk) VALUES (${this.esc(row.id)}, ${this.esc(col)}, ${seq}, ${this.esc(buf.subarray(o, o + LIMIT))});\n`;
        transactionBytes += Buffer.byteLength(stmt);
      }
    }
    // Keep an image transaction in one file, even when a single image exceeds the preferred file-size limit.
    this.ensure('product_images', transactionBytes);
    this.write(start);
    for (const col of chunked) {
      const buf = row[col];
      for (let o = 0, seq = 0; o < buf.length; o += LIMIT, seq++) {
        const stmt = `INSERT INTO \`product_image_chunks\` (image_id, col, seq, chunk) VALUES (${this.esc(row.id)}, ${this.esc(col)}, ${seq}, ${this.esc(buf.subarray(o, o + LIMIT))});\n`;
        this.write(stmt);
      }
    }
    this.write('COMMIT;\n');
  }
  async close() { if (this.cur) this.cur.close(); }
}

function sumImageMetrics(collections) {
  const totals = {
    imageCount: 0,
    totalBinaryBytes: 0,
    maxIndividualImageBytes: 0,
    binaryBytesByColumn: Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0])),
    maxBytesByColumn: Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0])),
    estimatedChunkRowsByColumn: Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0])),
    estimatedChunkRows: 0,
  };
  for (const stats of Object.values(collections)) {
    if (!stats.binaryBytesByColumn) continue;
    totals.imageCount += stats.imageCount;
    totals.totalBinaryBytes += stats.totalBinaryBytes;
    totals.maxIndividualImageBytes = Math.max(totals.maxIndividualImageBytes, stats.maxIndividualImageBytes);
    totals.estimatedChunkRows += stats.estimatedChunkRows;
    for (const column of BLOB_COLUMNS) {
      totals.binaryBytesByColumn[column] += stats.binaryBytesByColumn[column];
      totals.maxBytesByColumn[column] = Math.max(totals.maxBytesByColumn[column], stats.maxBytesByColumn[column]);
      totals.estimatedChunkRowsByColumn[column] += stats.estimatedChunkRowsByColumn[column];
    }
  }
  return totals;
}

// ---- workflow -----------------------------------------------------------------------------------------------------
async function runMigration(dependencies = {}) {
  const environment = dependencies.env || process.env;
  if (dependencies.loadEnvironment) await dependencies.loadEnvironment();
  const databaseName = requireSourceDatabaseName(environment);
  const args = parseArgs(dependencies.argv || process.argv.slice(2));
  const DRY = !!args['dry-run'];
  const MODE = args.mode || 'mysql';
  const AUTO_SEED_ENABLED = String(environment.AUTO_SEED || '').toLowerCase() === 'true';
  const BATCH = Math.max(1, Number(args['batch-size']) || 100);
  const ONLY = args.only ? String(args.only).split(',').map((s) => s.trim()) : null;
  const STAMP = (dependencies.now ? dependencies.now() : new Date()).toISOString().replace(/[:.]/g, '-');
  const log = dependencies.log || ((...values) => console.log(...values));
  const MongoClientFactory = dependencies.createMongoClient || ((uri, options) => new MongoClient(uri, options));
  const createMysqlSink = dependencies.createMysqlSink || (() => new MysqlSink(dependencies.mysql, dependencies.ProductImage));
  const backupWriter = dependencies.writeEncryptedBackup || writeEncryptedBackup;
  const encryptionKeyParser = dependencies.parseEncryptionKey || (() => parseEncryptionKey(environment));

  const uri = environment.MONGODB_URI || environment.MONGO_URI;
  if (!uri) throw new Error('Set MONGODB_URI (or MONGO_URI) to your MongoDB Atlas connection string.');
  if (!['mysql', 'sql'].includes(MODE)) throw new Error('--mode must be mysql or sql');
  if (!DRY && AUTO_SEED_ENABLED) {
    const error = new Error('AUTO_SEED must be disabled before a real migration.');
    error.code = 'MIGRATION_AUTO_SEED_ENABLED';
    throw error;
  }

  const report = {
    startedAt: new Date().toISOString(), mode: DRY ? 'dry-run' : MODE,
    collections: {}, failures: [], warnings: [], ignoredCollections: [], ignoredCollectionCounts: {},
  };
  const client = MongoClientFactory(uri, {
    readPreference: 'secondaryPreferred',
    appName: 'jkw-migration',
    retryReads: true,
    connectTimeoutMS: 15000,
    serverSelectionTimeoutMS: 30000,
    socketTimeoutMS: 0,
  });
  let sink = null;
  try {
  const db = selectSourceDatabase(client, databaseName);
  await withMongoReadRetry(() => client.connect(), dependencies.mongoRetry);
  log(`\nMongoDB database: "${db.databaseName}"`);

  // 1. Discover collections. Only the project's 7 are migrated; everything else is listed and left alone.
  const existing = await withMongoReadRetry(
    async () => (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
    dependencies.mongoRetry
  );
  const wanted = ORDER.filter((n) => !ONLY || ONLY.includes(n));
  const unknown = ONLY ? ONLY.filter((n) => !COLLECTIONS[n]) : [];
  if (unknown.length) {
    return { exitCode: 2, error: `Unknown --only collection(s): ${unknown.join(', ')}` };
  }
  report.ignoredCollections = ignoredCollectionNames(existing, COLLECTIONS);
  log(`Collections found: ${existing.length}.  Project collections: ${ORDER.filter((n) => existing.includes(n)).join(', ') || '(none!)'}`);
  if (report.ignoredCollections.length) log(`Ignored (not part of JKW Textiles): ${report.ignoredCollections.join(', ')}`);
  const missing = missingCollections(wanted, existing);
  if (missing.length) {
    return { exitCode: 2, error: `Missing required MongoDB collection(s): ${missing.join(', ')}` };
  }
  if (!DRY && args['skip-backup']) {
    const error = new Error('--skip-backup is disabled; a full backup is required before migration.');
    error.code = 'MIGRATION_BACKUP_REQUIRED';
    throw error;
  }
  let backupKey = null;
  if (!DRY) backupKey = encryptionKeyParser();

  // 2. Source id sets, used to detect references to documents that no longer exist (dangling).
  const ctx = { imageIds: new Set(), productIds: new Set() };
  if (existing.includes('productimages')) {
    for await (const d of streamFindWithRetry(db.collection('productimages'), {}, {
      findOptions: { projection: { _id: 1 } }, sort: { _id: 1 }, batchSize: 500, ...dependencies.mongoRetry,
    })) ctx.imageIds.add(idOf(d));
  }
  if (existing.includes('products')) {
    for await (const d of streamFindWithRetry(db.collection('products'), {}, {
      findOptions: { projection: { _id: 1 } }, sort: { _id: 1 }, batchSize: 500, ...dependencies.mongoRetry,
    })) ctx.productIds.add(idOf(d));
  }

  // 3. Read-only target/resource preflight. Dry-run may inspect MySQL packet limits, but never writes data.
  let packetStatus = 'not-applicable';
  let inlineLimit = 0;
  let chunkLimit = 1024 * 1024;
  if (MODE === 'mysql') {
    sink = createMysqlSink();
    try {
      await sink.init();
      packetStatus = 'checked';
      inlineLimit = sink.inlineLimit;
      chunkLimit = sink.chunkLimit;
      log(`MySQL packet limit checked: ${sink.maxAllowedPacket} bytes`);
    } catch (error) {
      if (!DRY) throw error;
      packetStatus = `unavailable${error && error.code ? ` (${error.code})` : ''}`;
      await sink.close();
      sink = null;
      log('WARNING: MySQL max_allowed_packet could not be checked during dry-run.');
    }
  } else {
    inlineLimit = 256 * 1024;
    chunkLimit = 256 * 1024;
  }

  const scan = await scanSource(db, wanted, ctx, { inlineLimit, chunkLimit }, dependencies.mongoRetry);
  const imageSummary = sumImageMetrics(scan.collections);
  const backupDir = path.resolve(args['backup-dir'] || path.join('migration-backup', STAMP));
  const diskRequirement = backupDiskRequirement(scan.backupEjsonBytes, wanted.length);
  let availableBytes = null;
  let diskCheck = 'unavailable';
  let backupPathAvailable = !fs.existsSync(backupDir);
  try {
    availableBytes = availableDiskBytes(backupDir);
    diskCheck = availableBytes >= diskRequirement.requiredBytes ? 'sufficient' : 'insufficient';
  } catch (error) {
    if (!DRY) throw new Error('Unable to check local disk space before backup; migration stopped');
  }
  let encryptionKeyStatus = 'configured';
  if (DRY) {
    try {     encryptionKeyParser(); } catch (_) { encryptionKeyStatus = 'missing_or_invalid'; }
  }
  report.preflight = {
    mysql: { maxAllowedPacketBytes: sink ? sink.maxAllowedPacket : null, status: packetStatus },
    autoSeed: AUTO_SEED_ENABLED ? 'enabled' : 'disabled',
    images: imageSummary,
    imageChunkEstimateBasis: packetStatus === 'checked'
      ? 'MySQL max_allowed_packet profile'
      : MODE === 'sql' ? 'SQL export uses 256 KiB chunks' : 'conservative estimate: all blobs chunked at no more than 1 MiB',
    backupEncryptionKey: encryptionKeyStatus,
    backup: {
      directory: backupDir,
      ejsonBytes: scan.backupEjsonBytes,
      estimatedBytes: diskRequirement.estimatedBytes,
      requiredBytesWithMargin: diskRequirement.requiredBytes,
      marginPercent: diskRequirement.marginPercent,
      availableBytes,
      diskCheck,
      pathAvailable: backupPathAvailable,
    },
  };

  if (DRY) {
    report.ignoredCollectionCounts = await countReviewCollections(db, report.ignoredCollections, dependencies.mongoRetry);
    report.backupVerification = {
      status: 'not_run_dry_run',
      reason: 'dry-run estimates backup size but does not create an encrypted backup',
    };
    for (const name of wanted) {
      const source = scan.collections[name];
      report.collections[name] = {
        table: COLLECTIONS[name], source: source.source, inserted: source.transformable, skippedExisting: 0,
        failed: source.failures.length, withWarnings: source.warnings.length,
        bytes: source.binaryBytesByColumn ? source.totalBinaryBytes : 0,
        ...(source.binaryBytesByColumn ? {
          binaryBytesByColumn: source.binaryBytesByColumn,
          maxBytesByColumn: source.maxBytesByColumn,
          maxIndividualImageBytes: source.maxIndividualImageBytes,
          estimatedChunkRowsByColumn: source.estimatedChunkRowsByColumn,
          estimatedChunkRows: source.estimatedChunkRows,
        } : {}),
        backupEjsonBytes: source.backupEjsonBytes,
        targetCount: null,
        verdict: 'dry run',
      };
      for (const failure of source.failures) report.failures.push({ collection: name, _id: failure.id, error: failure.error });
      for (const warning of source.warnings) report.warnings.push({ collection: name, _id: warning.id, warnings: warning.warnings });
    }
    report.finishedAt = new Date().toISOString();
    const reportDir = path.resolve('migration-reports');
    fs.mkdirSync(reportDir, { recursive: true });
    const reportFile = path.join(reportDir, `migration-dry-run-${STAMP}.json`);
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
    log(`Image bytes (all binary columns): ${imageSummary.totalBinaryBytes} | max individual image: ${imageSummary.maxIndividualImageBytes}`);
    log(`Estimated encrypted backup requirement: ${diskRequirement.requiredBytes} bytes; local disk ${diskCheck}.`);
    const blockers = [];
    if (report.failures.length) blockers.push(`${report.failures.length} source record(s) failed transformation`);
    if (diskCheck !== 'sufficient') blockers.push(`backup disk check is ${diskCheck}`);
    if (!backupPathAvailable) blockers.push('backup destination already exists');
    if (encryptionKeyStatus !== 'configured') blockers.push('MIGRATION_BACKUP_KEY is missing or invalid for an encrypted real-run backup');
    if (MODE === 'mysql' && packetStatus !== 'checked') blockers.push('MySQL max_allowed_packet could not be checked');
    if (AUTO_SEED_ENABLED) blockers.push('AUTO_SEED must be disabled');
    log(blockers.length ? `Dry-run preflight BLOCKED: ${blockers.join('; ')}` : 'Dry-run preflight checks passed (this does not execute or authorize a migration).');
    log(`Dry run report: ${reportFile}`);
    return { exitCode: blockers.length ? 1 : 0, report };
  }

  if (!backupPathAvailable) throw new Error('Backup destination already exists; choose a new backup directory');
  if (diskCheck !== 'sufficient') throw new Error('Insufficient or unverified local disk space for encrypted backup; migration stopped');
  log(`\nCreating encrypted backup at ${backupDir}`);
  const backupResult = await backupWriter(
    db,
    wanted,
    backupDir,
    backupKey,
    Object.fromEntries(wanted.map((name) => {
      const source = scan.collections[name];
      return [name, {
        count: source.source,
        bytes: source.backupEjsonBytes,
        sha256: source.backupSha256,
        ...(source.binaryBytesByColumn ? {
          binaryBytesByColumn: source.binaryBytesByColumn,
          binarySha256ByColumn: source.binarySha256ByColumn,
        } : {}),
      }];
    })),
    log,
    dependencies.mongoRetry
  );
  report.backupDir = backupDir;
  report.backupCounts = backupResult.counts;
  report.backupVerification = backupResult.verification;
  report.imageSummary = imageSummary;

  // 4. Initialize the insert sink only after backup, packet and disk preflights pass.
  if (MODE === 'sql') {
    sink = new SqlSink(path.resolve(args.out || 'sql-dump'), (Number(args['max-file-mb']) || 8) * 1048576, backupKey);
    await sink.init();
    log(`\nWriting encrypted SQL files to ${sink.dir} (decrypt before import; run on EMPTY tables).`);
  }

  // 5. Migrate each collection.
  for (const name of wanted) {
    const table = COLLECTIONS[name];
    const coll = db.collection(name);
    const sourceCount = scan.collections[name].source;
    const stat = {
      table, source: sourceCount, inserted: 0, skippedExisting: 0, failed: 0, withWarnings: 0,
      bytes: scan.collections[name].totalBinaryBytes || 0,
      backupEjsonBytes: scan.collections[name].backupEjsonBytes,
      ...(scan.collections[name].binaryBytesByColumn ? {
        binaryBytesByColumn: scan.collections[name].binaryBytesByColumn,
        maxBytesByColumn: scan.collections[name].maxBytesByColumn,
        maxIndividualImageBytes: scan.collections[name].maxIndividualImageBytes,
        estimatedChunkRowsByColumn: scan.collections[name].estimatedChunkRowsByColumn,
        estimatedChunkRows: scan.collections[name].estimatedChunkRows,
      } : {}),
    };
    report.collections[name] = stat;
    log(`\n== ${name} -> ${table}   (${sourceCount} documents in MongoDB)`);
    const t0 = Date.now();

    const fail = (id, error) => { stat.failed++; report.failures.push({ collection: name, _id: String(id), error: String(error) }); console.error(`  FAILED ${name} ${id}: ${error}`); };
    const note = (id, warnings) => { if (warnings.length) { stat.withWarnings++; report.warnings.push({ collection: name, _id: String(id), warnings }); } };

    // Documents are streamed one image at a time so memory stays bounded. If a cursor is ever
    // interrupted, simply re-run: rows that already exist are skipped.
    async function* source() {
      yield* streamFindWithRetry(coll, {}, {
        batchSize: name === 'productimages' ? 1 : 200,
        ...dependencies.mongoRetry,
      });
    }

    let pending = [];
    async function flush() {
      if (!pending.length) return;
      const ids = pending.map((p) => p.row.id);
      const have = await sink.existingIds(table, ids);
      const todo = pending.filter((p) => { if (have.has(p.row.id)) { stat.skippedExisting++; return false; } return true; });
      pending = [];
      if (!todo.length || DRY) { stat.inserted += DRY ? todo.length : 0; return; }
      try {
        await sink.insertRowsTx(table, COLUMNS[name], todo.map((p) => p.row));
        stat.inserted += todo.length;
      } catch (batchErr) {
        // One bad record must not hide the others: retry individually to isolate it.
        for (const p of todo) {
          try { await sink.insertRowsTx(table, COLUMNS[name], [p.row]); stat.inserted++; } catch (e) { fail(p.row.id, `database insert failed (${e.code || 'unknown error'})`); }
        }
      }
    }

    let processed = 0; let pendingBytes = 0;
    for await (const doc of source()) {
      processed++;
      let result;
      try { result = transform[name](doc, ctx); } catch (e) { fail(doc._id, `transform: ${e.message}`); continue; }
      note(result.row.id, result.warnings);
      if (name === 'productimages') {
        try {
          if ((await sink.existingIds(table, [result.row.id])).has(result.row.id)) { stat.skippedExisting++; }
          else { await sink.insertImage(result.row); stat.inserted++; }
        } catch (e) { fail(result.row.id, `database insert failed (${e.code || 'unknown error'})`); }
        if (processed % 25 === 0 || processed === sourceCount) log(`  ${processed}/${sourceCount} images (${mb(stat.bytes)} MB read)`);
        continue;
      }
      pending.push(result);
      pendingBytes += JSON.stringify(result.row).length;
      if (pending.length >= BATCH || pendingBytes > 2 * 1048576) { await flush(); pendingBytes = 0; }
    }
    await flush();

    stat.targetCount = MODE === 'sql' ? null : await sink.count(table);
    const verdict = MODE === 'sql' ? 'sql written' : stat.targetCount >= sourceCount && stat.failed === 0 ? 'OK' : 'INCOMPLETE';
    stat.verdict = verdict;
    log(`  source ${sourceCount} | inserted ${stat.inserted} | already present ${stat.skippedExisting} | failed ${stat.failed} | warnings ${stat.withWarnings}` +
      (stat.targetCount !== null ? ` | MySQL now holds ${stat.targetCount}` : '') + `  [${verdict}]  ${((Date.now() - t0) / 1000).toFixed(1)}s` +
      (name === 'productimages' ? `  (${mb(stat.bytes)} MB of image data)` : ''));
  }

  // 6. Report.
  report.finishedAt = new Date().toISOString();
  const reportDir = path.resolve('migration-reports');
  fs.mkdirSync(reportDir, { recursive: true });
  const reportFile = path.join(reportDir, `migration-${DRY ? 'dry-run-' : ''}${STAMP}.json`);
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));

  const failed = Object.values(report.collections).reduce((n, c) => n + c.failed, 0);
  const incomplete = Object.values(report.collections).some((c) => c.verdict === 'INCOMPLETE');
  log('\n----------------------------------------------------------------------');
  log(`Report written to ${reportFile}`);
  if (DRY) log('Dry run finished: nothing was written to MongoDB or MySQL. A local report was generated; review failures/warnings above before any migration.');
  else if (failed || incomplete) log(`FINISHED WITH PROBLEMS: ${failed} record(s) failed. Fix the cause (see report) and re-run: already-migrated rows are skipped.`);
  else log('All selected collections migrated. NEXT STEP: run  npm run migrate:verify  to prove the data matches (this script does not claim success on its own).');
  return { exitCode: failed || incomplete ? 1 : 0, report };
  } finally {
    try {
      if (sink) await sink.close();
    } finally {
      await client.close();
    }
  }
}

function reportMigrationError(error) {
  const code = error && error.code ? ` (${error.code})` : '';
  console.error(`\nMIGRATION ABORTED: ${error && error.name ? error.name : 'unexpected error'}${code}`);
  if (error && error.code === 'MIGRATION_KEY_INVALID') {
    console.error('Configure MIGRATION_BACKUP_KEY as 64 hexadecimal characters before a real run.');
  }
  if (error && error.code === 'MIGRATION_SOURCE_DATABASE_INVALID') {
    console.error('Set MONGODB_DB=test to select the required MongoDB source database.');
  }
  if (error && error.code === 'MIGRATION_BACKUP_VERIFY_FAILED') console.error(error.message);
}

if (require.main === module) {
  runMigration({ env: process.env, loadEnvironment: loadBackendEnv })
    .then((result) => {
      if (result && result.error) console.error(result.error);
      process.exitCode = result ? result.exitCode : 0;
    })
    .catch((error) => {
      reportMigrationError(error);
      process.exitCode = 1;
    });
}

module.exports = { runMigration, parseArgs, MysqlSink, SqlSink };

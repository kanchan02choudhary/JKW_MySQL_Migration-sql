const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  missingCollections, compareIds, compareBlob, imageMetrics, backupDiskRequirement,
} = require('../migration/lib/safetyChecks');
const { BLOB_COLUMNS } = require('../migration/lib/transform');
const { scanSource } = require('../migration/lib/preflight');
const { BSON } = require('mongodb');
const { fingerprintChunkedBlob, readChunkedBlob } = require('../migration/lib/chunkedBlob');
const { insertImageAndVerify } = require('../migration/lib/insertImageAndVerify');
const { EncryptedFileWriter, decryptFile, parseEncryptionKey } = require('../migration/lib/secureFile');
const { verifyEncryptedBackupFile } = require('../migration/lib/backupVerifier');
const { writeEncryptedBackup } = require('../migration/lib/encryptedBackup');
const { ignoredCollectionNames, countReviewCollections } = require('../migration/lib/ignoredCollections');
const { REQUIRED_TABLES, missingRequiredTables } = require('../database/schemaGuard');
const { COLLECTIONS } = require('../migration/lib/transform');

test('required collection preflight identifies every missing configured collection', () => {
  assert.deepEqual(missingCollections(['admins', 'users', 'leads'], ['admins']), ['users', 'leads']);
});

test('database schema guard requires product image chunk storage', () => {
  const existingTables = REQUIRED_TABLES.filter((table) => table !== 'product_image_chunks');
  assert.deepEqual(missingRequiredTables(existingTables), ['product_image_chunks']);
});

test('ignored collection report lists omitted names and counts review collections only', async () => {
  const ignored = ignoredCollectionNames(
    ['leads', 'contacts', 'productimages', 'galleryimages', 'testimonials'],
    COLLECTIONS
  );
  assert.deepEqual(ignored, ['contacts', 'galleryimages', 'testimonials']);

  const reads = [];
  const counts = { contacts: 16, galleryimages: 9, testimonials: 3 };
  const db = {
    collection(name) {
      return {
        async countDocuments(filter) {
          assert.deepEqual(filter, {});
          reads.push(name);
          return counts[name];
        },
      };
    },
  };
  assert.deepEqual(await countReviewCollections(db, ignored), counts);
  assert.deepEqual(reads, ['contacts', 'galleryimages', 'testimonials']);
});

test('ID comparison reports every absent source ID and unexpected target ID', () => {
  assert.deepEqual(compareIds(['a', 'b', 'c'], ['b', 'd']), { missing: ['a', 'c'], unexpected: ['d'] });
});

test('blob verification distinguishes missing bytes, length mismatch and SHA-256 mismatch', () => {
  const expected = Buffer.from('original image bytes');
  const digest = crypto.createHash('sha256').update(expected).digest('hex');
  assert.deepEqual(compareBlob(expected, { length: expected.length, sha256: digest }), { status: 'match' });
  assert.deepEqual(compareBlob(expected, null), { status: 'missing_data', expectedLength: expected.length });
  assert.deepEqual(compareBlob(expected, { length: expected.length - 1, sha256: digest }), {
    status: 'length_mismatch', expectedLength: expected.length, actualLength: expected.length - 1, hashMismatch: false,
  });
  assert.deepEqual(compareBlob(expected, { length: expected.length, sha256: '0'.repeat(64) }), { status: 'hash_mismatch' });
  assert.deepEqual(compareBlob(expected, { length: expected.length - 1, sha256: '0'.repeat(64) }), {
    status: 'length_mismatch', expectedLength: expected.length, actualLength: expected.length - 1, hashMismatch: true,
  });
  assert.deepEqual(compareBlob(null, { length: 1, sha256: digest }), { status: 'unexpected_data' });
});

test('image size metrics include original and every optional binary variant', () => {
  const row = {
    data: Buffer.alloc(17), thumbnail_data: Buffer.alloc(7),
    section_data: Buffer.alloc(9), hero_data: Buffer.alloc(11),
  };
  const metrics = imageMetrics(row, 10, 4);
  assert.deepEqual(metrics.binaryBytesByColumn, {
    data: 17, thumbnail_data: 7, section_data: 9, hero_data: 11,
  });
  assert.equal(metrics.totalBinaryBytes, 44);
  assert.equal(metrics.imageBytes, 44);
  assert.equal(metrics.estimatedChunkRows, 8);
  assert.deepEqual(metrics.estimatedChunkRowsByColumn, {
    data: 5, thumbnail_data: 0, section_data: 0, hero_data: 3,
  });
  assert.deepEqual(BLOB_COLUMNS, ['data', 'thumbnail_data', 'section_data', 'hero_data']);
});

test('preflight counts original BSON image bytes and variants even when a row is untransformable', async () => {
  const doc = {
    _id: 'invalid-id',
    data: new BSON.Binary(Buffer.from('original')),
    thumbnailData: new BSON.Binary(Buffer.from('thumb')),
    sectionData: new BSON.Binary(Buffer.from('section')),
    heroData: new BSON.Binary(Buffer.from('hero')),
  };
  const cursor = {
    sort() { return this; },
    batchSize() { return this; },
    async *[Symbol.asyncIterator]() { yield doc; },
  };
  const collection = { async countDocuments() { return 1; }, find() { return cursor; } };
  const result = await scanSource({ collection: () => collection }, ['productimages'], {}, { inlineLimit: 4, chunkLimit: 3 });
  const stats = result.collections.productimages;
  assert.equal(stats.totalBinaryBytes, 24);
  assert.equal(stats.binaryBytesByColumn.data, 8);
  assert.equal(stats.binaryBytesByColumn.thumbnail_data, 5);
  assert.equal(stats.binaryBytesByColumn.section_data, 7);
  assert.equal(stats.binaryBytesByColumn.hero_data, 4);
  assert.deepEqual(stats.binarySha256ByColumn, {
    data: crypto.createHash('sha256').update('original').digest('hex'),
    thumbnail_data: crypto.createHash('sha256').update('thumb').digest('hex'),
    section_data: crypto.createHash('sha256').update('section').digest('hex'),
    hero_data: crypto.createHash('sha256').update('hero').digest('hex'),
  });
  assert.equal(stats.maxIndividualImageBytes, 24);
  assert.equal(stats.transformable, 0);
  assert.equal(stats.failures.length, 1);
});

test('backup estimate includes per-file encryption overhead and safety margin', () => {
  assert.deepEqual(backupDiskRequirement(1000, 2, 0.1), {
    estimatedBytes: 1072, requiredBytes: 1180, marginPercent: 10,
  });
});

function chunkConnection(chunks, pageSize = 2) {
  return {
    async execute(sql, params) {
      if (sql.includes('COALESCE(SUM')) {
        return [[{ total: chunks.reduce((sum, item) => sum + item.chunk.length, 0) }]];
      }
      const lastSeq = params[2];
      return [chunks.filter((item) => item.seq > lastSeq).slice(0, pageSize)];
    },
  };
}

test('chunked images are paged in batches and fingerprinted without concatenating all chunks', async () => {
  const chunks = [
    { seq: 0, chunk: Buffer.from('first-') },
    { seq: 1, chunk: Buffer.from('second-') },
    { seq: 2, chunk: Buffer.from('third') },
  ];
  const conn = chunkConnection(chunks);
  const expected = Buffer.from('first-second-third');
  const fp = await fingerprintChunkedBlob(conn, 'image-id', 'data');
  assert.equal(fp.length, expected.length);
  assert.equal(fp.sha256, crypto.createHash('sha256').update(expected).digest('hex'));
  assert.deepEqual(await readChunkedBlob(conn, 'image-id', 'data'), expected);
});

test('chunked image reads reject gaps instead of returning partial bytes', async () => {
  const conn = chunkConnection([{ seq: 0, chunk: Buffer.from('a') }, { seq: 2, chunk: Buffer.from('c') }], 1);
  await assert.rejects(fingerprintChunkedBlob(conn, 'image-id', 'data'), /sequence is incomplete/);
});

test('image integrity failure rolls back the insert transaction', async () => {
  const events = [];
  const conn = {
    async beginTransaction() { events.push('begin'); },
    async commit() { events.push('commit'); },
    async rollback() { events.push('rollback'); },
    release() { events.push('release'); },
  };
  const pool = { async getConnection() { return conn; } };
  const productImage = {
    async insertImage() { events.push('insert'); },
    async fingerprint() {
      return {
        data: { length: 3, sha256: '0'.repeat(64) },
        thumbnail_data: null, section_data: null, hero_data: null,
      };
    },
  };
  const row = {
    id: 'a'.repeat(24), data: Buffer.from('abc'), thumbnail_data: null, section_data: null, hero_data: null,
    thumbnail_content_type: null, section_content_type: null, hero_content_type: null, content_type: 'image/png',
    filename: 'image.png', legacy_extra: null, created_at: '2024-01-01 00:00:00.000', updated_at: '2024-01-01 00:00:00.000',
  };
  await assert.rejects(insertImageAndVerify(pool, productImage, row), /Image integrity verification failed for data/);
  assert.deepEqual(events, ['begin', 'insert', 'rollback', 'release']);
});

test('encrypted backup artifacts decrypt as a stream and keys are never written to the file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-migration-safety-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source.enc');
  const destination = path.join(dir, 'restored.jsonl');
  const key = parseEncryptionKey('ab'.repeat(32));
  const plaintext = Buffer.alloc(1024 * 1024 + 19, 0x5a);
  const writer = new EncryptedFileWriter(source, key);
  writer.write(plaintext.subarray(0, 512 * 1024));
  writer.write(plaintext.subarray(512 * 1024));
  writer.close();

  const encrypted = fs.readFileSync(source);
  assert.equal(encrypted.includes(key), false);
  await decryptFile(source, destination, key);
  assert.deepEqual(fs.readFileSync(destination), plaintext);
  await assert.rejects(decryptFile(source, destination, key), { code: 'EEXIST' });
});

function oneDocumentDatabase(collectionName, document) {
  const cursor = {
    sort() { return this; },
    batchSize() { return this; },
    async *[Symbol.asyncIterator]() { yield document; },
  };
  return {
    databaseName: 'test',
    collection(name) {
      assert.equal(name, collectionName);
      return {
        async countDocuments() { return 1; },
        find() { return cursor; },
      };
    },
  };
}

function backupExpectation(source) {
  return {
    count: source.source,
    bytes: source.backupEjsonBytes,
    sha256: source.backupSha256,
    binaryBytesByColumn: source.binaryBytesByColumn,
    binarySha256ByColumn: source.binarySha256ByColumn,
  };
}

test('encrypted backup is read back and verifies EJSON and every image binary variant', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const document = {
    _id: new BSON.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa'),
    data: new BSON.Binary(Buffer.from('original-image')),
    thumbnailData: new BSON.Binary(Buffer.from('thumb')),
    sectionData: new BSON.Binary(Buffer.from('section')),
    heroData: new BSON.Binary(Buffer.from('hero')),
    contentType: 'image/png',
  };
  const db = oneDocumentDatabase('productimages', document);
  const scan = await scanSource(db, ['productimages'], {}, { inlineLimit: 4, chunkLimit: 3 });
  const source = scan.collections.productimages;
  const key = Buffer.alloc(32, 0x3c);
  const backupDir = path.join(dir, 'backup');
  const result = await writeEncryptedBackup(
    db,
    ['productimages'],
    backupDir,
    key,
    { productimages: backupExpectation(source) }
  );

  assert.deepEqual(result.counts, { productimages: 1 });
  assert.equal(result.verification.status, 'verified');
  assert.deepEqual(result.verification.collections.productimages.binaryBytesByColumn, source.binaryBytesByColumn);
  assert.equal(result.verification.collections.productimages.ejsonSha256, 'match');
  assert.equal(result.verification.collections.productimages.binarySha256, 'match');
  assert.deepEqual(fs.readdirSync(backupDir).sort(), ['VERIFIED.json', 'productimages.jsonl.enc']);
});

test('backup writer rejects a decrypted binary mismatch before it can return to migration', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-mismatch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const document = {
    _id: new BSON.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb'),
    data: new BSON.Binary(Buffer.from('original-image')),
    thumbnailData: null,
    sectionData: null,
    heroData: null,
  };
  const db = oneDocumentDatabase('productimages', document);
  const scan = await scanSource(db, ['productimages'], {}, { inlineLimit: 4, chunkLimit: 3 });
  const source = scan.collections.productimages;
  const expected = backupExpectation(source);
  expected.binarySha256ByColumn.data = '0'.repeat(64);
  const backupDir = path.join(dir, 'backup');

  await assert.rejects(
    writeEncryptedBackup(db, ['productimages'], backupDir, Buffer.alloc(32, 0x4d), { productimages: expected }),
    (error) => error.code === 'MIGRATION_BACKUP_VERIFY_FAILED' && /data binary SHA-256 mismatch/.test(error.message)
  );
  assert.deepEqual(fs.readdirSync(backupDir), []);
  assert.equal(fs.readdirSync(backupDir).some((name) => name.endsWith('.jsonl')), false);
});

test('backup verifier rejects an invalid authentication tag without plaintext output', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-tag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'products.jsonl.enc');
  const key = Buffer.alloc(32, 0x5e);
  const plaintext = Buffer.from('{"_id":"one"}\n');
  const writer = new EncryptedFileWriter(filename, key);
  writer.write(plaintext);
  writer.close();

  const encrypted = fs.readFileSync(filename);
  encrypted[encrypted.length - 1] ^= 1;
  fs.writeFileSync(filename, encrypted);
  await assert.rejects(
    verifyEncryptedBackupFile(filename, key, 'products', {
      count: 1,
      bytes: plaintext.length,
      sha256: crypto.createHash('sha256').update(plaintext).digest('hex'),
    }),
    (error) => error.code === 'MIGRATION_BACKUP_VERIFY_FAILED' && /decryption or authentication failed/.test(error.message)
  );
  assert.deepEqual(fs.readdirSync(dir), ['products.jsonl.enc']);
});

test('backup verifier validates empty collections and rejects count, size, and EJSON hash mismatches', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-empty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'leads.jsonl.enc');
  const key = Buffer.alloc(32, 0x6f);
  const writer = new EncryptedFileWriter(filename, key);
  writer.close();
  const expected = {
    count: 0,
    bytes: 0,
    sha256: crypto.createHash('sha256').digest('hex'),
  };

  assert.deepEqual(await verifyEncryptedBackupFile(filename, key, 'leads', expected), {
    documents: 0,
    ejsonBytes: 0,
    ejsonSha256: 'match',
  });
  for (const mismatch of [
    { count: 1 },
    { bytes: 1 },
    { sha256: '0'.repeat(64) },
  ]) {
    await assert.rejects(
      verifyEncryptedBackupFile(filename, key, 'leads', { ...expected, ...mismatch }),
      (error) => error.code === 'MIGRATION_BACKUP_VERIFY_FAILED'
    );
  }
});

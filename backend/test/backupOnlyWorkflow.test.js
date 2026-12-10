const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BSON } = require('mongodb');
const { runBackupOnly, REQUIRED_BACKUP_COLLECTIONS } = require('../migration/lib/backupOnlyWorkflow');
const { ORDER } = require('../migration/lib/transform');
const { REVIEW_COLLECTIONS } = require('../migration/lib/ignoredCollections');

function makeCursor(documents) {
  return {
    sort() { return this; },
    batchSize() { return this; },
    async *[Symbol.asyncIterator]() {
      for (const document of documents) yield document;
    },
  };
}

function makeSourceDatabase(documentsByCollection) {
  const reads = [];
  return {
    databaseName: 'test',
    reads,
    listCollections() {
      return {
        async toArray() {
          return [...REQUIRED_BACKUP_COLLECTIONS, 'unrelatedappdata'].map((name) => ({ name }));
        },
      };
    },
    collection(name) {
      assert.ok(REQUIRED_BACKUP_COLLECTIONS.includes(name), `unexpected collection read: ${name}`);
      reads.push(name);
      const documents = documentsByCollection[name] || [];
      return {
        async countDocuments(filter) {
          assert.deepEqual(filter, {});
          return documents.length;
        },
        find(filter) {
          assert.deepEqual(filter, {});
          return makeCursor(documents);
        },
      };
    },
  };
}

test('backup-only archives approved and ignored collections with verified encrypted read-back and no MySQL calls', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-only-test-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const documentsByCollection = Object.fromEntries(REQUIRED_BACKUP_COLLECTIONS.map((name) => [name, []]));
  documentsByCollection.products.push({
    _id: new BSON.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa'),
    image: new BSON.Binary(Buffer.from([0, 1, 2, 255])),
  });
  documentsByCollection.productimages.push({
    _id: new BSON.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb'),
    data: new BSON.Binary(Buffer.from('original-image-bytes')),
    thumbnailData: new BSON.Binary(Buffer.from('thumbnail')),
    sectionData: null,
    heroData: null,
  });
  documentsByCollection.contacts.push({
    _id: new BSON.ObjectId('cccccccccccccccccccccccc'),
    attachment: new BSON.Binary(Buffer.from('contact-attachment')),
  });
  const sourceDb = makeSourceDatabase(documentsByCollection);
  const operations = [];
  const mysql = Object.fromEntries(
    ['connectDB', 'insertRowsTx', 'insertImage', 'update', 'delete', 'closeDB'].map((method) => [
      method,
      () => operations.push(`mysql.${method}`),
    ])
  );
  const backupRoot = path.join(tempDir, 'encrypted-backup');
  const result = await runBackupOnly({
    env: {
      MONGODB_DB: 'test',
      MONGODB_URI: 'mongodb://mock.invalid',
      MIGRATION_BACKUP_KEY: 'ab'.repeat(32),
    },
    backupDir: backupRoot,
    getAvailableDiskBytes: () => 10_000_000,
    createMongoClient(uri) {
      assert.equal(uri, 'mongodb://mock.invalid');
      return {
        async connect() { operations.push('mongo.connect'); },
        db(name) {
          assert.equal(name, 'test');
          return sourceDb;
        },
        async close() { operations.push('mongo.close'); },
      };
    },
    mysql,
  });

  assert.deepEqual(ORDER, result.groups[0].collections);
  assert.deepEqual(REVIEW_COLLECTIONS, result.groups[1].collections);
  assert.deepEqual(result.groups.map((group) => group.name), ['migration', 'ignored-archive']);
  assert.equal(result.groups[0].counts.products, 1);
  assert.equal(result.groups[0].counts.productimages, 1);
  assert.equal(result.groups[1].counts.contacts, 1);
  assert.equal(result.groups[0].verification.status, 'verified');
  assert.equal(result.groups[1].verification.status, 'verified');
  assert.equal(result.groups[0].verification.collections.productimages.binarySha256, 'match');
  assert.deepEqual(
    fs.readdirSync(path.join(backupRoot, 'migration')).sort(),
    [...ORDER.map((name) => `${name}.jsonl.enc`), 'VERIFIED.json'].sort()
  );
  assert.deepEqual(
    fs.readdirSync(path.join(backupRoot, 'ignored-archive')).sort(),
    [...REVIEW_COLLECTIONS.map((name) => `${name}.jsonl.enc`), 'VERIFIED.json'].sort()
  );
  assert.equal(fs.existsSync(path.join(backupRoot, 'BACKUP_VERIFIED.json')), true);
  assert.equal(sourceDb.reads.includes('unrelatedappdata'), false);
  assert.deepEqual(operations, ['mongo.connect', 'mongo.close']);
});

test('backup-only rejects missing required collections before reading or writing files', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-only-missing-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const sourceDb = {
    databaseName: 'test',
    listCollections() {
      return { async toArray() { return [{ name: ORDER[0] }]; } };
    },
    collection() {
      throw new Error('collection data must not be read');
    },
  };
  const backupRoot = path.join(tempDir, 'backup');

  await assert.rejects(
    runBackupOnly({
      env: {
        MONGODB_DB: 'test',
        MONGODB_URI: 'mongodb://mock.invalid',
        MIGRATION_BACKUP_KEY: 'cd'.repeat(32),
      },
      backupDir: backupRoot,
      createMongoClient() {
        return {
          async connect() {},
          db() { return sourceDb; },
          async close() {},
        };
      },
    }),
    (error) => error.code === 'MIGRATION_BACKUP_COLLECTION_MISSING' && error.message.includes(REVIEW_COLLECTIONS[0])
  );
  assert.equal(fs.existsSync(backupRoot), false);
});

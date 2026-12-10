const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { BSON } = require('mongodb');
const { streamFindWithRetry, withMongoReadRetry, isTransientMongoNetworkError } = require('../migration/lib/mongoReadRetry');
const { writeEncryptedBackup } = require('../migration/lib/encryptedBackup');
const { runMigration } = require('../migration/migrate-mongodb-to-mysql');

function networkError(name = 'PoolClearedOnNetworkError') {
  const error = new Error('simulated network interruption');
  error.name = name;
  return error;
}

test('PoolClearedOnNetworkError resumes a sorted cursor after the last yielded ID', async () => {
  const filters = [];
  const delays = [];
  let calls = 0;
  const collection = {
    find(filter) {
      filters.push(filter);
      calls += 1;
      return {
        sort() { return this; },
        batchSize() { return this; },
        async *[Symbol.asyncIterator]() {
          if (calls === 1) {
            yield { _id: 1, value: 'first' };
            throw networkError();
          }
          yield { _id: 2, value: 'second' };
        },
      };
    },
  };
  const received = [];
  for await (const document of streamFindWithRetry(collection, {}, {
    delay: async (ms) => delays.push(ms),
  })) received.push(document);

  assert.deepEqual(received.map((document) => document._id), [1, 2]);
  assert.deepEqual(filters, [{}, { _id: { $gt: 1 } }]);
  assert.deepEqual(delays, [250]);
});

test('Mongo read retries are bounded and non-network errors are not retried', async () => {
  assert.equal(isTransientMongoNetworkError(networkError()), true);
  assert.equal(isTransientMongoNetworkError(new Error('authentication failed')), false);

  let attempts = 0;
  const delays = [];
  await assert.rejects(
    withMongoReadRetry(() => {
      attempts += 1;
      throw networkError();
    }, { delay: async (ms) => delays.push(ms) }),
    { name: 'PoolClearedOnNetworkError' }
  );
  assert.equal(attempts, 4);
  assert.deepEqual(delays, [250, 500, 1000]);

  attempts = 0;
  await assert.rejects(withMongoReadRetry(() => {
    attempts += 1;
    throw new Error('authentication failed');
  }), /authentication failed/);
  assert.equal(attempts, 1);
});

test('migration closes the MongoDB client when bounded retries are exhausted', async () => {
  let listAttempts = 0;
  let closed = false;
  let mysqlCreated = false;
  const client = {
    db(name) {
      assert.equal(name, 'test');
      return {
        databaseName: 'test',
        listCollections() {
          return {
            async toArray() {
              listAttempts += 1;
              throw networkError();
            },
          };
        },
      };
    },
    async connect() {},
    async close() { closed = true; },
  };

  await assert.rejects(
    runMigration({
      env: { MONGODB_DB: 'test', MONGODB_URI: 'mongodb://mock.invalid' },
      argv: [],
      log() {},
      createMongoClient() { return client; },
      createMysqlSink() { mysqlCreated = true; throw new Error('MySQL must not initialize'); },
      mongoRetry: { maxRetries: 2, delay: async () => {} },
    }),
    { name: 'PoolClearedOnNetworkError' }
  );
  assert.equal(listAttempts, 3);
  assert.equal(closed, true);
  assert.equal(mysqlCreated, false);
});

test('encrypted backup completes and verifies after a transient cursor interruption', async (t) => {
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-retry-success-'));
  t.after(() => fs.rmSync(backupRoot, { recursive: true, force: true }));
  const docs = [{ _id: 'a', payload: 'first' }, { _id: 'b', payload: 'second' }];
  const serialized = docs.map((document) => `${BSON.EJSON.stringify(document, { relaxed: false })}\n`);
  const plaintext = Buffer.from(serialized.join(''), 'utf8');
  let cursorCount = 0;
  const collection = {
    find(filter) {
      cursorCount += 1;
      assert.deepEqual(filter, cursorCount === 1 ? {} : { _id: { $gt: 'a' } });
      return {
        sort() { return this; },
        batchSize() { return this; },
        async *[Symbol.asyncIterator]() {
          if (cursorCount === 1) {
            yield docs[0];
            throw networkError();
          }
          yield docs[1];
        },
      };
    },
  };
  const result = await writeEncryptedBackup(
    { databaseName: 'test', collection: () => collection },
    ['products'],
    path.join(backupRoot, 'migration'),
    Buffer.alloc(32, 0x7b),
    {
      products: {
        count: docs.length,
        bytes: plaintext.length,
        sha256: crypto.createHash('sha256').update(plaintext).digest('hex'),
      },
    },
    () => {},
    { delay: async () => {} }
  );

  assert.equal(cursorCount, 2);
  assert.equal(result.verification.status, 'verified');
  assert.equal(result.counts.products, 2);
  assert.equal(fs.existsSync(path.join(backupRoot, 'migration', 'VERIFIED.json')), true);
});

test('failed encrypted backup removes staging data and never writes a verified marker', async (t) => {
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-retry-failure-'));
  t.after(() => fs.rmSync(backupRoot, { recursive: true, force: true }));
  const outputDir = path.join(backupRoot, 'migration');
  const collection = {
    async countDocuments() { return 0; },
    find() {
      return {
        sort() { return this; },
        batchSize() { return this; },
        async *[Symbol.asyncIterator]() {
          throw networkError();
        },
      };
    },
  };

  await assert.rejects(
    writeEncryptedBackup(
      { databaseName: 'test', collection: () => collection },
      ['products'],
      outputDir,
      Buffer.alloc(32, 0x7a),
      { products: { count: 0, bytes: 0, sha256: crypto.createHash('sha256').digest('hex') } },
      () => {},
      { maxRetries: 1, delay: async () => {} }
    ),
    { name: 'PoolClearedOnNetworkError' }
  );

  assert.deepEqual(fs.readdirSync(outputDir), []);
  assert.equal(fs.existsSync(path.join(outputDir, 'VERIFIED.json')), false);
});

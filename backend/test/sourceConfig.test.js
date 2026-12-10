const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  BACKEND_ENV_PATH,
  loadBackendEnv,
  requireSourceDatabaseName,
  selectSourceDatabase,
} = require('../migration/lib/sourceConfig');
const { writeEncryptedBackup } = require('../migration/lib/encryptedBackup');
const { runMigration } = require('../migration/migrate-mongodb-to-mysql');
const { runVerification } = require('../migration/verify-migration');
const { runBackupOnly } = require('../migration/lib/backupOnlyWorkflow');

test('backend dotenv loading is cwd-independent and preserves process environment precedence', () => {
  let options;
  loadBackendEnv({
    config(value) {
      options = value;
      return {};
    },
  });

  assert.equal(BACKEND_ENV_PATH, path.resolve(__dirname, '../.env'));
  assert.deepEqual(options, { path: BACKEND_ENV_PATH, override: false });
});

test('missing or incorrect source database names fail before requesting a MongoDB handle', () => {
  for (const env of [{}, { MONGODB_DB: '' }, { MONGODB_DB: 'another-db' }]) {
    let databaseHandleRequests = 0;
    const client = {
      db() {
        databaseHandleRequests += 1;
        return { databaseName: 'test' };
      },
    };

    assert.throws(
      () => selectSourceDatabase(client, requireSourceDatabaseName(env)),
      { code: 'MIGRATION_SOURCE_DATABASE_INVALID' }
    );
    assert.equal(databaseHandleRequests, 0);
  }
});

test('source database selector returns only a MongoDB handle named test', () => {
  const calls = [];
  const expectedDb = { databaseName: 'test' };
  const client = {
    db(name) {
      calls.push(name);
      return expectedDb;
    },
  };

  assert.equal(selectSourceDatabase(client, requireSourceDatabaseName({ MONGODB_DB: 'test' })), expectedDb);
  assert.deepEqual(calls, ['test']);
  assert.throws(
    () => selectSourceDatabase({ db() { throw new Error('must not be called'); } }, 'another-db'),
    { code: 'MIGRATION_SOURCE_DATABASE_INVALID' }
  );
  assert.throws(
    () => selectSourceDatabase({ db() { return { databaseName: 'another-db' }; } }, 'test'),
    { code: 'MIGRATION_SOURCE_DATABASE_INVALID' }
  );
});

test('encrypted backup rejects a non-test database before creating backup files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-source-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backupDir = path.join(dir, 'backup');

  await assert.rejects(
    writeEncryptedBackup({ databaseName: 'another-db' }, [], backupDir, Buffer.alloc(32), {}),
    { code: 'MIGRATION_SOURCE_DATABASE_INVALID' }
  );
  assert.equal(fs.existsSync(backupDir), false);
});

test('migration and verification workflows reject missing or incorrect databases before any I/O', async () => {
  for (const env of [{}, { MONGODB_DB: '' }, { MONGODB_DB: 'another-db' }]) {
    const calls = [];
    const neverCall = (name) => (...args) => { calls.push(name); throw new Error(`${name} must not run`); };
    const dependencies = {
      env,
      loadEnvironment: () => calls.push('loadEnvironment'),
      createMongoClient: neverCall('mongoClient'),
      createMysqlSink: neverCall('mysqlSink'),
      writeEncryptedBackup: neverCall('backupWriter'),
      mysql: {
        connectDB: neverCall('mysql.connect'),
        insertRowsTx: neverCall('mysql.insert'),
        update: neverCall('mysql.update'),
        delete: neverCall('mysql.delete'),
      },
    };

    await assert.rejects(runMigration(dependencies), { code: 'MIGRATION_SOURCE_DATABASE_INVALID' });
    await assert.rejects(runVerification(dependencies), { code: 'MIGRATION_SOURCE_DATABASE_INVALID' });
    assert.deepEqual(calls, ['loadEnvironment', 'loadEnvironment']);
  }
});

test('backup-only workflow rejects a missing or incorrect database before creating clients or files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkw-backup-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const env of [{}, { MONGODB_DB: 'another-db' }]) {
    let clientCreated = false;
    await assert.rejects(
      runBackupOnly({
        env,
        backupDir: path.join(dir, 'must-not-exist'),
        loadEnvironment: () => {},
        createMongoClient() {
          clientCreated = true;
          throw new Error('MongoDB client must not be created');
        },
        mysql: {
          connectDB() { throw new Error('MySQL must not connect'); },
          insertRowsTx() { throw new Error('MySQL must not write'); },
        },
      }),
      { code: 'MIGRATION_SOURCE_DATABASE_INVALID' }
    );
    assert.equal(clientCreated, false);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

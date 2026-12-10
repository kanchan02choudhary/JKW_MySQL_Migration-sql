const path = require('path');

const EXPECTED_MONGODB_DATABASE = 'test';
const BACKEND_ENV_PATH = path.resolve(__dirname, '../../.env');

function loadBackendEnv(dotenv = require('dotenv')) {
  return dotenv.config({ path: BACKEND_ENV_PATH, override: false });
}

function invalidSourceDatabaseError() {
  const error = new Error('MONGODB_DB must be explicitly configured as "test".');
  error.code = 'MIGRATION_SOURCE_DATABASE_INVALID';
  return error;
}

function requireSourceDatabaseName(env = process.env) {
  if (env.MONGODB_DB !== EXPECTED_MONGODB_DATABASE) throw invalidSourceDatabaseError();
  return EXPECTED_MONGODB_DATABASE;
}

function assertSourceDatabase(db) {
  if (!db || db.databaseName !== EXPECTED_MONGODB_DATABASE) throw invalidSourceDatabaseError();
  return db;
}

function selectSourceDatabase(client, databaseName) {
  if (databaseName !== EXPECTED_MONGODB_DATABASE) throw invalidSourceDatabaseError();
  return assertSourceDatabase(client.db(EXPECTED_MONGODB_DATABASE));
}

module.exports = {
  BACKEND_ENV_PATH,
  loadBackendEnv,
  requireSourceDatabaseName,
  selectSourceDatabase,
  assertSourceDatabase,
};

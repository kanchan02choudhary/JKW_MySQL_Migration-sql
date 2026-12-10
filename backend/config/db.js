const mysql = require('mysql2');

// All connection details come from environment variables. Nothing is hard-coded and there is NO default host:
// the database host must always be set explicitly (never assume "localhost").
const REQUIRED = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];

let pool = null;
let maxPacket = 1024 * 1024; // conservative until we read the real server value

function sslOptions() {
  if (String(process.env.DB_SSL || '').toLowerCase() !== 'true') return undefined;
  const opts = { rejectUnauthorized: String(process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false' };
  if (process.env.DB_SSL_CA) opts.ca = process.env.DB_SSL_CA.replace(/\\n/g, '\n');
  return opts;
}

function buildConfig(env = process.env) {
  const missing = REQUIRED.filter((key) => !env[key] && !(key === 'DB_PASSWORD' && env[key] === ''));
  if (missing.length) {
    throw new Error(`Missing database environment variable(s): ${missing.join(', ')}. See .env.example.`);
  }
  return {
    host: env.DB_HOST,
    port: Number(env.DB_PORT) || 3306,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    charset: 'utf8mb4',
    // Dates are exchanged as UTC strings and parsed by us, so results never depend on server/driver time zones.
    timezone: 'Z',
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: Number(env.DB_POOL_SIZE) || 5,
    queueLimit: 0,
    connectTimeout: Number(env.DB_CONNECT_TIMEOUT) || 15000,
    enableKeepAlive: true,
    ssl: sslOptions(),
  };
}

// Shared by the app and the migration tooling so both behave identically.
function createPool(env = process.env) {
  const core = mysql.createPool(buildConfig(env));
  // Strict mode: a value that does not fit is an error, never silently truncated (important for "zero data loss").
  core.on('connection', (connection) => {
    connection.query("SET SESSION sql_mode = TRIM(BOTH ',' FROM CONCAT(@@SESSION.sql_mode, ',STRICT_ALL_TABLES'))");
  });
  return core.promise();
}

async function connectDB() {
  if (pool) return pool;
  pool = createPool();
  const [[row]] = await pool.query('SELECT VERSION() AS version, @@max_allowed_packet AS packet');
  maxPacket = Number(row.packet) || maxPacket;
  console.log(`MySQL connected (server ${row.version}, max_allowed_packet ${maxPacket} bytes)`);
  return pool;
}

function getPool() {
  if (!pool) throw new Error('Database not connected. Call connectDB() first.');
  return pool;
}

// Runs fn(connection) inside one transaction; rolls back on any error.
async function withTransaction(fn) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await fn(connection);
    await connection.commit();
    return result;
  } catch (err) {
    try { await connection.rollback(); } catch (_) { /* connection already gone */ }
    throw err;
  } finally {
    connection.release();
  }
}

// ---- value helpers -------------------------------------------------------------------------------------------
function toSqlDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${value}`);
  return d.toISOString().replace('T', ' ').replace('Z', '');
}

function fromSqlDate(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  return new Date(`${String(value).replace(' ', 'T')}Z`);
}

// JSON columns come back as objects on MySQL but as strings on MariaDB (JSON is an alias for LONGTEXT there).
function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch (_) { return fallback; }
  }
  return value;
}

// Fields that existed on a MongoDB document but are not part of the schema were preserved in `legacy_extra`.
// The old API returned them (Mongoose only enforces the schema on writes), so they are handed back unchanged.
// Keys starting with `dangling_` / `_invalid` are migration bookkeeping and are never exposed.
function legacyFields(value) {
  const extra = parseJson(value, null);
  if (!extra || typeof extra !== 'object') return {};
  const out = {};
  for (const key of Object.keys(extra)) if (!key.startsWith('dangling_') && key !== '_invalid') out[key] = extra[key];
  return out;
}
const legacyMeta = (value, key) => { const extra = parseJson(value, null); return extra && extra[key] ? extra[key] : null; };

const toJson = (value) => (value === undefined || value === null ? null : JSON.stringify(value));
const orNull = (value) => (value === undefined ? null : value);

function getMaxPacket() { return maxPacket; }

async function closeDB() {
  if (pool) { await pool.end(); pool = null; }
}

module.exports = {
  connectDB, getPool, closeDB, createPool, buildConfig, withTransaction,
  toSqlDate, fromSqlDate, parseJson, toJson, orNull, getMaxPacket, legacyFields, legacyMeta,
};

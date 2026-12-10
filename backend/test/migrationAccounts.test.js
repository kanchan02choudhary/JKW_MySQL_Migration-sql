const test = require('node:test');
const assert = require('node:assert/strict');
const { COLLECTIONS, ORDER, transform } = require('../migration/lib/transform');
const Admin = require('../models/Admin');
const User = require('../models/User');
const { login } = require('../controllers/authController');
const { errorHandler } = require('../middleware/errorMiddleware');

const id = '6a802a0d9d61b106fce05a9a';
const storedHash = 'opaque-existing-hash';

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('all seven source collections are configured for migration', () => {
  assert.deepEqual([...ORDER].sort(), Object.keys(COLLECTIONS).sort());
  assert.equal(ORDER.length, 7);
});

test('admin and user passwordHash values map verbatim to password without entering legacy metadata', () => {
  const admin = transform.admins({ _id: id, email: 'admin@example.test', passwordHash: storedHash });
  const user = transform.users({ _id: id, email: 'user@example.test', passwordHash: storedHash });

  assert.equal(admin.row.password, storedHash);
  assert.equal(user.row.password, storedHash);
  assert.equal(admin.row.legacy_extra, null);
  assert.equal(user.row.legacy_extra, null);
});

test('source account fields map while preserving role and additional account metadata', () => {
  const user = transform.users({
    _id: id, email: 'user@example.test', fullName: 'Textile Customer', mobile: '12345',
    role: 'customer', passwordHash: storedHash, isEmailVerified: true,
  });

  assert.equal(user.row.name, 'Textile Customer');
  assert.equal(user.row.phone, '12345');
  assert.equal(JSON.parse(user.row.legacy_extra).role, 'customer');
  assert.equal(JSON.parse(user.row.legacy_extra).isEmailVerified, true);
});

test('accounts genuinely missing both password fields fail explicitly instead of being discarded', () => {
  assert.throws(() => transform.admins({ _id: id, email: 'admin@example.test' }), /no password hash/);
  assert.throws(() => transform.users({ _id: id, email: 'user@example.test' }), /no password hash/);
});

test('short-password validation messages do not echo the submitted password', async () => {
  const password = 's3c!';
  await assert.rejects(Admin.create({ name: 'Admin', email: 'admin@example.test', password }), (err) => {
    assert.match(err.message, /shorter than the minimum allowed length/);
    assert.equal(err.message.includes(password), false);
    return true;
  });
});

test('request error logs include no error message that could contain credentials', () => {
  const originalError = console.error;
  let logged;
  console.error = (...args) => { logged = args; };
  try {
    errorHandler(new Error('password and JWT_SECRET must not be logged'), {}, { statusCode: 200, status() { return this; }, json() {} }, () => {});
  } finally {
    console.error = originalError;
  }
  assert.equal(JSON.stringify(logged).includes('password and JWT_SECRET'), false);
});

test('normal user and admin login still require successful password comparison', async (t) => {
  const originalAdminLookup = Admin.findByEmail;
  const originalUserLookup = User.findByEmail;
  const originalJwtSecret = process.env.JWT_SECRET;
  t.after(() => {
    Admin.findByEmail = originalAdminLookup;
    User.findByEmail = originalUserLookup;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });
  process.env.JWT_SECRET = 'test-secret';

  Admin.findByEmail = async () => ({ _id: id, name: 'Admin', email: 'admin@example.test', role: 'admin', comparePassword: async (candidate) => candidate === 'correct' });
  User.findByEmail = async () => ({ _id: id, name: 'User', email: 'user@example.test', phone: '', comparePassword: async (candidate) => candidate === 'correct' });

  const userResponse = response();
  await login({ body: { email: 'user@example.test', password: 'correct' } }, userResponse, assert.fail);
  assert.equal(userResponse.statusCode, 200);
  assert.equal(userResponse.body.success, true);
  assert.equal(userResponse.body.accountType, 'user');

  const adminResponse = response();
  await login({ body: { email: 'admin@example.test', password: 'correct', accountType: 'admin' } }, adminResponse, assert.fail);
  assert.equal(adminResponse.statusCode, 200);
  assert.equal(adminResponse.body.accountType, 'admin');

  const deniedResponse = response();
  await login({ body: { email: 'user@example.test', password: 'wrong' } }, deniedResponse, assert.fail);
  assert.equal(deniedResponse.statusCode, 401);
});

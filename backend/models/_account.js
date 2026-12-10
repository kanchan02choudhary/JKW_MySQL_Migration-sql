const bcrypt = require('bcryptjs');
const { getPool, toSqlDate, fromSqlDate } = require('../config/db');
const { newId, assertObjectId } = require('../utils/ids');
const { ValidationError } = require('../utils/errors');

// Shared implementation for the `admins` and `users` tables (same shape as the old Mongoose models).
// Passwords are bcrypt hashes. Migrated hashes are copied untouched, and bcrypt.compare() reads them as before.
function makeAccountModel(table, { roles = null, hasPhone = false } = {}) {
  const exec = (conn) => conn || getPool();

  function hydrate(row, withPassword) {
    if (!row) return null;
    const doc = {
      _id: row.id,
      name: row.name,
      email: row.email,
      ...(hasPhone ? { phone: row.phone } : { role: row.role }),
      createdAt: fromSqlDate(row.created_at),
      updatedAt: fromSqlDate(row.updated_at),
    };
    if (withPassword) doc.password = row.password;
    doc.comparePassword = (candidate) => bcrypt.compare(candidate, row.password);
    return doc;
  }

  async function findByEmail(email, { withPassword = false } = {}) {
    const [rows] = await exec().execute(`SELECT * FROM \`${table}\` WHERE email = ? LIMIT 1`, [String(email).toLowerCase().trim()]);
    return hydrate(rows[0], withPassword);
  }

  async function findById(id) {
    const [rows] = await exec().execute(`SELECT * FROM \`${table}\` WHERE id = ? LIMIT 1`, [assertObjectId(id)]);
    return hydrate(rows[0], false);
  }

  async function create(input) {
    const errors = [];
    const name = String(input.name ?? '').trim();
    const email = String(input.email ?? '').toLowerCase().trim();
    const password = input.password;
    if (!name) errors.push('Path `name` is required.');
    if (!email) errors.push('Path `email` is required.');
    if (!password) errors.push('Path `password` is required.');
    else if (String(password).length < 6) errors.push('Path `password` is shorter than the minimum allowed length (6).');
    const role = input.role || 'admin';
    if (roles && !roles.includes(role)) errors.push(`\`${role}\` is not a valid enum value for path \`role\`.`);
    if (errors.length) throw new ValidationError(errors);

    const hash = await bcrypt.hash(String(password), await bcrypt.genSalt(10));
    const id = newId();
    const now = toSqlDate(new Date());
    if (hasPhone) {
      await exec().execute(`INSERT INTO \`${table}\` (id, name, email, password, phone, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
        [id, name, email, hash, String(input.phone ?? '').trim(), now, now]);
    } else {
      await exec().execute(`INSERT INTO \`${table}\` (id, name, email, password, role, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
        [id, name, email, hash, role, now, now]);
    }
    return findById(id);
  }

  return { findByEmail, findById, create };
}

module.exports = { makeAccountModel };

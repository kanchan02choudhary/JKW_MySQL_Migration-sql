// Resets the password of ONE admin (admin@jkwtextiles.com). Touches no other row or table.
require('dotenv').config();
const readline = require('readline');
let bcrypt;
try { bcrypt = require('bcryptjs'); } catch (_) { bcrypt = require('bcrypt'); }
const { connectDB, getPool, closeDB } = require('../config/db');

const EMAIL = 'admin@jkwtextiles.com';

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer); }));
}

(async () => {
  try {
    // 1. Ask first (no database connection is open while you type).
    const pw = await ask('New password (min 10 characters): ');
    const pw2 = await ask('Type it again: ');
    if (pw !== pw2) throw new Error('Passwords do not match');
    if (pw.length < 10) throw new Error('Password too short');

    // 2. Then connect and update in one quick step.
    await connectDB();
    const pool = getPool();
    const [rows] = await pool.query('SELECT id, password FROM admins WHERE email = ?', [EMAIL]);
    if (rows.length !== 1) throw new Error(`Expected exactly 1 admin with ${EMAIL}, found ${rows.length}`);

    const cost = Number((/^\$2[aby]\$(\d{2})\$/.exec(rows[0].password) || [])[1]) || 12;
    const hash = await bcrypt.hash(pw, cost);
    if (!(await bcrypt.compare(pw, hash))) throw new Error('Hash self-check failed');

    const [res] = await pool.query(
      'UPDATE admins SET password = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND email = ?',
      [hash, rows[0].id, EMAIL]
    );
    if (res.affectedRows !== 1) throw new Error(`Unexpected update count: ${res.affectedRows}`);
    console.log(`Password updated for ${EMAIL}.`);
  } catch (e) {
    console.error('Reset failed:', e.message);
    process.exitCode = 1;
  } finally {
    await closeDB();
  }
})();
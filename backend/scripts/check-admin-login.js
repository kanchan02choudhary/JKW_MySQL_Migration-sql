// READ-ONLY: checks admin@jkwtextiles.com exactly the way the login API does. Writes nothing.
require('dotenv').config();
const readline = require('readline');
const { connectDB, closeDB } = require('../config/db');
const Admin = require('../models/Admin');

const EMAIL = 'admin@jkwtextiles.com';

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer); }));
}

(async () => {
  try {
    const pw = await ask('Password to test: ');
    await connectDB();
    const admin = await Admin.findByEmail(EMAIL, { withPassword: true });
    if (!admin) { console.log('RESULT: admin NOT found by Admin.findByEmail'); return; }
    const p = admin.password;
    console.log('Admin found. Password hash loaded:', typeof p === 'string' ? `yes (${p.slice(0, 7)}..., length ${p.length})` : 'NO');
    const ok = await admin.comparePassword(pw);
    console.log('RESULT: comparePassword =', ok);
  } catch (e) {
    console.error('Check failed:', e.message);
    process.exitCode = 1;
  } finally {
    await closeDB();
  }
})();
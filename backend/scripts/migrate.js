// Applies database/migrations/*.sql in name order. Every file is written to be re-runnable.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { connectDB, closeDB } = require('../config/db');

(async () => {
  const pool = await connectDB();
  const dir = path.join(__dirname, '..', 'database', 'migrations');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const statements = fs.readFileSync(path.join(dir, file), 'utf8')
      .replace(/^\s*--.*$/gm, '').split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);
    for (const statement of statements) await pool.query(statement);
    console.log(`Applied ${file}`);
  }
  await closeDB();
})().catch((err) => { console.error('Migration failed:', err.message); process.exit(1); });

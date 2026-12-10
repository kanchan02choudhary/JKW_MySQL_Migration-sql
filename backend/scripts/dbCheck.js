// Connectivity + sanity check. Run: npm run db:check
// Prints the server version, max_allowed_packet, table row counts and whether image data is present.
require('dotenv').config();
const { connectDB, closeDB, getPool } = require('../config/db');

(async () => {
  await connectDB();
  const pool = getPool();
  const tables = ['admins', 'users', 'products', 'product_images', 'site_media', 'site_settings', 'leads'];
  for (const t of tables) {
    const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${t}\``);
    console.log(`${t.padEnd(16)} ${n}`);
  }
  const [[img]] = await pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(OCTET_LENGTH(data)),0) AS bytes FROM product_images');
  console.log(`image bytes stored: ${(Number(img.bytes) / 1048576).toFixed(1)} MB across ${img.n} images`);
  const [[mode]] = await pool.query('SELECT @@SESSION.sql_mode AS m');
  console.log(`session sql_mode: ${mode.m}`);
  await closeDB();
})().catch((e) => { console.error('DB check failed:', e.message); process.exit(1); });

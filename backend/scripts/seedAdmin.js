// Creates the first admin account from environment variables.
// Run with: npm run seed:admin
// NOT needed after a MongoDB migration (existing admins and their password hashes are migrated as-is).
// After running once, remove ADMIN_SEED_PASSWORD from your environment.

require('dotenv').config();
const { connectDB, closeDB } = require('../config/db');
const Admin = require('../models/Admin');

async function seed() {
  const { ADMIN_SEED_NAME, ADMIN_SEED_EMAIL, ADMIN_SEED_PASSWORD } = process.env;

  if (!ADMIN_SEED_EMAIL || !ADMIN_SEED_PASSWORD) {
    console.error('ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD must be set before seeding.');
    process.exit(1);
  }

  await connectDB();

  const existing = await Admin.findByEmail(ADMIN_SEED_EMAIL);
  if (existing) {
    console.log(`Admin already exists for ${ADMIN_SEED_EMAIL}. Nothing to do.`);
    await closeDB();
    return;
  }

  const admin = await Admin.create({
    name: ADMIN_SEED_NAME || 'Admin',
    email: ADMIN_SEED_EMAIL.toLowerCase(),
    password: ADMIN_SEED_PASSWORD, // hashed with bcrypt inside the model
    role: 'superadmin',
  });

  console.log(`Admin account created: ${admin.email}`);
  console.log('Please remove ADMIN_SEED_PASSWORD from your environment now that the account exists.');
  await closeDB();
}

seed().catch((err) => {
  console.error('Seeding failed:', err.message);
  process.exit(1);
});

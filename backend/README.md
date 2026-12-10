# JKW Textiles – Backend (Node.js / Express / MySQL)

REST API for the JKW Textiles website and admin panel. Data lives in **MySQL / MariaDB** (migrated from MongoDB Atlas).

**Start here:** `docs/DEPLOYMENT.md` (hosting + deploy) → `docs/MIGRATION.md` (data) → `docs/VERIFICATION_CHECKLIST.md`.
Security: `docs/SECURITY_ROTATE_CREDENTIALS.md`. Changed files: `docs/MODIFIED_FILES.md`.

## Run locally
```bash
npm install
cp .env.example .env      # fill DB_HOST, DB_USER, DB_PASSWORD, JWT_SECRET, ...
# import database/schema.sql into your MySQL database (phpMyAdmin → Import)
npm run db:check          # connectivity + table counts
npm start                 # http://localhost:5000/api/health
npm test
```

## API (unchanged from the MongoDB version)
`/api/auth` (login, register, logout, me) · `/api/products` (+ `/admin/all`) · `/api/leads` · `/api/media` ·
`/api/settings` · `/api/dashboard/stats` · `/api/images/:id[?variant=card|section|hero]` · `/api/health` ·
static `/catalog-images/*`, `/catalog-thumbnails/*`, `/uploads/*`.

## Layout
```
config/db.js        MySQL pool, transactions, helpers
models/             data access (one file per former Mongoose model)
controllers/ routes/ middleware/ services/ constants/
database/schema.sql tables (import via phpMyAdmin)
migration/          MongoDB → MySQL migrator, independent verifier, transform library
scripts/            seedAdmin, seedCatalog, dbCheck
docs/               deployment, migration, verification, security
```

## Notes
* IDs are the old 24-hex ObjectId strings, so existing `/api/images/<id>` URLs and login tokens keep working.
* Images are stored in the database (`product_images`; very large ones overflow into `product_image_chunks` automatically).
* Startup seeding is **off** unless `AUTO_SEED=true` (only for a brand-new empty install).

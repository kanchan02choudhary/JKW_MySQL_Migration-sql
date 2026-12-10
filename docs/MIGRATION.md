# MongoDB → MySQL migration – step by step

**Golden rules:** MongoDB is only ever *read*. MySQL rows are only ever *added* (never overwritten or deleted by the script).
You can stop and re-run at any point. The migration is **not finished until `npm run migrate:verify` says PASSED.**

Collections migrated (the 7 this project uses; verified with Mongoose's own naming rules): `admins`, `users`, `products`,
`productimages`, `sitemedias`, `sitesettings`, `leads`. Anything else in the Atlas `test` database is listed and **ignored**.

## 1. Before you start
* Run everything on **your own computer** (Windows/Mac/Linux) with Node 18+ – not on the server.
* **Atlas:** create a *read-only* database user for this job and add your computer's IP under Network Access.
  (Also make an Atlas snapshot/`mongodump` if you can; the script writes its own backup too.)
* **MySQL:** in cPanel → Remote MySQL add *your computer's* public IP (see `DEPLOYMENT.md`). If that is impossible, use §6.
* In the `backend` folder: `npm install`, then copy `.env.example` to `.env` and fill `MONGODB_URI`, `DB_HOST`, `DB_PORT`,
  `DB_NAME`, `DB_USER`, `DB_PASSWORD` (and `DB_SSL=true` if the server uses TLS / MySQL 8).
* Test the connection: `npm run db:check` (prints version, `max_allowed_packet`, table counts).

## 2. Create the tables with phpMyAdmin
1. cPanel → **phpMyAdmin**. In the left panel click the database **`jkwdatabase`** (important – the file has no `USE`).
2. **Import** tab → *Choose file* → `database/schema.sql` → **Go**. (Small file; no size problem.)
3. You should now see 8 empty tables: `admins`, `leads`, `product_image_chunks`, `product_images`, `products`, `site_media`,
   `site_settings`, `users`. Importing twice is harmless (`CREATE TABLE IF NOT EXISTS`).

## 3. Dry run (reads MongoDB only – writes nothing anywhere)
```
node migration/migrate-mongodb-to-mysql.js --dry-run
```
Check: 255 products, 424 images (the counts you gave me), the other counts, the image size in MB, and any **warnings or
failed records**. Anything unexpected → stop and send me the report in `migration-reports/`.

## 4. Real migration
```
node migration/migrate-mongodb-to-mysql.js
```
What it does, in order: lists collections → writes a **full local backup** to `migration-backup/<time>/` (EJSON, binary-safe;
keep it!) → copies images first, then products, site media, settings, admins, users, leads (foreign-key order) → prints, per
collection: *source / inserted / already present / failed / MySQL now holds*. Each image is **SHA-256-checked right after it is
written**; a mismatch removes that row and reports it. Failed records are listed in `migration-reports/migration-*.json`.
Exit code 0 only if nothing failed. Re-running is safe: existing IDs are skipped.

Options: `--only=products,leads` · `--batch-size=100` · `--skip-backup` · `--backup-dir=DIR`.

## 5. Verify (independent proof – do not skip)
```
npm run migrate:verify
```
Re-reads every MongoDB document, recomputes what the MySQL row must be, and compares **every column**; compares every image
(original + all stored variants) by length and **SHA-256**; checks that every `/api/images/<id>` URL inside products resolves;
checks foreign keys. Prints `VERIFICATION PASSED` (exit 0) or lists each difference (exit 1). `--sample=N` checks only the
first N documents per collection (quick check; the full run is the real proof).

## 6. Fallback when your computer cannot reach MySQL: SQL files
```
node migration/migrate-mongodb-to-mysql.js --mode=sql --out=./sql-dump --max-file-mb=8
```
Writes numbered `.sql` files (no MySQL connection needed). Import them **in file-name order** into the *empty* tables
(phpMyAdmin → Import, or the SQL editor of GoDaddy's platform database). Honest limits: SQL text roughly **doubles** the image
size (my 170 MB test set became 416 MB in 59 files), and phpMyAdmin upload limits apply (each file is ≤ ~9 MB by default).
So this is a last resort for large image sets; if you are on GoDaddy's cPanel, SSH (if your plan has it) + `mysql < file.sql`
is far faster. After importing, run `npm run migrate:verify` from any computer that can reach both databases (or ask me for a
SQL-only checklist).

## 7. Final sync at cut-over
New leads/products created on the old site after your first run are picked up by running the migrator again (insert-only).
Edits to *existing* records are not copied – so ask admins not to edit during the final window.

## 8. What the migration does to special data
* **IDs** are kept exactly (24-char hex) → image URLs and login tokens keep working.
* **Passwords:** bcrypt hashes copied untouched → nobody has to reset anything (tested: migrated admin/user hashes log in).
* **Nested data:** `images`, `colors` (each colour keeps its own `_id`), `tags`, settings sections → JSON columns.
* **Dates** keep millisecond precision (UTC). Missing `createdAt` falls back to the ID's embedded time (and is reported).
* **Unknown extra fields** on a document are not dropped: they go to a `legacy_extra` JSON column and are returned by the API as before.
* **References to documents that no longer exist** (e.g. a lead whose product was deleted years ago) are kept as "no link", the
  original ID is stored in `legacy_extra`, and each case is listed as a warning.
* `__v` (Mongoose's internal version counter) is the only thing not migrated – it is not data.

## 9. Troubleshooting (the first four rows are errors I hit while testing; the redo-log row is a possible risk on old servers that I could not test)
| Message | Meaning / fix |
|---|---|
| `Server requested authentication using caching_sha2_password…` | MySQL 8 without TLS. Set `DB_SSL=true`. |
| `ER_ACCESS_DENIED_ERROR` / `ECONNREFUSED` / timeout | Wrong host/user/password, or your IP is not in cPanel → Remote MySQL, or port 3306 blocked. |
| `ER_DUP_ENTRY … uq_users_email` | Two source accounts share an email (MongoDB would normally prevent this). Listed per record; decide which to keep, fix at the source, re-run. |
| `Result of concat() was larger than max_allowed_packet` | (Old design, now avoided.) Large images use `product_image_chunks`. |
| `ER_TOO_BIG_ROWSIZE` / `BLOB data … greater than 10% of the redo log` | Very old MySQL with tiny redo logs: ask GoDaddy to raise `innodb_log_file_size`, or tell me. |
| `INCOMPLETE` verdict | At least one record failed; see the report; re-run after fixing. |

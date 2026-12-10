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
* In the `backend` folder: `npm install`, then copy `.env.example` to `.env` and fill `MONGODB_URI`, `MONGODB_DB=test`,
  `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (and `DB_SSL=true` if the server uses TLS / MySQL 8).
  The migration and verification scripts load this backend `.env` by absolute path from any working directory.
  An explicitly supplied process environment value takes precedence; the scripts require the effective `MONGODB_DB`
  value to be exactly `test` and abort otherwise.
* Before a real run, configure `MIGRATION_BACKUP_KEY` as 64 hex characters (32 random bytes), store it separately and securely,
  and do not put it in source control or share it. The key is required to encrypt local backups and SQL exports.
* Test the connection: `npm run db:check` (prints version, `max_allowed_packet`, table counts).

## 2. Create the tables with phpMyAdmin
1. cPanel → **phpMyAdmin**. In the left panel click the database **`jkwdatabase`** (important – the file has no `USE`).
2. **Import** tab → *Choose file* → `database/schema.sql` → **Go**. (Small file; no size problem.)
3. You should now see 8 empty tables: `admins`, `leads`, `product_image_chunks`, `product_images`, `products`, `site_media`,
   `site_settings`, `users`. Importing twice is harmless (`CREATE TABLE IF NOT EXISTS`).

## 3. Dry run (reads MongoDB only; writes no database data)
```
node migration/migrate-mongodb-to-mysql.js --dry-run
```
Check: all seven required collections, products/images and the other counts, plus any **warnings or failed records**.
The report includes byte totals for every image binary column and optional variant, maximum individual image size, estimated
chunk rows, encrypted backup disk requirement, available disk, and MySQL `max_allowed_packet` when reachable. A failed or
unavailable resource/key check is not a readiness pass. Dry-run reports counts for the five explicitly reviewed ignored
collections, but does not create an encrypted backup. Reports redact field values and never contain password hashes.
The dry run writes its JSON report locally under `migration-reports/`.

## 3a. Encrypted backup only (no MySQL connection)
From the `backend` folder, run:
```
npm run migrate:backup-only
```
This command requires `MONGODB_DB=test` and `MIGRATION_BACKUP_KEY`. It writes a new encrypted backup directory under
`migration-backup/`, with the seven migration collections in `migration/` and the separately retained
`contacts`, `galleryimages`, `testimonials`, `appointments`, and `partnerapplications` collections in
`ignored-archive/`. It checks all required collections before scanning, compares source counts and EJSON SHA-256 values
against the encrypted read-back, and verifies the four product-image binary columns by byte length and SHA-256.
Each completed archive directory receives a `VERIFIED.json` marker only after every collection passes read-back; the root
receives `BACKUP_VERIFIED.json` only after both groups pass. The command never initializes or connects a MySQL client. It
refuses to reuse an existing backup directory.

## 4. Real migration
Before starting, stop the application server and keep `AUTO_SEED` unset or false. The migrator also refuses a real run when
`AUTO_SEED=true`.

```
node migration/migrate-mongodb-to-mysql.js
```
What it does, in order: confirms every selected collection exists → reads MySQL packet limits and checks local disk → scans and
validates source documents → writes a **full encrypted EJSON backup** to `migration-backup/<time>/` → copies images first, then
products, site media, settings, admins, users, leads (foreign-key order) → prints, per collection: *source / inserted / already
present / failed / MySQL now holds*. The backup uses AES-256-GCM and files end in `.jsonl.enc`; a failed preflight stops before
the backup and all MySQL inserts. After each file is closed, the migrator decrypts it as a bounded in-memory stream and compares
EJSON document count, byte length, and SHA-256 against preflight. It also compares SHA-256 and byte lengths for the original
image and every binary variant. No plaintext backup file is created; a failed check aborts before the first MySQL insert.
Each image is also SHA-256-checked inside the same transaction as its insert, so a mismatch rolls back the image row and chunks.
Existing MySQL IDs are skipped, never updated or replaced.

The script refuses to overwrite an existing backup destination, refuses `--skip-backup`, and stops if disk capacity cannot be
confirmed or is insufficient. Product image source cursors use a batch size of one for preflight/backup; overflow chunks are
read in bounded pages for fingerprinting. A collection that disappears or changes count during preflight/backup also stops the
run. MongoDB read cursors resume after the last observed `_id` for up to three transient network retries with bounded backoff.
Encrypted output is staged as `.partial`, promoted only after authenticated read-back succeeds, and the archive directory receives
`VERIFIED.json` only after all selected collection files pass. An interrupted or failed attempt cannot produce this marker.
Re-run only after resolving all failures and reviewing the report; existing backup destinations are never overwritten.

Options: `--only=products,leads` · `--batch-size=100` · `--backup-dir=DIR`.

Backups and SQL exports are encrypted and cannot be imported directly. To decrypt one file, set the same key and choose a new,
protected destination (the destination must not already exist):
```
node migration/decrypt-file.js migration-backup/<time>/products.jsonl.enc .\private\products.jsonl
```
Manual decryption streams to disk and removes a partial plaintext destination if authentication fails. Protect and securely
delete manually decrypted files when they are no longer needed. The pre-insert backup verification does not write plaintext
to disk and clears its temporary buffers after processing.

## 5. Verify (independent proof – do not skip)
```
npm run migrate:verify
```
Re-reads every MongoDB document, recomputes what the MySQL row must be, compares source/target counts and complete ID sets, and
compares **every column**; compares every image (original + all stored variants) by byte length and **SHA-256**; checks product
image URLs and foreign-key relationships. Missing required source collections, every missing source ID, every unexpected target
ID, and every count/image mismatch are reported without printing field values or hashes. Prints `VERIFICATION PASSED` (exit 0)
or lists differences (exit 1). `--sample=N` limits document-column comparisons only; counts and complete ID sets are still
checked. The full run is the real proof.

## 6. Fallback when your computer cannot reach MySQL: SQL files
```
node migration/migrate-mongodb-to-mysql.js --mode=sql --out=./sql-dump --max-file-mb=8
```
Writes numbered encrypted `.sql.enc` files without a MySQL connection. Decrypt the files in order to a protected location and
import the resulting `.sql` files **in file-name order** into the empty tables (phpMyAdmin → Import, or the SQL editor of
GoDaddy's platform database). SQL mode cannot inspect the target's `max_allowed_packet`; before import, confirm the packet
limit supports the generated chunk statements. SQL text roughly doubles image bytes, and phpMyAdmin upload limits apply, so
this is a last resort for large image sets. After importing, run `npm run migrate:verify` from a computer that can reach both
databases.

## 7. Final sync at cut-over
New leads/products created on the old site after your first run are picked up by running the migrator again (insert-only).
Edits to *existing* records are not copied – so ask admins not to edit during the final window.

## 8. What the migration does to special data
* **IDs** are kept exactly (24-char hex) → image URLs and login tokens keep working.
* **Passwords:** bcrypt hashes are copied untouched from either the legacy `password` or `passwordHash` field. No hash is generated or rewritten; a record with neither field fails explicitly and is not silently discarded.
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

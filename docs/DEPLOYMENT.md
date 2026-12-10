# JKW Textiles – Deployment guide (MySQL version)

## 1. What you have today (found by inspecting your ZIPs)

| Part | Today | Evidence |
|---|---|---|
| Frontend | React (Vite) static site | `frontend/` build output is plain files; `vercel.json` rewrite rule present |
| Backend | Node/Express on **Render** | `frontend/.env` → `VITE_API_BASE_URL=https://jkw-textiles-portfolio.onrender.com/api` |
| Database | MongoDB Atlas, database `test` | backend `.env` / `config/db.js` |

So the backend is **not** on GoDaddy today. Your live site keeps running untouched while you migrate; nothing below
changes Render or Atlas until you decide to switch (that is also your rollback path).

## 2. Can GoDaddy run the Node.js backend? (researched – please re-check for your plan)

What I could verify from GoDaddy's own published material (December 2026):

* **cPanel Web Hosting (LAMP)** – GoDaddy's help center documents a **Remote MySQL** feature (cPanel → Databases → Remote
  MySQL, add the IP that will connect, MySQL port 3306). That is how a backend *outside* GoDaddy can reach `jkwdatabase`.
  I found no GoDaddy documentation that offers the cPanel "Setup Node.js App" feature on these plans, so **do not assume
  cPanel can run this backend**. Check your cPanel for a *Setup Node.js App* icon; if it is absent, it cannot.
* **GoDaddy "Node.js Hosting"** – a separate, newer product (launched 2026; GoDaddy's FAQ still calls it beta). Per
  GoDaddy's published rules, an app there can only make outbound connections on ports 80/443 **and to its own platform MySQL**,
  which is injected as `DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD`. External database ports such as 3306 are not
  reachable. Consequence: an app on GoDaddy Node.js Hosting would use **that platform database, not necessarily your
  cPanel `jkwdatabase`**. Whether the two can be the same database is something only GoDaddy support can confirm.
  Email via Resend is fine (HTTPS). The backend upload is ~85 MB (catalog photos); GoDaddy's published upload limit is
  around 100 MB – verify, and see §6 if you are close.

What I could **not** verify (you must check; I had no access to your accounts):

1. Whether *your* GoDaddy plan includes Node.js Hosting.
2. Your MySQL server type/version (MySQL 5.7/8 or MariaDB), `max_allowed_packet`, and whether it offers TLS.
3. Whether Remote MySQL accepts a range/wildcard (needed if your backend host has no single fixed IP).

## 3. Choose one architecture

The backend reads only `DB_*` environment variables, so it runs unchanged in any of these.

### Option A – keep the backend on an external Node host (e.g. Render, as today) + cPanel MySQL
* Frontend: static files on GoDaddy cPanel. Database: `jkwdatabase` on cPanel. Backend: Render (or any Node host).
* In cPanel → **Remote MySQL** add the backend host's outbound IP. **Render's standard outbound addresses are shared ranges
  per region and can change; fixed dedicated IPs are a paid feature** – check Render's "Outbound IP addresses" page and
  decide whether whitelisting that range is acceptable. Never whitelist `%` (everyone).
* `DB_HOST` = the MySQL host name shown in cPanel (**not** `localhost`), `DB_PORT=3306`, **`DB_SSL=true`** (see §5).
* Latency: every API call crosses the internet to GoDaddy's database; fine for this site's size, but slower than same-host.

### Option B – GoDaddy Node.js Hosting with its platform MySQL
* Everything at GoDaddy. Import `database/schema.sql` into the **platform** database (its SQL editor / table browser) and load
  the data with the SQL-file route in `MIGRATION.md` §6 (or the direct route if GoDaddy lets your computer connect).
* `jkwdatabase` on cPanel would then be unused. Ask GoDaddy support whether the platform database can be that database.

### Option C – any other Node host + any MySQL that host allows
Same code; set `DB_*`. Use this if A is not acceptable on security grounds and B is not available for your plan.

> Whatever you choose: **do not expose MySQL to the whole internet**. Whitelist specific IPs, use a strong password,
> and use TLS (`DB_SSL=true`).

## 4. Deploy the frontend (GoDaddy cPanel, static)

1. In the frontend folder keep both variables in `.env` (the build needs **both**):
   ```
   VITE_API_BASE_URL=https://<your-backend-domain>/api
   VITE_SITE_URL=https://www.jkwtextiles.com
   ```
   (`VITE_SITE_URL` is injected into `index.html`; if it is missing the build fails with "URI malformed".)
2. `npm install && npm run build`
3. Upload the **contents** of `dist/` into `public_html/` (enable "show hidden files" – the build contains `.htaccess`).
   `.htaccess` is the only addition to the frontend: it makes `/fabrics/<slug>` and `/admin/login` work when opened
   directly, replacing what `vercel.json` did on Vercel. No design or code was changed.

## 5. Deploy the backend

1. `npm install --omit=dev` (the host usually does this) and set the environment variables from `.env.example`
   in the hosting panel. Never upload a real `.env` file inside a ZIP.
2. Import the schema: `MIGRATION.md` §2. Migrate the data: §3–5. Run the verification: §5.
3. Start command: `npm start` (`node server.js`). Check `https://<backend>/api/health`.
4. On start the server refuses to run if the 7 tables are missing, and prints the product count. A WARNING that the
   products table is empty means the migration has not been run.
5. **TLS:** MySQL 8's default login (`caching_sha2_password`) refuses to work without TLS ("needs the server's RSA public key").
   Fix = `DB_SSL=true` (that is the secure answer anyway). Self-signed server certificate → `DB_SSL_REJECT_UNAUTHORIZED=false`
   (or provide `DB_SSL_CA`).
6. **Connections:** shared MySQL limits simultaneous connections per user; keep `DB_POOL_SIZE` small (default 5).

## 6. Things that behave differently from the MongoDB version (deliberate)

* **Startup seeding is off** (`AUTO_SEED` unset). The old server re-ran seed routines on every start, and one of them
  *deleted* products/images. Against a migrated database that is dangerous, and on an empty/half-migrated one it would hide
  the problem behind a fake demo catalogue. `npm run seed:catalog` is now insert-only.
* **Product create/update/delete are all-or-nothing** (database transactions). Previously an edit that failed validation
  could already have deleted the product's old photos.
* **Images larger than the server's `max_allowed_packet`** (or > 4 MiB) are stored in `product_image_chunks`
  automatically and reassembled on read. A MySQL server physically cannot store one value bigger than its packet limit, so
  without this a 4–5 MB phone photo would fail on small-limit servers.
* `/catalog-images/*` and `/catalog-thumbnails/*` are **files in the backend folder** (≈80 MB), not database rows. The
  ~100 original catalogue products point at them, so they must be deployed with the backend. If the upload size is a problem,
  host those two folders elsewhere and tell me – the URLs would need changing.
* Products with an identical creation timestamp (the bulk-imported catalogue) now list in a stable order; MongoDB's order
  for exact ties was unspecified.
* `CLIENT_URL` now works for CORS (it was documented before but not implemented): extra allowed origins, comma separated.

## 7. Cut-over and rollback

1. Backend (new) running, verified, tested with a *copy* of the frontend (or `CLIENT_URL` + a preview domain).
2. Announce a short "no admin edits" window; re-run the migrator once (it only adds what is new) and the verifier.
3. Build the frontend with the new `VITE_API_BASE_URL`, upload.
4. **Rollback** = rebuild/upload the frontend with the old `VITE_API_BASE_URL` (Render). Atlas is never modified, so the old
   system is intact until you retire it. Keep Atlas + Render for at least a few weeks, and keep the backup folder.

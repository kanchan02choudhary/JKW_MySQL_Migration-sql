# Verification checklist

Legend: ✅ proven in my tests (evidence given) · 🔲 **you must confirm on your real systems** · ⚠️ known limitation

## A. How I tested – and what I could NOT test
I had no access to your Atlas cluster, GoDaddy account or live site, so **the real migration has not been run**. Instead I built a
stand-in with the same shape as your production data and ran everything against it:

* **Source:** a MongoDB-protocol server (FerretDB 1.24) filled by driving your **original Mongoose backend** (so documents are
  created exactly as your app creates them) plus deliberately dirty legacy documents: **255 products, 424 product images
  (169.6 MB, six larger than 4 MB, GIF/PNG/WebP/JPEG)**, 2 admins, 3 users, 41 leads, 24 site-media slots, settings;
  Unicode names (Hindi, emoji, «», ’), quotes/backslashes/`%`/`_`, a 108 KB description, out-of-enum category, case-different SKUs,
  an unknown extra field, a lead and a site-media slot pointing at deleted documents.
* **Targets:** **MariaDB 10.11** (strict mode, deliberately small 4 MB `max_allowed_packet`) and **MySQL 8.0.46** (TLS, 64 MB packet).
* **Not tested:** real Atlas; real GoDaddy MySQL/Node hosting (version, limits, Remote MySQL, TLS); MySQL 5.7 / MariaDB < 10.3
  (schema avoids newer syntax but I did not run it there); the phpMyAdmin screen itself (I imported the same SQL with the
  command-line client); live Resend email (HTTPS call stubbed); your real photos (mine are derived from your catalogue images);
  Windows; browsers other than Chromium.

## B. Your required checks
| # | Check | Status | Evidence / what to do |
|---|---|---|---|
| 1 | All required MongoDB collections identified | ✅ | 7 models → `admins users products productimages sitemedias sitesettings leads` (names confirmed with Mongoose's own pluralizer). Decoy collections are listed and ignored (tested). 🔲 run `--dry-run` on Atlas: it prints what it finds. |
| 2 | SQL schema created | ✅ | `database/schema.sql` imports cleanly, twice, on MariaDB 10.11 and MySQL 8.0.46. |
| 3 | All 255 products accounted for | ✅ test / 🔲 real | Verifier: MongoDB 255 = MySQL 255, every column compared. 🔲 repeat on real data. |
| 4 | All 424 product images accounted for | ✅ test / 🔲 real | Verifier: 424 = 424. |
| 5 | Binary image data preserved | ✅ test / 🔲 real | 821 blobs (original + variants, 207 MB) SHA-256-identical in MongoDB vs MySQL; also after the SQL-file route. Verifier **fails** when I flip one byte (inline and chunked images both tested). |
| 6 | Admin login works | ✅ | API test + real browser: log in to `/admin/login` with a **migrated** password hash → dashboard shows 255 products. |
| 7 | Existing passwords remain compatible | ✅ | bcrypt hashes copied unchanged; 5 admin and customer accounts (2 admins, 3 customers) log in with their old passwords; wrong password rejected. Tokens issued by the OLD server are accepted by the NEW one when `JWT_SECRET` is the same. |
| 8 | Product listing works | ✅ | 535 old-vs-new API comparisons identical (see §C). |
| 9 | Product details work | ✅ | All 255 products compared by ID (+60 by slug) old vs new; browser detail page shows title and images. |
| 10 | Product search works | ✅ | Compared: plain, `%`, `_`, Unicode, apostrophe, backslash, quotes; browser search box → `?search=`. |
| 11 | Category filtering works | ✅ | Compared for every category incl. "Yarn Dyed" special rule, both Dobby spellings, tag matching; browser tabs. |
| 12 | Image upload works | ✅ | Product create/update (multi-image + colours), site-media upload, 4.3 MB images; old vs new responses identical after masking IDs. |
| 13 | Image retrieval works | ✅ | 68 image requests over 17 images (original, card, section, hero variants; all 6 chunked images and 3 GIFs included) byte-identical old vs new, same content-type and cache headers. |
| 14 | All existing APIs work | ✅ | Every route in `routes/*.js` exercised (auth, products, admin products, leads, media, settings, dashboard, images). |
| 15 | Frontend connects to the new backend | ✅ | Unmodified frontend build in Chromium against the new API: 17/17 checks (images decode, filters, deep links, admin, contact form 201). 🔲 repeat with your real domain/CORS. |
| 16 | No Mongoose queries remain | ✅ | `mongoose` is not in `package.json` or the lockfile; no `require('mongoose')`/`.lean()`/`.populate()`/`$set` in app code. (`mongodb` driver exists only for the migration scripts, as a dev dependency.) |
| 17 | No hard-coded secrets | ✅ | Pattern scan of source: none. Real `.env` files from your ZIPs were **not** copied. 🔲 rotate the exposed credentials (`SECURITY_ROTATE_CREDENTIALS.md`). |
| 18 | No unrelated collections migrated | ✅ | Tested with decoy collections. |
| 19 | No existing design changes | ✅ | No frontend source file changed; only `public/.htaccess` and `.env.example` were added. |
| 20 | Deployment instructions complete | ✅ / 🔲 | `DEPLOYMENT.md`. The hosting questions in its §2 need your answers. |

## C. Old-vs-new API comparison – result and the differences that remain
535 comparisons identical on MariaDB **and** on MySQL 8.0 (including over TLS). Differences, all understood:
1. **Order of products with exactly the same `createdAt` millisecond** (the bulk-imported catalogue): MongoDB's order for ties is unspecified; MySQL's is now deterministic (`created_at DESC, id DESC`). I confirmed every differing pair has identical timestamps.
2. `__v` (Mongoose internal counter) is not returned. The frontend does not read it.
3. A lead for a product ID that no longer exists is saved with no product link (MongoDB stored the dangling ID); the customer's message is never rejected.
4. Duplicate-SKU rejection could not be compared live (my Mongo stand-in cannot build unique indexes); the new backend returns the same `400 "sku already exists"` your Atlas indexes produce.

## D. Bugs the testing found (and that are fixed) – for your confidence
* A blob larger than `max_allowed_packet` cannot be stored in one value; my first design truncated/failed on 6 images **and left damaged partial rows that a re-run would have kept**. Now: chunk table + all-or-nothing writes + SHA-256 check after each image.
* The old API returned unknown extra document fields and dangling references; the first MySQL version dropped them. Fixed.
* A lead pointing at a deleted product would have been rejected by the foreign key. Fixed.
* (Your current code) The startup image optimiser silently never worked because `.lean()` yields BSON `Binary`, not a Buffer. In the MySQL version it works (it only fills missing variants).

## E. Run these yourself after the real migration
1. `npm run migrate:verify` → `VERIFICATION PASSED` (exit 0).
2. `npm run db:check` → 255 products, 424 images, counts equal to Atlas.
3. In the browser: log in with a real admin account, open Products (255), Leads, Website Images; open 5 random products; upload a test image to a draft product and delete it.
4. Submit the contact form once; confirm the lead appears in Admin → Leads and the email arrives.
5. Compare Atlas and MySQL counts again right before DNS/frontend switch.

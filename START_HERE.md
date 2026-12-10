# START HERE – JKW Textiles MongoDB → MySQL (Hinglish guide)

## Folder me kya hai
- `backend/`   – naya backend (MySQL wala). Migration script bhi isi ke andar `backend/migration/` me hai.
- `frontend/`  – aapka same frontend (sirf `.htaccess` aur `.env.example` add hua hai).
- `schema.sql` – MySQL tables (phpMyAdmin me import karni hai). Wahi file `backend/database/schema.sql` me bhi hai.
- `docs/`      – detail docs (DEPLOYMENT, MIGRATION, VERIFICATION_CHECKLIST, SECURITY, MODIFIED_FILES).

## SABSE PEHLE (security)
Purane ZIP me real passwords the. Rotate karo: Atlas DB user ka password, Resend API key, JWT_SECRET, admin password.
Detail: `docs/SECURITY_ROTATE_CREDENTIALS.md`

## Steps (apne computer par, Node.js 18+ chahiye)
1. **Tables banao:** cPanel → phpMyAdmin → left me `jkwdatabase` select → Import → `schema.sql` → Go.
2. **Remote access:** cPanel → Remote MySQL → apne computer ka public IP add karo.
   Atlas → Network Access me bhi apna IP add karo (aur migration ke liye read-only user banao).
3. **Backend folder me:**
   ```
   cd backend
   npm install
   ```
   `.env.example` ko copy karke `.env` banao aur bharo: MONGODB_URI, DB_HOST (cPanel wala host, localhost nahi),
   DB_PORT=3306, DB_NAME, DB_USER, DB_PASSWORD (MySQL 8 ho to DB_SSL=true).
4. **Connection check:** `npm run db:check`
5. **Dry run (kuch likhta nahi):** `node migration/migrate-mongodb-to-mysql.js --dry-run`
   → 255 products aur 424 images dikhne chahiye.
6. **Asli migration:** `node migration/migrate-mongodb-to-mysql.js`
   (pehle automatic backup banta hai `migration-backup/` me – use sambhal ke rakho.)
7. **Verify (zaroori):** `npm run migrate:verify` → `VERIFICATION PASSED` aana chahiye.
8. **Backend chalao:** hosting par env variables set karo, `npm start`, phir `/api/health` kholo.
9. **Frontend:** `frontend/.env` me `VITE_API_BASE_URL=https://<naya-backend>/api` (VITE_SITE_URL mat hatana),
   `npm install && npm run build`, phir `dist/` ke andar ki files `public_html/` me upload (hidden `.htaccess` ke saath).
10. Purana Render + Atlas kuch hafte chalu rakho – wahi rollback hai.

## Dhyan do
- Backend kahan chalega (Render / GoDaddy Node.js Hosting) ye decide karna baaki hai: `docs/DEPLOYMENT.md` padho.
  GoDaddy cPanel par Node chalne ka koi proof mujhe nahi mila.
- Maine asli Atlas/GoDaddy par test nahi kiya; test-data par kiya hai (`docs/VERIFICATION_CHECKLIST.md`).
- Kuch error aaye to error message + `migration-reports/` wali file bhej do.

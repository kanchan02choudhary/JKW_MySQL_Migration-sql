# Credentials that were exposed – rotate them

Both ZIPs you sent contain a real `.env` file. Anyone who has had those ZIPs (or this chat) has had these secrets.
I did not copy any value into the new packages and did not print any value; I only inspected their nature.

| Secret (backend `.env`) | What I found | Why it matters | What to do |
|---|---|---|---|
| `MONGO_URI` | Atlas connection string with an **embedded database username and password**; the cluster name suggests it is **shared with another project** | Full read/write on the whole `test` database, including the other project's collections | In Atlas → Database Access: **change this user's password** (or delete the user and make new ones: a read-only one for the migration, later none). Update Render and anything else using it. |
| `JWT_SECRET` | 66 characters (length is fine) | Anyone holding it can **forge admin login tokens** for the website | Generate a new one (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`), set it on the new backend. All users/admins must log in again – that is the point. |
| `RESEND_API_KEY` | Live-format key (`re_…`) | Anyone can send email as your domain / read send logs | Resend dashboard → create a new key, delete the old one. |
| `ADMIN_SEED_PASSWORD` | Matches common weak-password patterns | If your real admin password is the same or similar, it is guessable | Change the admin password (and make sure it is not reused anywhere). Remove `ADMIN_SEED_PASSWORD` from the environment once the admin exists. |

Frontend `.env` holds only `VITE_API_BASE_URL` and `VITE_SITE_URL` – public values, no secret.

I also scanned all source files for hard-coded keys, connection strings and private keys: **none found** (the secrets exist only in the two `.env` files).

## Going forward
* Never ZIP a folder containing `.env`. `.gitignore` already excludes it – make sure no copy is in a Git repository (check history if the project is on GitHub; if a `.env` was ever committed, treat the values as public).
* GoDaddy database: use a long random password; whitelist only the backend's IP(s) in cPanel → Remote MySQL; use `DB_SSL=true`.
* After the migration is accepted, remove the Atlas migration user, and after the retention period delete `migration-backup/` (it contains all customer data and password hashes) or store it encrypted.

# Buy Now control and compulsory email

## Root cause
1. A blank price made the backend delete the product's pricing row, which also held the Buy Now setting.
2. The storefront hid the button whenever that row was missing.
3. Existing products start OFF, and most have stock 0 (button shows but is disabled until stock is entered).

## Deploy (in this order)
1. Back up the database.
2. `cd backend && npm run db:migrate` (or run `database/migrations/002_buy_now_without_price.sql` in phpMyAdmin).
3. Deploy and restart the backend. Add the new variable `API_PUBLIC_URL` (backend address without `/api`,
   currently https://jkw-mysql-migration-sql.onrender.com) so product photos appear in emails.
4. Upload `frontend/dist` including `.htaccess`. It was built with
   VITE_API_BASE_URL=https://jkw-mysql-migration-sql.onrender.com/api and VITE_SITE_URL=https://www.jkwtextiles.com.

## Run locally
    cd backend && npm install && npm run db:migrate && npm run dev
    cd frontend && npm install && npm run dev

## Behaviour
- Existing products: saved prices and settings are unchanged; products never enabled stay OFF.
- Buy Now can be switched in Add/Edit product, the Products list, or Bulk Pricing.
- After payment the customer gets one "Order confirmed" email (previously "Payment received" plus "Order confirmed").
  The "We received your order" email sent before payment is unchanged.
- "Confirm" happens automatically when payment is verified. Tracking is the order status and a link; there is no courier number field.
- Customers must sign in to buy (no guest checkout, as before).

## Modified files
- added: CHANGES_BUY_NOW.md
- modified: backend/.env.example
- modified: backend/controllers/orderController.js
- added: backend/database/migrations/002_buy_now_without_price.sql
- modified: backend/models/Pricing.js
- modified: backend/services/orderEmails.js
- modified: backend/services/orderService.js
- modified: backend/services/pricing.js
- modified: backend/test/e2e/ecommerce.e2e.js
- added: frontend/src/admin/components/BuySwitch.jsx
- modified: frontend/src/admin/pages/Pricing.jsx
- modified: frontend/src/admin/pages/ProductForm.jsx
- modified: frontend/src/admin/pages/Products.jsx
- modified: frontend/src/shop/BuyBox.jsx
- modified: frontend/src/shop/Checkout.jsx
- rebuilt: frontend/dist

## Test results
- Backend unit tests: 41/41 passed.
- End-to-end on MariaDB 10.11: 28/28 passed (Razorpay replaced by a stand-in; signature checks are real).
- Migration run twice over a database with existing pricing: price and Buy Now setting kept.
- Headless Chromium, 1366px and 390px: ON/OFF/no-price buttons, email validation, sign up to paid order,
  My Orders, admin list switch, edit form save, admin orders: no page errors, no sideways scroll on storefront pages.

## Not tested
Real Razorpay, real email delivery through Resend, your live database and hosting. Do one test-mode payment after deploying.

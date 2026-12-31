# JKW Textiles - Online Ordering Guide

## 1. Before deploying
1. **Back up the database** (cPanel > phpMyAdmin > Export).
2. **Rotate secrets.** The uploaded ZIP contained real `.env` files: change the DB password, Resend API key and JWT secret.

## 2. Run locally
    cd backend && npm install && npm run db:migrate && npm run dev
    cd frontend && npm install && npm run dev

## 3. Deploy
1. Database: `npm run db:migrate` from backend, or import `backend/database/migrations/001_ecommerce.sql` in phpMyAdmin. Re-running is safe.
2. Backend: deploy the code, `npm install`, add the variables below, restart.
3. Frontend: `npm run build`, upload the contents of `frontend/dist` (including `.htaccess`).
4. Admin > Bulk Pricing (or edit a product): enter price, unit, MOQ and stock, tick **Buy Now**. Existing stock is mostly 0, so products show "out of stock" until you enter it.

## 4. Razorpay
1. Dashboard in **Test Mode** > Account & Settings > API Keys > generate.
2. Webhooks > Add: URL `https://<your-backend>/api/payments/webhook`, choose your own secret, events `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed`, `refund.failed`.
3. In backend `.env` (or your host's environment settings):
       RAZORPAY_KEY_ID=
       RAZORPAY_KEY_SECRET=
       RAZORPAY_WEBHOOK_SECRET=
4. Test a successful payment, a failed one, a cancellation and a refund using Razorpay's test cards/UPI.
5. Go live: complete Razorpay KYC, swap in live keys and create the webhook again in Live Mode.

Razorpay usually requires published Refund/Cancellation, Shipping, Terms, Privacy and Contact pages before activation. Please review your Terms page: it was written for a catalogue site.

## 5. Email (Resend)
Verify your domain in Resend, then set `RESEND_API_KEY`, `RESEND_FROM_EMAIL` (an address on that domain) and `CONTACT_EMAIL` (receives admin mail). The default `onboarding@resend.dev` sender cannot email your customers.
Mail is queued in `email_outbox` and retried up to 6 times. Failed rows: `SELECT * FROM email_outbox WHERE status='failed'`.

## 6. Optional settings
`SITE_URL`, `DELIVERY_CHARGE`, `FREE_DELIVERY_ABOVE`, `ORDER_CANCEL_CUTOFF` (processing | packed | shipped), `LOW_STOCK_THRESHOLD`, `BUSINESS_GSTIN` - see `.env.example`.

## 7. Rules
- Customers sign in to order. One product per order.
- Prices are charged as entered (no tax is added). The invoice is an order invoice, not a GST tax invoice.
- Stock is deducted when payment is verified. If it has run out by then, the order is cancelled and refunded automatically.
- Admin status moves one step at a time and only for paid orders.
- Cancelling before dispatch restores stock. After dispatch, adjust stock yourself when goods return.
- Refunds are full refunds; "completed" shows only after Razorpay reports `processed`.

## 8. API
Customer (customer login): `POST /api/orders/quote`, `POST /api/orders`, `GET /api/orders/my-orders`, `GET /api/orders/:id`, `GET /api/orders/:id/invoice`, `POST /api/orders/:id/cancel {reason}`
Payments: `POST /api/payments/create-order {orderId}`, `POST /api/payments/verify`, `POST /api/payments/failed`, `POST /api/payments/webhook` (signed by Razorpay)
Admin (admin login): `GET /api/admin/orders?search&status&payment&from&to&page` (includes stats), `GET /api/admin/orders/export`, `GET /api/admin/orders/:id`, `GET /api/admin/orders/:id/invoice`, `PATCH /api/admin/orders/:id/status {status}`, `POST /api/admin/orders/:id/cancel {reason, refund}`, `POST /api/admin/orders/:id/refund`, `PATCH /api/admin/pricing/bulk {items}`
`POST /api/orders` body: productId, quantity, colour, checkoutKey, fullName, email, phone, address, city, state, pincode, notes.

## 9. Testing report
| Check | Result |
|---|---|
| Existing backend tests | 40/40 passed |
| End-to-end on MariaDB 10.11 (`backend/test/e2e`) | 18/18 passed: pricing, editing an old product, MOQ/stock, server-side amounts, duplicate checkout, access control, bad signatures, failed payment, duplicate callbacks, status rules, cancellations, refunds, out-of-stock, CSV, PDF, bulk pricing |
| Email retry | Simulated failure retried and sent |
| Frontend build | Passed |
| Lint (temporary ESLint config; project has none) | 0 errors, 3 warnings in existing code |
| Browser check, mobile and desktop | Product, checkout, orders, admin screens: no page errors or sideways page scroll |

**Not tested:** real Razorpay (a stand-in client was used; signature checks are real), real Resend delivery, your production database and hosting.

**Not included:** password reset, multi-item cart, partial refunds, request rate limiting.

## 10. Files added (A) and modified (M)
- A ECOMMERCE_GUIDE.md
- A backend/.env.example
- A backend/controllers/orderController.js
- M backend/controllers/productController.js
- A backend/database/migrations/001_ecommerce.sql
- M backend/middleware/authMiddleware.js
- M backend/middleware/errorMiddleware.js
- A backend/models/Order.js
- A backend/models/Pricing.js
- M backend/package-lock.json
- M backend/package.json
- A backend/routes/adminOrderRoutes.js
- A backend/routes/orderRoutes.js
- A backend/routes/paymentRoutes.js
- A backend/scripts/migrate.js
- M backend/server.js
- M backend/services/emailService.js
- A backend/services/invoice.js
- A backend/services/orderEmails.js
- A backend/services/orderService.js
- A backend/services/orderStatus.js
- A backend/services/pricing.js
- A backend/services/razorpay.js
- A backend/test/e2e/ecommerce.e2e.js
- M frontend/src/App.jsx
- M frontend/src/admin/components/AdminLayout.jsx
- A frontend/src/admin/pages/OrderDetail.jsx
- A frontend/src/admin/pages/Orders.jsx
- A frontend/src/admin/pages/Pricing.jsx
- M frontend/src/admin/pages/ProductForm.jsx
- M frontend/src/admin/pages/Products.jsx
- M frontend/src/components/Header.jsx
- M frontend/src/pages/FabricDetail.jsx
- A frontend/src/shop/Account.jsx
- A frontend/src/shop/BuyBox.jsx
- A frontend/src/shop/Checkout.jsx
- A frontend/src/shop/MyOrders.jsx
- A frontend/src/shop/OrderDetail.jsx
- A frontend/src/shop/components.jsx
- A frontend/src/shop/utils.js

`frontend/dist` was also rebuilt. `.env` files and `.git` are left out of the delivered ZIP.

# Olive Restaurant: delivery, payment & tracking setup

## What changed
- `index.html`: delivery-only checkout, distance-based fee, payment cards, confirmation page, live tracking, "My Orders", admin Orders + Delivery Charges tabs.
- `functions/`: Cloud Functions that do everything trustworthy (distance, fees, prices, Razorpay verification, status changes).
- `firestore.rules`: customers read only their own orders; nobody writes orders from the browser.

## One-time setup
1. Enable Firebase Auth: Anonymous + Email/Password. Enable Cloud Functions (Blaze plan) and the Google **Routes API** (billing on).
2. Add `getFunctions` region check: `FUNCTIONS_REGION` in index.html must equal `REGION` in functions/index.js (asia-south1).
3. Secrets: `firebase functions:secrets:set MAPS_API_KEY RAZORPAY_KEY_ID RAZORPAY_KEY_SECRET RAZORPAY_WEBHOOK_SECRET`
4. `cd functions && npm install && npm test && firebase deploy --only functions,firestore:rules`
5. Razorpay dashboard: add webhook `https://asia-south1-<project>.cloudfunctions.net/razorpayWebhook` with events `payment.captured`, `order.paid`, `payment.failed` and your webhook secret.
6. Create the admin user (Auth console), then `node scripts/set-admin.js <email>`. Admin login in the website now uses email + password (the old PIN is gone because a PIN in page source is not secure).
7. Seed the menu so the server can read real prices: `node scripts/seed.js`. Then open Admin -> Delivery Charges and set the true restaurant coordinates and slabs.

## Review before deploying
- `firestore.rules` is written from the collections seen in index.html; merge it with your existing rules rather than overwriting blindly.
- Use Razorpay **test keys** first and run a full order: cart -> pay -> admin moves status through to Delivered.

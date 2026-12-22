# Olive Restaurant – Backend (Node.js + Express + SQLite)

A REST API with a real SQLite database (`better-sqlite3`). The same server also serves the website (`index.html`), so the site and API share one address and need no CORS setup.

## 1. Requirements
- Node.js 18 or newer (tested on Node 22)
- On Windows, `bcrypt` and `better-sqlite3` ship prebuilt binaries; if install fails, install the "Desktop development with C++" build tools.

## 2. Setup
```bash
cd backend
npm install
cp .env.example .env        # Windows: copy .env.example .env
```
Edit `.env`:
1. `JWT_SECRET` – a long random string:  
   `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
2. `ADMIN_EMAIL` / `ADMIN_PASSWORD` – your admin login (min 10 characters). The password is stored only as a **bcrypt hash**.

Create the database and the admin account:
```bash
npm run init-db     # creates database/restaurant.db and all tables (also done automatically on every start)
npm run seed        # menu (10 dishes), today's specials, settings, and the admin account from .env
npm start           # http://localhost:3000
```
Open **http://localhost:3000** – the website loads its menu, reviews, orders and bookings from SQLite.
Admin: header → Sign In → *Admin* tab. `npm run seed` is safe to repeat (it never duplicates data). `npm run reset-db` wipes everything and recreates the empty schema.

If you open `index.html` straight from disk (`file://`) it talks to `http://localhost:3000`; to use another API address set `window.OLIVE_API_BASE = "https://your-api"` before the page script and add that site to `CORS_ORIGINS`.

## 3. Folder layout
```
backend/
  server.js            Express app (helmet, CORS, rate limits, routes, static index.html)
  database.js          better-sqlite3 connection + automatic table creation
  database/schema.sql  tables      database/init.js, seed.js, seed-data.json
  database/restaurant.db   the SQLite file
  routes/ controllers/ middleware/ lib/   API code
  tests/api.test.js    automated API tests (`npm test`)
  .env.example
```

## 4. API reference
`Authorization: Bearer <token>` is needed where marked. Customers get an anonymous *guest* token from `POST /api/auth/guest` (the website does this automatically); admins use `POST /api/auth/admin/login`.

| Method & path | Access | Purpose |
|---|---|---|
| GET `/api/menu`, `/api/menu/:id` | public | list (filters `?category=&veg=`) / one dish |
| POST `/api/menu`, PUT/DELETE `/api/menu/:id` | admin | add / update / delete dish |
| POST `/api/feedback` | public | submit review (name, email, overallRating 1–5, comments) |
| GET `/api/feedback`, `/api/feedback/:id` | public (no email shown); admin also sees email | reviews |
| POST `/api/orders` | guest/admin | place order (prices, coupon, delivery fee computed on the server) |
| GET `/api/orders`, `/api/orders/:id` | owner or admin | own orders / all orders |
| PATCH `/api/orders/:id/status` | admin | move through the 6 tracking stages |
| POST `/api/orders/:id/cancel`, `/verify-payment` | owner | cancel / confirm Razorpay payment |
| POST `/api/reservations` | guest/admin | book a table |
| GET `/api/reservations` | owner or admin | own / all bookings |
| `/api/specials`, `/api/settings`, `/api/loyalty/*`, `/api/leads`, `/api/campaigns`, `/api/delivery/quote`, `/api/config`, `/api/health` | see `routes/index.js` | extras used by the website |

### curl examples
```bash
curl http://localhost:3000/api/health
curl http://localhost:3000/api/menu
curl http://localhost:3000/api/menu/m1

# guest token (needed for orders/reservations)
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/guest | node -pe "JSON.parse(require('fs').readFileSync(0)).token")

curl -X POST http://localhost:3000/api/feedback -H "Content-Type: application/json" \
  -d '{"name":"Asha","email":"asha@example.com","overallRating":5,"comments":"Lovely biryani!"}'
curl http://localhost:3000/api/feedback

curl -X POST http://localhost:3000/api/reservations -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" \
  -d '{"name":"Asha","phone":"9876543210","date":"2027-01-15","time":"8:30 PM (Dinner)","guests":4,"notes":"Window seat"}'
curl http://localhost:3000/api/reservations -H "Authorization: Bearer $TOKEN"

curl -X POST http://localhost:3000/api/orders -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" \
  -d '{"idempotencyKey":"demo-1","name":"Asha","phone":"9876543210","address":{"line1":"12-4-5 Main Rd","area":"Dwaraka Nagar","pincode":"530016"},"lat":17.73,"lng":83.30,"items":[{"id":"m1","qty":2}],"paymentMethod":"cod"}'

# admin
ADMIN=$(curl -s -X POST http://localhost:3000/api/auth/admin/login -H "Content-Type: application/json" \
  -d '{"email":"YOUR_ADMIN_EMAIL","password":"YOUR_ADMIN_PASSWORD"}' | node -pe "JSON.parse(require('fs').readFileSync(0)).token")
curl http://localhost:3000/api/orders -H "Authorization: Bearer $ADMIN"
curl -X POST http://localhost:3000/api/menu -H "Content-Type: application/json" -H "Authorization: Bearer $ADMIN" \
  -d '{"name":"Paneer Tikka","category":"Starters","price":220,"isVeg":true,"description":"Char-grilled paneer"}'
curl -X PUT http://localhost:3000/api/menu/m1 -H "Content-Type: application/json" -H "Authorization: Bearer $ADMIN" -d '{"price":300}'
curl -X DELETE http://localhost:3000/api/menu/m1 -H "Authorization: Bearer $ADMIN"
curl -X PATCH http://localhost:3000/api/orders/ORDER_ID/status -H "Content-Type: application/json" -H "Authorization: Bearer $ADMIN" -d '{"status":"Order Confirmed"}'
```
Errors are always JSON: `{"error":"message"}` with a proper status code (400 validation, 401/403 auth, 404, 409 duplicate, 429 rate limit, 503 service not configured).

## 5. Optional services
- **Delivery distance** – set `MAPS_API_KEY` (Google Routes API) to price typed addresses. Without it, the fee is only estimated when the customer shares their location pin; typed addresses get a clear message instead of a made-up fee.
- **Online payments** – set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (webhook URL `/api/payments/razorpay/webhook`). Without them the site shows online payment as unavailable and only Cash on Delivery works; no fake payment success is ever returned.

## 6. Security notes
Parameterized SQL everywhere (no string-built queries); every field validated on the server; bcrypt password hashing; signed JWTs; admin routes require the admin role; customers can only read their own orders/bookings; helmet headers; rate limiting on login and submissions; CORS limited to `CORS_ORIGINS`; only `index.html` is served (never the backend folder, `.env` or the database); `.env` and `*.db` are git-ignored. Use a strong `JWT_SECRET` and `NODE_ENV=production` when deploying (and HTTPS).

## 7. Tests
`npm test` runs 13 automated API tests against a temporary database (it never touches `restaurant.db`).

## 8. Notes
- The website refreshes data from the server every 10 seconds (and when the tab regains focus).
- Customer sign-in is name + mobile number (loyalty membership stored in SQLite, no password). Passwords exist only for the admin account.
- `../functions/`, `../firestore.rules` and `../SETUP.md` belong to the old Firebase version and are no longer used by the site.

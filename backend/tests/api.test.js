'use strict';
// Run with: npm test      (uses a throw-away database, never your real restaurant.db)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olive-test-'));
Object.assign(process.env, {
  DB_PATH: path.join(tmp, 'test.db'), JWT_SECRET: 'test-secret-test-secret-test-secret-123456',
  ADMIN_EMAIL: 'admin@olive.test', ADMIN_PASSWORD: 'Correct-Horse-Battery-9', BCRYPT_ROUNDS: '4',
  DISABLE_RATE_LIMIT: '1', MAPS_API_KEY: '', DISTANCE_FALLBACK: 'haversine', CORS_ORIGINS: 'http://allowed.test',
  RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: 'whsec', NODE_ENV: 'test',
});
execFileSync(process.execPath, [path.join(__dirname, '..', 'database', 'seed.js')], { env: process.env, stdio: 'pipe' });

const app = require('../server');
let server, base;
before(async () => { server = app.listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, url, { token, body, headers, raw } = {}) {
  const res = await fetch(base + url, {
    method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}
const guest = async () => (await call('POST', '/api/auth/guest')).json.token;
const adminToken = async () => (await call('POST', '/api/auth/admin/login', { body: { email: 'admin@olive.test', password: 'Correct-Horse-Battery-9' } })).json.token;
// Customer shares a location pin ~2.5 km from the restaurant (inside the first fee slab: Rs 30)
const orderBody = (over = {}) => ({
  idempotencyKey: crypto.randomUUID(), name: 'Test Customer', phone: '9876543210', paymentMethod: 'cod',
  address: { line1: '12-3 Main Road', area: 'Dwaraka Nagar', pincode: '530016', landmark: '' }, lat: 17.7425, lng: 83.3043,
  items: [{ id: 'm1', qty: 2 }], coupon: '', ...over,
});

test('health + config', async () => {
  assert.equal((await call('GET', '/api/health')).json.ok, true);
  const cfg = (await call('GET', '/api/config')).json;
  assert.equal(cfg.onlinePayments, false);
});

test('menu: public read, seeded data, filters', async () => {
  const all = (await call('GET', '/api/menu')).json;
  assert.equal(all.length, 10);
  assert.equal((await call('GET', '/api/menu/m1')).json.name, 'Olive Special Chicken Dum Biryani');
  assert.equal((await call('GET', '/api/menu/nope')).status, 404);
  assert.ok((await call('GET', '/api/menu?category=Biryani')).json.every((d) => d.category === 'Biryani'));
  assert.ok((await call('GET', '/api/menu?veg=true')).json.every((d) => d.isVeg));
});

test('menu: admin-only writes with validation', async () => {
  const dish = { name: 'Test Dish', category: 'Starters', price: 150, isVeg: true, description: 'Tasty', image: 'https://example.com/a.jpg' };
  assert.equal((await call('POST', '/api/menu', { body: dish })).status, 401);
  assert.equal((await call('POST', '/api/menu', { token: await guest(), body: dish })).status, 403);
  const t = await adminToken();
  assert.equal((await call('POST', '/api/menu', { token: t, body: { ...dish, price: -5 } })).status, 400);
  assert.equal((await call('POST', '/api/menu', { token: t, body: { ...dish, category: 'Nonsense' } })).status, 400);
  assert.equal((await call('POST', '/api/menu', { token: t, body: { ...dish, image: 'javascript:alert(1)' } })).status, 400);
  const created = await call('POST', '/api/menu', { token: t, body: dish });
  assert.equal(created.status, 201);
  const id = created.json.id;
  const upd = await call('PUT', `/api/menu/${id}`, { token: t, body: { price: 175 } });
  assert.equal(upd.json.price, 175); assert.equal(upd.json.name, 'Test Dish');
  assert.equal((await call('DELETE', `/api/menu/${id}`, { token: t })).status, 200);
  assert.equal((await call('GET', `/api/menu/${id}`)).status, 404);
});

test('SQL injection attempts are treated as plain text', async () => {
  const evil = "x' OR '1'='1'; DROP TABLE menu_items;--";
  assert.equal((await call('GET', `/api/menu?q=${encodeURIComponent(evil)}`)).json.length, 0);
  assert.equal((await call('GET', `/api/menu/${encodeURIComponent(evil)}`)).status, 404);
  const fb = await call('POST', '/api/feedback', { body: { name: evil, email: 'a@b.co', overallRating: 5, comments: evil } });
  assert.equal(fb.status, 201); assert.equal(fb.json.name, evil);
  assert.equal((await call('GET', '/api/menu')).json.length, 10);   // table still there
  assert.equal((await call('POST', '/api/auth/admin/login', { body: { email: "admin@olive.test' OR '1'='1", password: 'x' } })).status, 401);
});

test('feedback: validation, persistence, privacy', async () => {
  const ok = { name: 'Ananya Sharma', email: 'ananya@example.com', overallRating: 5, comments: 'Loved the dum biryani!' };
  assert.equal((await call('POST', '/api/feedback', { body: { ...ok, name: '' } })).status, 400);
  assert.equal((await call('POST', '/api/feedback', { body: { ...ok, email: 'not-an-email' } })).status, 400);
  assert.equal((await call('POST', '/api/feedback', { body: { ...ok, overallRating: 9 } })).status, 400);
  assert.equal((await call('POST', '/api/feedback', { body: { ...ok, comments: 'hi' } })).status, 400);
  const created = await call('POST', '/api/feedback', { body: ok });
  assert.equal(created.status, 201);
  assert.equal(created.json.email, undefined);   // not echoed publicly
  const list = (await call('GET', '/api/feedback')).json;
  assert.ok(list.some((f) => f.id === created.json.id && f.comments === ok.comments));
  assert.ok(list.every((f) => f.email === undefined));
  assert.equal((await call('GET', `/api/feedback/${created.json.id}`)).json.name, 'Ananya Sharma');
  assert.equal((await call('GET', '/api/feedback/99999')).status, 404);
  const adminList = (await call('GET', '/api/feedback', { token: await adminToken() })).json;
  assert.equal(adminList.find((f) => f.id === created.json.id).email, 'ananya@example.com');
});

test('reservations: validate, store, scope by session', async () => {
  const future = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  const body = { name: 'Ravi Teja', phone: '9123456780', date: future, time: '8:00 PM', guests: 4, notes: 'Window seat' };
  assert.equal((await call('POST', '/api/reservations', { body: { ...body, phone: '123' } })).status, 400);
  assert.equal((await call('POST', '/api/reservations', { body: { ...body, date: '2020-01-01' } })).status, 400);
  assert.equal((await call('POST', '/api/reservations', { body: { ...body, guests: 0 } })).status, 400);
  const t1 = await guest(); const t2 = await guest();
  const created = await call('POST', '/api/reservations', { token: t1, body });
  assert.equal(created.status, 201); assert.equal(created.json.status, 'Confirmed');
  assert.equal((await call('POST', '/api/reservations', { token: t1, body })).status, 409);   // duplicate slot
  assert.equal((await call('GET', '/api/reservations')).status, 401);
  assert.equal((await call('GET', '/api/reservations', { token: t1 })).json.length, 1);
  assert.equal((await call('GET', '/api/reservations', { token: t2 })).json.length, 0);
  assert.ok((await call('GET', '/api/reservations', { token: await adminToken() })).json.length >= 1);
});

test('orders: server-side pricing, idempotency, privacy, lifecycle, loyalty', async () => {
  const t1 = await guest(); const t2 = await guest(); const admin = await adminToken();
  assert.equal((await call('POST', '/api/orders', { body: orderBody() })).status, 401);
  assert.equal((await call('POST', '/api/orders', { token: t1, body: orderBody({ items: [] }) })).status, 400);
  assert.equal((await call('POST', '/api/orders', { token: t1, body: orderBody({ items: [{ id: 'ghost', qty: 1 }] }) })).status, 409);
  assert.equal((await call('POST', '/api/orders', { token: t1, body: orderBody({ phone: '12345' }) })).status, 400);
  assert.equal((await call('POST', '/api/orders', { token: t1, body: orderBody({ coupon: 'FAKE' }) })).status, 422);
  // Browser-supplied prices are ignored; a wrong expectedTotal is rejected
  assert.equal((await call('POST', '/api/orders', { token: t1, body: orderBody({ items: [{ id: 'm1', qty: 1, price: 1 }], expectedTotal: 1 }) })).status, 409);

  const q = (await call('POST', '/api/delivery/quote', { token: t1, body: orderBody() })).json;
  assert.equal(q.fee, 30); assert.equal(q.estimated, true);
  const body = orderBody();
  const total = 290 * 2 + 12 + 30;   // 2 x biryani + handling + fee
  const res = await call('POST', '/api/orders', { token: t1, body: { ...body, expectedTotal: total } });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.order.totalAmount, total);
  assert.equal(res.json.order.status, 'Order Placed');
  assert.equal(res.json.razorpay, null);
  const id = res.json.orderId;
  // identical retry -> same order, not a duplicate
  const again = await call('POST', '/api/orders', { token: t1, body });
  assert.equal(again.json.orderId, id);
  assert.equal((await call('GET', '/api/orders', { token: t1 })).json.length, 1);
  // privacy
  assert.equal((await call('GET', `/api/orders/${id}`, { token: t2 })).status, 404);
  assert.equal((await call('GET', '/api/orders', { token: t2 })).json.length, 0);
  assert.equal((await call('GET', `/api/orders/${id}`, { token: t1 })).json.orderCode, res.json.order.orderCode);
  // coupon
  const c = await call('POST', '/api/orders', { token: t1, body: orderBody({ coupon: 'OLIVE15', items: [{ id: 'm2', qty: 1 }] }) });
  assert.equal(c.json.order.discount, 18);   // 15% of 120
  // status changes are admin-only and move forward only
  assert.equal((await call('PATCH', `/api/orders/${id}/status`, { token: t1, body: { status: 'Delivered' } })).status, 403);
  assert.equal((await call('PATCH', `/api/orders/${id}/status`, { token: admin, body: { status: 'Bogus' } })).status, 400);
  assert.equal((await call('PATCH', `/api/orders/${id}/status`, { token: admin, body: { status: 'Preparing Your Order', etaMinutes: 30 } })).json.status, 'Preparing Your Order');
  assert.equal((await call('PATCH', `/api/orders/${id}/status`, { token: admin, body: { status: 'Order Confirmed' } })).status, 409);
  assert.equal((await call('POST', `/api/orders/${id}/cancel`, { token: t1 })).status, 409);   // already preparing
  const done = await call('PATCH', `/api/orders/${id}/status`, { token: admin, body: { status: 'Delivered' } });
  assert.equal(done.json.status, 'Delivered'); assert.equal(done.json.paymentStatus, 'cod_collected');
  const members = (await call('GET', '/api/loyalty', { token: admin })).json;
  assert.equal(members.find((m) => m.phone === '9876543210').visits, 1);
  assert.equal((await call('GET', '/api/orders', { token: admin })).json.length, 2);
  // customer cancel of a fresh order
  assert.equal((await call('POST', `/api/orders/${c.json.orderId}/cancel`, { token: t1 })).status, 200);
  assert.equal((await call('GET', `/api/orders/${c.json.orderId}`, { token: t1 })).json.status, 'Cancelled');
});

test('delivery: beyond the last slab and missing address are rejected; typed address needs a Maps key', async () => {
  const t = await guest();
  assert.equal((await call('POST', '/api/delivery/quote', { token: t, body: { ...orderBody(), lat: 18.5, lng: 83.3 } })).status, 422);
  assert.equal((await call('POST', '/api/delivery/quote', { token: t, body: { address: { line1: '', area: '', pincode: '' } } })).status, 400);
  const typed = await call('POST', '/api/delivery/quote', { token: t, body: { address: { line1: '1 Road', area: 'Area', pincode: '530016' } } });
  assert.equal(typed.status, 503);
});

test('online payment: refused clearly when Razorpay is not configured; signature check', async () => {
  const t = await guest();
  const r = await call('POST', '/api/orders', { token: t, body: orderBody({ paymentMethod: 'online' }) });
  assert.equal(r.status, 503); assert.match(r.json.error, /not configured/i);
  assert.equal((await call('GET', '/api/orders', { token: t })).json.length, 0);   // nothing half-created
  const payments = require('../lib/payments');
  process.env.RAZORPAY_KEY_SECRET = 'sekret';
  const sig = crypto.createHmac('sha256', 'sekret').update('order_1|pay_1').digest('hex');
  assert.equal(payments.verifyCheckoutSignature('order_1', 'pay_1', sig), true);
  assert.equal(payments.verifyCheckoutSignature('order_1', 'pay_2', sig), false);
  process.env.RAZORPAY_KEY_SECRET = '';
});

test('webhook rejects bad signatures', async () => {
  const body = JSON.stringify({ event: 'payment.captured' });
  assert.equal((await call('POST', '/api/payments/razorpay/webhook', { raw: body, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'bad' } })).status, 400);
  const good = crypto.createHmac('sha256', 'whsec').update(body).digest('hex');
  assert.equal((await call('POST', '/api/payments/razorpay/webhook', { raw: body, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': good } })).status, 200);
});

test('admin auth: bcrypt-hashed password, wrong password, token checks', async () => {
  const Database = require('better-sqlite3');
  const hash = new Database(process.env.DB_PATH, { readonly: true }).prepare('SELECT password_hash FROM users').get().password_hash;
  assert.match(hash, /^\$2[aby]\$/); assert.ok(!hash.includes('Correct-Horse'));
  assert.equal((await call('POST', '/api/auth/admin/login', { body: { email: 'admin@olive.test', password: 'wrong-password' } })).status, 401);
  assert.equal((await call('POST', '/api/auth/admin/login', { body: { email: 'nobody@olive.test', password: 'wrong-password' } })).status, 401);
  assert.equal((await call('GET', '/api/auth/me', { token: 'garbage' })).status, 401);
  const t = await adminToken();
  assert.equal((await call('GET', '/api/auth/me', { token: t })).json.role, 'admin');
  assert.equal((await call('GET', '/api/leads')).status, 401);
  assert.equal((await call('GET', '/api/leads', { token: await guest() })).status, 403);
  assert.equal((await call('PUT', '/api/settings', { body: { googleRating: '1' } })).status, 401);
});

test('settings, leads, loyalty, specials', async () => {
  const admin = await adminToken(); const t = await guest();
  assert.equal((await call('GET', '/api/settings')).json.openingHours.length, 7);
  assert.equal((await call('PUT', '/api/settings', { token: admin, body: { googleRating: '9' } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { token: admin, body: { googleRating: '4.7', googleReviewsCount: 1300 } })).json.googleRating, '4.7');
  assert.equal((await call('PUT', '/api/settings', { token: admin, body: { delivery: { restaurant: { lat: 17.7, lng: 83.3, label: 'x' }, slabs: [{ upToKm: 5, fee: 40 }, { upToKm: 3, fee: 10 }], handlingCharge: 5 } } })).status, 400);
  const lead = { name: 'Priya', phone: '9000000001', consent: true };
  assert.equal((await call('POST', '/api/leads', { body: { ...lead, consent: false } })).status, 400);
  assert.equal((await call('POST', '/api/leads', { body: lead })).status, 201);
  assert.equal((await call('POST', '/api/leads', { body: lead })).status, 409);   // one welcome offer per number
  assert.equal((await call('GET', '/api/leads', { token: admin })).json.length, 1);
  const m = await call('POST', '/api/loyalty/enroll', { token: t, body: { name: 'Priya', phone: '9000000001' } });
  assert.equal(m.status, 201);
  assert.equal((await call('POST', '/api/loyalty/enroll', { token: t, body: { name: 'Priya', phone: '9000000001' } })).status, 200);
  assert.equal((await call('PATCH', `/api/loyalty/${m.json.id}/birthday`, { token: t, body: { birthdayMonth: 'March' } })).json.birthdayMonth, 'March');
  assert.equal((await call('PATCH', `/api/loyalty/${m.json.id}/birthday`, { token: t, body: { birthdayMonth: 'Smarch' } })).status, 400);
  const sp = (await call('GET', '/api/specials')).json; assert.equal(sp.length, 2);
  await call('PUT', `/api/specials/${sp[0].id}`, { token: admin, body: { active: false } });
  assert.equal((await call('GET', '/api/specials')).json.length, 1);
  assert.equal((await call('GET', '/api/specials', { token: admin })).json.length, 2);
});

test('CORS: listed origin allowed, others not; malformed JSON handled; unknown routes 404', async () => {
  const ok = await call('GET', '/api/menu', { headers: { Origin: 'http://allowed.test' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://allowed.test');
  const no = await call('GET', '/api/menu', { headers: { Origin: 'http://evil.test' } });
  assert.equal(no.headers.get('access-control-allow-origin'), null);
  assert.equal((await call('POST', '/api/feedback', { raw: '{bad json', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await call('GET', '/api/nope')).status, 404);
  const home = await call('GET', '/'); assert.equal(home.status, 200);
  assert.equal((await call('GET', '/.env')).status, 404);   // backend files are never served
});

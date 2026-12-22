'use strict';
const crypto = require('crypto');
const { db } = require('../database');
const business = require('../lib/business');
const payments = require('../lib/payments');
const { getDeliveryConfig, deliveryQuote } = require('../lib/delivery');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');
const { isAdmin } = require('../middleware/auth');

const nowStr = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

// ---------- persistence helpers ----------
// The row keeps the searchable columns; `data` holds the whole order object the website renders.
function toOrder(row) {
  const o = JSON.parse(row.data);
  return {
    ...o, id: row.id, uid: row.uid, status: row.status, paymentStatus: row.payment_status,
    razorpayOrderId: row.razorpay_order_id, razorpayPaymentId: row.razorpay_payment_id, updatedAtMs: row.updated_at_ms,
  };
}
const getRow = (id) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
function persist(o) {
  const { id, uid, orderCode, customerName, customerPhone, status, paymentMethod, paymentStatus, totalAmount, razorpayOrderId, razorpayPaymentId, createdAtMs } = o;
  const updatedAtMs = o.updatedAtMs || createdAtMs;
  db.prepare(`INSERT INTO orders (id, uid, order_code, customer_name, customer_phone, status, payment_method, payment_status, total_amount,
                                  razorpay_order_id, razorpay_payment_id, created_at_ms, updated_at_ms, data)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET status=excluded.status, payment_status=excluded.payment_status,
                razorpay_order_id=excluded.razorpay_order_id, razorpay_payment_id=excluded.razorpay_payment_id,
                updated_at_ms=excluded.updated_at_ms, data=excluded.data`)
    .run(id, uid, orderCode, customerName, customerPhone, status, paymentMethod, paymentStatus, totalAmount,
      razorpayOrderId || null, razorpayPaymentId || null, createdAtMs, updatedAtMs, JSON.stringify(o));
}
const visibleTo = (req, row) => !!row && (isAdmin(req) || row.uid === req.auth.uid);

function createResponse(o) {
  const needsPayment = o.paymentMethod === 'online' && o.paymentStatus !== 'paid' && o.status === 'Payment Pending';
  return {
    orderId: o.id,
    order: o,
    razorpay: needsPayment ? { keyId: process.env.RAZORPAY_KEY_ID, orderId: o.razorpayOrderId, amount: o.totalAmount * 100 } : null,
  };
}

// ---------- POST /api/delivery/quote ----------
exports.quote = async (req, res) => {
  const q = await deliveryQuote(getDeliveryConfig(), req.body || {});
  res.json({ distanceKm: q.distanceKm, fee: q.fee, durationMin: q.durationMin, estimated: q.estimated });
};

// ---------- POST /api/orders ----------
exports.create = async (req, res) => {
  const d = req.body || {};
  const uid = req.auth.uid;
  const name = v.text(d.name, 'Name', { min: 2, max: 60 });
  const phone = v.phone(d.phone, 'Mobile number');
  const method = v.oneOf(d.paymentMethod, 'Payment method', ['online', 'cod']);
  const key = v.text(d.idempotencyKey, 'Request key', { min: 8, max: 64 });

  // Same cart + address + method => same key => same order: retries and double-clicks never duplicate an order.
  const orderId = crypto.createHash('sha256').update(`${uid}:${key}`).digest('hex').slice(0, 24);
  const existing = getRow(orderId);
  if (existing) return res.json(createResponse(toOrder(existing)));

  // Items: prices always come from the database, never from the browser.
  const lines = new Map();
  for (const it of Array.isArray(d.items) ? d.items.slice(0, 40) : []) {
    const qty = Number(it && it.qty);
    const id = String((it && it.id) || '').slice(0, 80);
    if (!id || !Number.isInteger(qty) || qty < 1 || qty > 25) throw new HttpError(400, 'Your cart has an invalid item.');
    const k = `${it.isSpecial ? 'sp' : 'mi'}:${id}`;
    const prev = lines.get(k);
    lines.set(k, { id, isSpecial: !!it.isSpecial, qty: (prev ? prev.qty : 0) + qty });
  }
  if (lines.size === 0) throw new HttpError(400, 'Your cart is empty.');

  const items = [...lines.values()].map((l) => {
    const row = l.isSpecial
      ? db.prepare('SELECT * FROM todays_specials WHERE id = ?').get(l.id)
      : db.prepare('SELECT * FROM menu_items WHERE id = ?').get(l.id);
    if (!row || (l.isSpecial && !row.active)) throw new HttpError(409, 'An item in your cart is no longer available. Please review your order.');
    const price = Number(l.isSpecial ? row.special_price : row.price);
    return { id: l.id, isSpecial: l.isSpecial, name: l.isSpecial ? row.title : row.name, price, qty: l.qty, image: row.image || '' };
  });
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);

  let coupon = null;
  const code = String(d.coupon || '').trim().toUpperCase().slice(0, 20);
  if (code) {
    coupon = business.COUPONS[code];
    if (!coupon) throw new HttpError(422, 'That coupon code is not valid.');
    if (subtotal < coupon.minOrder) throw new HttpError(422, `Coupon ${code} needs a minimum order of ₹${coupon.minOrder}.`);
  }
  const discount = business.couponDiscount(coupon, subtotal);

  const cfg = getDeliveryConfig();
  const q = await deliveryQuote(cfg, d);
  const totalAmount = subtotal - discount + cfg.handlingCharge + q.fee;
  if (d.expectedTotal != null && Number.isFinite(Number(d.expectedTotal)) && Number(d.expectedTotal) !== totalAmount) {
    throw new HttpError(409, `Prices or charges changed. The payable amount is now ₹${totalAmount}. Please review your order.`);
  }

  const orderCode = `OLV-${orderId.slice(0, 8).toUpperCase()}`;
  const now = Date.now();
  const online = method === 'online';

  let razorpayOrderId = null;
  if (online) {
    const rz = await payments.client().orders.create({ amount: totalAmount * 100, currency: 'INR', receipt: orderCode, notes: { orderId, uid } });
    razorpayOrderId = rz.id;
  }

  const status = online ? 'Payment Pending' : 'Order Placed';
  const order = {
    id: orderId, uid, orderCode, orderType: 'delivery',
    customerName: name, customerPhone: phone,
    deliveryAddress: { ...q.address, lat: q.pin ? q.pin.lat : null, lng: q.pin ? q.pin.lng : null },
    deliveryDistanceKm: q.distanceKm, distanceEstimated: q.estimated,
    items, subtotal, couponCode: coupon ? coupon.code : null, discount,
    handlingCharge: cfg.handlingCharge, deliveryCharge: q.fee, totalAmount,
    paymentMethod: method, paymentStatus: online ? 'pending' : 'cod_pending',
    razorpayOrderId, razorpayPaymentId: null,
    status, statusHistory: [{ status, atMs: now }],
    createdAtMs: now, createdAtStr: nowStr(), updatedAtMs: now,
  };

  try {
    persist(order);
  } catch (err) {
    if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
      const again = getRow(orderId);
      if (again) return res.json(createResponse(toOrder(again)));   // an identical request won the race
    }
    throw err;
  }
  res.status(201).json(createResponse(order));
};

// ---------- GET /api/orders, GET /api/orders/:id ----------
exports.list = (req, res) => {
  const status = req.query.status ? String(req.query.status) : null;
  const rows = isAdmin(req)
    ? db.prepare(`SELECT * FROM orders ${status ? 'WHERE status = ?' : ''} ORDER BY created_at_ms DESC LIMIT 500`).all(...(status ? [status] : []))
    : db.prepare(`SELECT * FROM orders WHERE uid = ? ${status ? 'AND status = ?' : ''} ORDER BY created_at_ms DESC LIMIT 100`).all(...(status ? [req.auth.uid, status] : [req.auth.uid]));
  res.json(rows.map(toOrder));
};

exports.get = (req, res) => {
  const row = getRow(req.params.id);
  if (!visibleTo(req, row)) throw new HttpError(404, 'Order not found.');   // someone else's order looks like a missing one
  res.json(toOrder(row));
};

// ---------- payment confirmation ----------
function markPaid(orderId, paymentId) {
  db.transaction(() => {
    const row = getRow(orderId);
    if (!row) throw new HttpError(404, 'Order not found.');
    const o = toOrder(row);
    if (o.paymentStatus === 'paid') return;   // already recorded: idempotent
    const now = Date.now();
    o.paymentStatus = 'paid'; o.razorpayPaymentId = paymentId; o.paidAtMs = now; o.updatedAtMs = now;
    if (o.status === 'Payment Pending') { o.status = 'Order Placed'; o.statusHistory.push({ status: 'Order Placed', atMs: now }); }
    else if (o.status === 'Cancelled') o.refundRequired = true;   // money arrived for a cancelled order
    persist(o);
  })();
}

exports.verifyPayment = async (req, res) => {
  const d = req.body || {};
  const rzOrderId = v.text(d.razorpay_order_id, 'Payment order id', { max: 60 });
  const rzPaymentId = v.text(d.razorpay_payment_id, 'Payment id', { max: 60 });
  const signature = v.text(d.razorpay_signature, 'Payment signature', { max: 200 });
  const row = getRow(req.params.id);
  if (!visibleTo(req, row) || (!isAdmin(req) && row.uid !== req.auth.uid)) throw new HttpError(404, 'Order not found.');
  const order = toOrder(row);
  if (order.paymentMethod !== 'online' || order.razorpayOrderId !== rzOrderId) throw new HttpError(409, 'This payment does not belong to the order.');
  if (order.paymentStatus === 'paid') return res.json({ ok: true });

  if (!payments.verifyCheckoutSignature(rzOrderId, rzPaymentId, signature)) throw new HttpError(400, 'Payment signature could not be verified.');
  // Second check against Razorpay itself: right order, right amount, actually paid.
  const rz = payments.client();
  const pay = await rz.payments.fetch(rzPaymentId);
  if (pay.order_id !== rzOrderId || pay.currency !== 'INR' || pay.amount !== order.totalAmount * 100) throw new HttpError(409, 'Payment details do not match the order.');
  if (pay.status === 'authorized') await rz.payments.capture(rzPaymentId, pay.amount, 'INR');
  else if (pay.status !== 'captured') throw new HttpError(409, 'The payment has not been completed.');
  markPaid(order.id, rzPaymentId);
  res.json({ ok: true });
};

// Razorpay -> server notification (safety net if the customer closes the tab before verification).
exports.webhook = (req, res) => {
  const raw = req.body;   // Buffer: this route is mounted with express.raw()
  if (!Buffer.isBuffer(raw) || !payments.verifyWebhookSignature(raw, String(req.get('X-Razorpay-Signature') || ''))) {
    return res.status(400).send('bad signature');
  }
  const body = JSON.parse(raw.toString('utf8'));
  const payment = body.payload && body.payload.payment && body.payload.payment.entity;
  const rzOrderId = (payment && payment.order_id) || (body.payload && body.payload.order && body.payload.order.entity.id);
  const row = rzOrderId && db.prepare('SELECT * FROM orders WHERE razorpay_order_id = ?').get(rzOrderId);
  if (!row) return res.status(200).send('ignored');
  const order = toOrder(row);
  if (['payment.captured', 'order.paid'].includes(body.event) && payment && payment.amount === order.totalAmount * 100) {
    markPaid(order.id, payment.id);
  } else if (body.event === 'payment.failed' && order.paymentStatus !== 'paid') {
    order.paymentStatus = 'failed'; order.updatedAtMs = Date.now(); persist(order);
  }
  res.status(200).send('ok');
};

// ---------- status changes ----------
exports.updateStatus = (req, res) => {
  const status = v.oneOf(req.body && req.body.status, 'Status', [...business.FLOW, 'Cancelled']);
  const eta = Number(req.body && req.body.etaMinutes);
  db.transaction(() => {
    const row = getRow(req.params.id);
    if (!row) throw new HttpError(404, 'Order not found.');
    const o = toOrder(row);
    const problem = business.transitionProblem(o, status);
    if (problem) throw new HttpError(409, problem);
    const now = Date.now();
    o.status = status; o.updatedAtMs = now; o.statusHistory.push({ status, atMs: now });
    if (Number.isInteger(eta) && eta > 0 && eta <= 240 && status !== 'Delivered' && status !== 'Cancelled') o.estimatedDeliveryAtMs = now + eta * 60000;
    if (status === 'Delivered') {
      o.deliveredAtMs = now; delete o.estimatedDeliveryAtMs;
      if (o.paymentMethod === 'cod') o.paymentStatus = 'cod_collected';
      if (!o.loyaltyCredited) {
        o.loyaltyCredited = true;
        const m = db.prepare('SELECT * FROM loyalty_members WHERE phone = ?').get(o.customerPhone);
        if (!m) db.prepare('INSERT INTO loyalty_members (phone, name, visits, free_meals_earned, last_order_code) VALUES (?,?,1,0,?)').run(o.customerPhone, o.customerName, o.orderCode);
        else db.prepare('UPDATE loyalty_members SET visits = ?, free_meals_earned = ?, last_order_code = ? WHERE id = ?').run(m.visits + 1, Math.floor((m.visits + 1) / 10), o.orderCode, m.id);
      }
    }
    if (status === 'Cancelled') {
      o.cancelledAtMs = now; delete o.estimatedDeliveryAtMs;
      if (o.paymentStatus === 'paid') o.refundRequired = true; else o.paymentStatus = 'cancelled';
    }
    persist(o);
  })();
  res.json(toOrder(getRow(req.params.id)));
};

exports.cancel = (req, res) => {
  db.transaction(() => {
    const row = getRow(req.params.id);
    if (!row || row.uid !== req.auth.uid) throw new HttpError(404, 'Order not found.');
    const o = toOrder(row);
    if (!business.customerCanCancel(o)) throw new HttpError(409, 'This order can no longer be cancelled online. Please call the restaurant.');
    const now = Date.now();
    o.status = 'Cancelled'; o.paymentStatus = 'cancelled'; o.cancelledAtMs = now; o.updatedAtMs = now;
    o.statusHistory.push({ status: 'Cancelled', atMs: now });
    persist(o);
  })();
  res.json({ ok: true });
};

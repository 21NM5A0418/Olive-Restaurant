'use strict';
/**
 * Olive Restaurant backend (Firebase Cloud Functions v2).
 *
 * Everything that must be trustworthy happens here, never in the browser:
 *  - road distance + delivery fee (Google Routes API, admin-configured slabs)
 *  - prices, coupons and totals (recomputed from Firestore)
 *  - Razorpay order creation and payment verification (signature + webhook)
 *  - order status changes (admin only) and customer cancellation
 */
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const lib = require('./lib');

admin.initializeApp();
const db = admin.firestore();
const { FieldValue } = admin.firestore;

const REGION = 'asia-south1'; // keep in sync with FUNCTIONS_REGION in index.html
const APP_ID = process.env.APP_ID || 'olive-restaurant-vizag'; // same value the web app uses

const MAPS_API_KEY = defineSecret('MAPS_API_KEY');
const RZP_KEY_ID = defineSecret('RAZORPAY_KEY_ID');
const RZP_KEY_SECRET = defineSecret('RAZORPAY_KEY_SECRET');
const RZP_WEBHOOK_SECRET = defineSecret('RAZORPAY_WEBHOOK_SECRET');

const col = (name) => db.collection(`artifacts/${APP_ID}/public/data/${name}`);
const settingsRef = () => col('restaurant_settings').doc('general');

// ---------- helpers ----------
const requireAuth = (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Please refresh the page and try again.');
  return req.auth.uid;
};
const requireAdmin = (req) => {
  requireAuth(req);
  if (req.auth.token.admin !== true) throw new HttpsError('permission-denied', 'Admin access required.');
};
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const nowStr = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
const razorpay = () => new Razorpay({ key_id: RZP_KEY_ID.value(), key_secret: RZP_KEY_SECRET.value() });

async function getDeliveryConfig() {
  const snap = await settingsRef().get();
  const d = (snap.exists && snap.data().delivery) || {};
  const r = d.restaurant || {};
  const restaurant =
    Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lng))
      ? { lat: Number(r.lat), lng: Number(r.lng), label: str(r.label, 80) }
      : lib.DEFAULT_DELIVERY.restaurant;
  const handling = Number(d.handlingCharge);
  return {
    restaurant,
    slabs: lib.sanitizeSlabs(d.slabs) || lib.DEFAULT_DELIVERY.slabs,
    handlingCharge: Number.isFinite(handling) && handling >= 0 ? Math.round(handling) : lib.DEFAULT_DELIVERY.handlingCharge,
  };
}

function parseAddress(d) {
  const a = d.address || {};
  const address = {
    line1: str(a.line1, 120),
    area: str(a.area, 80),
    pincode: str(a.pincode, 6),
    landmark: str(a.landmark, 80),
  };
  const lat = Number(d.lat);
  const lng = Number(d.lng);
  const hasPin = d.lat != null && d.lng != null && Number.isFinite(lat) && Number.isFinite(lng);
  if (hasPin && (lat < 6 || lat > 38 || lng < 68 || lng > 98)) {
    throw new HttpsError('invalid-argument', 'Your location is outside our delivery country. Please type your address.');
  }
  if (!hasPin && (!address.line1 || !address.area || !/^\d{6}$/.test(address.pincode))) {
    throw new HttpsError('invalid-argument', 'Please enter your house/street, area and a 6-digit pincode.');
  }
  return { address, pin: hasPin ? { lat, lng } : null };
}

async function roadDistanceMeters(origin, address, pin) {
  const destination = pin
    ? { location: { latLng: { latitude: pin.lat, longitude: pin.lng } } }
    : { address: [address.line1, address.area, address.pincode, 'India'].filter(Boolean).join(', ') };
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': MAPS_API_KEY.value(),
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
      destination,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_UNAWARE',
      regionCode: 'IN',
      languageCode: 'en',
    }),
  });
  if (res.status === 400 || res.status === 404) {
    throw new HttpsError('invalid-argument', "We couldn't find a drivable route to that address. Please check it or use your current location.");
  }
  if (!res.ok) {
    console.error('Routes API error', res.status, await res.text());
    throw new HttpsError('unavailable', 'Delivery distance could not be calculated right now. Please try again.');
  }
  const body = await res.json();
  const route = body.routes && body.routes[0];
  if (!route || !Number.isFinite(route.distanceMeters)) {
    throw new HttpsError('invalid-argument', "We couldn't find a drivable route to that address. Please check it or use your current location.");
  }
  return { meters: route.distanceMeters, seconds: parseInt(String(route.duration || '0').replace('s', ''), 10) || 0 };
}

async function deliveryQuote(cfg, d) {
  const { address, pin } = parseAddress(d);
  const { meters, seconds } = await roadDistanceMeters(cfg.restaurant, address, pin);
  const distanceKm = Math.round(meters / 100) / 10;
  const fee = lib.feeForDistance(distanceKm, cfg.slabs);
  if (fee === null) {
    const max = cfg.slabs[cfg.slabs.length - 1].upToKm;
    throw new HttpsError('failed-precondition', `Sorry, this address is ${distanceKm} km away and we currently deliver up to ${max} km.`);
  }
  return { address, pin, distanceKm, fee, durationMin: Math.round(seconds / 60) };
}

// ---------- 1. delivery quote ----------
exports.quoteDelivery = onCall({ region: REGION, secrets: [MAPS_API_KEY] }, async (req) => {
  requireAuth(req);
  const cfg = await getDeliveryConfig();
  const q = await deliveryQuote(cfg, req.data || {});
  return { distanceKm: q.distanceKm, fee: q.fee, durationMin: q.durationMin };
});

// ---------- 2. create order (+ Razorpay order for online payments) ----------
function createResponse(orderId, order) {
  const needsPayment = order.paymentMethod === 'online' && order.paymentStatus !== 'paid' && order.status === 'Payment Pending';
  return {
    orderId,
    order: { id: orderId, ...order },
    razorpay: needsPayment
      ? { keyId: RZP_KEY_ID.value(), orderId: order.razorpayOrderId, amount: order.totalAmount * 100 }
      : null,
  };
}

exports.createOrder = onCall(
  { region: REGION, secrets: [MAPS_API_KEY, RZP_KEY_ID, RZP_KEY_SECRET] },
  async (req) => {
    const uid = requireAuth(req);
    const d = req.data || {};

    const name = str(d.name, 60);
    const phone = String(d.phone || '').replace(/\D/g, '');
    const method = d.paymentMethod;
    const key = str(d.idempotencyKey, 64);
    if (name.length < 2) throw new HttpsError('invalid-argument', 'Please enter your name.');
    if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpsError('invalid-argument', 'Please enter a valid 10-digit mobile number.');
    if (!['online', 'cod'].includes(method)) throw new HttpsError('invalid-argument', 'Please choose a payment method.');
    if (key.length < 8) throw new HttpsError('invalid-argument', 'Invalid request. Please refresh and try again.');

    // Same cart + address + method => same key => same order (no duplicate orders on retries).
    const orderId = crypto.createHash('sha256').update(`${uid}:${key}`).digest('hex').slice(0, 24);
    const ref = col('orders').doc(orderId);
    const existing = await ref.get();
    if (existing.exists) return createResponse(orderId, existing.data());

    // Items: prices always come from the database.
    const lines = new Map();
    for (const it of Array.isArray(d.items) ? d.items.slice(0, 40) : []) {
      const qty = Number(it && it.qty);
      const id = str(it && it.id, 80);
      if (!id || !Number.isInteger(qty) || qty < 1 || qty > 25) throw new HttpsError('invalid-argument', 'Your cart has an invalid item.');
      const k = `${it.isSpecial ? 'sp' : 'mi'}:${id}`;
      const prev = lines.get(k);
      lines.set(k, { id, isSpecial: !!it.isSpecial, qty: (prev ? prev.qty : 0) + qty });
    }
    if (lines.size === 0) throw new HttpsError('invalid-argument', 'Your cart is empty.');

    const list = [...lines.values()];
    const snaps = await db.getAll(
      ...list.map((l) => col(l.isSpecial ? 'todays_specials' : 'menu_items').doc(l.id))
    );
    const items = list.map((l, i) => {
      const s = snaps[i];
      const data = s.exists ? s.data() : null;
      if (!data || (l.isSpecial && data.active === false)) {
        throw new HttpsError('failed-precondition', 'An item in your cart is no longer available. Please review your order.');
      }
      const price = Number(l.isSpecial ? data.specialPrice : data.price);
      if (!Number.isFinite(price) || price < 0) throw new HttpsError('failed-precondition', 'An item in your cart has no valid price.');
      return { id: l.id, isSpecial: l.isSpecial, name: str(l.isSpecial ? data.title : data.name, 120), price, qty: l.qty, image: str(data.image, 500) };
    });
    const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);

    let coupon = null;
    const code = str(d.coupon, 20).toUpperCase();
    if (code) {
      coupon = lib.COUPONS[code];
      if (!coupon) throw new HttpsError('failed-precondition', 'That coupon code is not valid.');
      if (subtotal < coupon.minOrder) throw new HttpsError('failed-precondition', `Coupon ${code} needs a minimum order of ₹${coupon.minOrder}.`);
    }
    const discount = lib.couponDiscount(coupon, subtotal);

    const cfg = await getDeliveryConfig();
    const q = await deliveryQuote(cfg, d);
    const totalAmount = subtotal - discount + cfg.handlingCharge + q.fee;

    if (Number.isFinite(Number(d.expectedTotal)) && Number(d.expectedTotal) !== totalAmount) {
      throw new HttpsError('failed-precondition', `Prices or charges changed. The payable amount is now ₹${totalAmount}. Please review your order.`);
    }

    const orderCode = `OLV-${orderId.slice(0, 8).toUpperCase()}`;
    const now = Date.now();
    const online = method === 'online';

    let razorpayOrderId = null;
    if (online) {
      const rzOrder = await razorpay().orders.create({
        amount: totalAmount * 100,
        currency: 'INR',
        receipt: orderCode,
        notes: { orderId, uid },
      });
      razorpayOrderId = rzOrder.id;
    }

    const status = online ? 'Payment Pending' : 'Order Placed';
    const order = {
      uid,
      orderCode,
      orderType: 'delivery',
      customerName: name,
      customerPhone: phone,
      deliveryAddress: { ...q.address, lat: q.pin ? q.pin.lat : null, lng: q.pin ? q.pin.lng : null },
      deliveryDistanceKm: q.distanceKm,
      items,
      subtotal,
      couponCode: coupon ? coupon.code : null,
      discount,
      handlingCharge: cfg.handlingCharge,
      deliveryCharge: q.fee,
      totalAmount,
      paymentMethod: method,
      paymentStatus: online ? 'pending' : 'cod_pending',
      razorpayOrderId,
      razorpayPaymentId: null,
      status,
      statusHistory: [{ status, atMs: now }],
      createdAtMs: now,
      createdAtStr: nowStr(),
    };

    try {
      await ref.create(order);
    } catch (err) {
      if (err.code === 6) {
        // Two identical requests raced; return the one that won.
        return createResponse(orderId, (await ref.get()).data());
      }
      throw err;
    }
    return createResponse(orderId, order);
  }
);

// ---------- 3. payment verification ----------
async function markPaid(ref, paymentId) {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
    const o = snap.data();
    if (o.paymentStatus === 'paid') return; // already recorded: idempotent
    const now = Date.now();
    const upd = { paymentStatus: 'paid', razorpayPaymentId: paymentId, paidAtMs: now };
    if (o.status === 'Payment Pending') {
      upd.status = 'Order Placed';
      upd.statusHistory = FieldValue.arrayUnion({ status: 'Order Placed', atMs: now });
    } else if (o.status === 'Cancelled') {
      upd.refundRequired = true; // money arrived for an order that was cancelled
    }
    tx.update(ref, upd);
  });
}

exports.verifyPayment = onCall(
  { region: REGION, secrets: [RZP_KEY_ID, RZP_KEY_SECRET] },
  async (req) => {
    const uid = requireAuth(req);
    const d = req.data || {};
    const orderId = str(d.orderId, 60);
    const rzOrderId = str(d.razorpay_order_id, 60);
    const rzPaymentId = str(d.razorpay_payment_id, 60);
    const rzSignature = str(d.razorpay_signature, 200);
    if (!orderId || !rzOrderId || !rzPaymentId || !rzSignature) throw new HttpsError('invalid-argument', 'Missing payment details.');

    const ref = col('orders').doc(orderId);
    const snap = await ref.get();
    if (!snap.exists || snap.data().uid !== uid) throw new HttpsError('not-found', 'Order not found.');
    const order = snap.data();
    if (order.paymentMethod !== 'online' || order.razorpayOrderId !== rzOrderId) {
      throw new HttpsError('failed-precondition', 'This payment does not belong to the order.');
    }
    if (order.paymentStatus === 'paid') return { ok: true };

    const expected = crypto.createHmac('sha256', RZP_KEY_SECRET.value()).update(`${rzOrderId}|${rzPaymentId}`).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(rzSignature);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new HttpsError('failed-precondition', 'Payment signature could not be verified.');
    }

    // Second check against Razorpay itself: right order, right amount, actually paid.
    const rz = razorpay();
    const pay = await rz.payments.fetch(rzPaymentId);
    if (pay.order_id !== rzOrderId || pay.currency !== 'INR' || pay.amount !== order.totalAmount * 100) {
      throw new HttpsError('failed-precondition', 'Payment details do not match the order.');
    }
    if (pay.status === 'authorized') await rz.payments.capture(rzPaymentId, pay.amount, 'INR');
    else if (pay.status !== 'captured') throw new HttpsError('failed-precondition', 'The payment has not been completed.');

    await markPaid(ref, rzPaymentId);
    return { ok: true };
  }
);

// Razorpay -> server notification. Safety net if the customer closes the tab before verifyPayment runs.
exports.razorpayWebhook = onRequest({ region: REGION, secrets: [RZP_WEBHOOK_SECRET] }, async (req, res) => {
  const sig = String(req.get('X-Razorpay-Signature') || '');
  const expected = crypto.createHmac('sha256', RZP_WEBHOOK_SECRET.value()).update(req.rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(400).send('bad signature');
    return;
  }
  try {
    const event = req.body.event;
    const payment = req.body.payload && req.body.payload.payment && req.body.payload.payment.entity;
    const rzOrderId = (payment && payment.order_id) || (req.body.payload.order && req.body.payload.order.entity.id);
    if (!rzOrderId) {
      res.status(200).send('ignored');
      return;
    }
    const q = await col('orders').where('razorpayOrderId', '==', rzOrderId).limit(1).get();
    if (q.empty) {
      res.status(200).send('unknown order');
      return;
    }
    const ref = q.docs[0].ref;
    const order = q.docs[0].data();
    if (['payment.captured', 'order.paid'].includes(event) && payment && payment.amount === order.totalAmount * 100) {
      await markPaid(ref, payment.id);
    } else if (event === 'payment.failed' && order.paymentStatus !== 'paid') {
      await ref.update({ paymentStatus: 'failed' });
    }
    res.status(200).send('ok');
  } catch (err) {
    console.error('webhook error', err);
    res.status(500).send('error');
  }
});

// ---------- 4. status updates ----------
exports.updateOrderStatus = onCall({ region: REGION }, async (req) => {
  requireAdmin(req);
  const { orderId, status, etaMinutes } = req.data || {};
  if (typeof orderId !== 'string' || !orderId) throw new HttpsError('invalid-argument', 'Missing order.');
  if (![...lib.FLOW, 'Cancelled'].includes(status)) throw new HttpsError('invalid-argument', 'Unknown status.');
  const ref = col('orders').doc(orderId);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
    const o = snap.data();
    const problem = lib.transitionProblem(o, status);
    if (problem) throw new HttpsError('failed-precondition', problem);

    let member = null;
    const creditLoyalty = status === 'Delivered' && !o.loyaltyCredited;
    if (creditLoyalty) {
      member = await tx.get(col('loyalty_members').where('phone', '==', o.customerPhone).limit(1));
    }

    const now = Date.now();
    const upd = { status, statusHistory: FieldValue.arrayUnion({ status, atMs: now }), updatedAtMs: now };
    const eta = Number(etaMinutes);
    if (Number.isInteger(eta) && eta > 0 && eta <= 240 && status !== 'Delivered' && status !== 'Cancelled') {
      upd.estimatedDeliveryAtMs = now + eta * 60000;
    }
    if (status === 'Delivered') {
      upd.deliveredAtMs = now;
      upd.estimatedDeliveryAtMs = FieldValue.delete();
      if (o.paymentMethod === 'cod') upd.paymentStatus = 'cod_collected';
      upd.loyaltyCredited = true;
    }
    if (status === 'Cancelled') {
      upd.cancelledAtMs = now;
      upd.estimatedDeliveryAtMs = FieldValue.delete();
      if (o.paymentStatus === 'paid') upd.refundRequired = true;
      else upd.paymentStatus = 'cancelled';
    }
    tx.update(ref, upd);

    if (creditLoyalty) {
      if (member.empty) {
        tx.set(col('loyalty_members').doc(), {
          phone: o.customerPhone, name: o.customerName, visits: 1, freeMealsEarned: 0, birthdayMonth: '', lastOrderCode: o.orderCode,
        });
      } else {
        const visits = (member.docs[0].data().visits || 0) + 1;
        tx.update(member.docs[0].ref, { visits, freeMealsEarned: Math.floor(visits / 10), lastOrderCode: o.orderCode });
      }
    }
  });
  return { ok: true };
});

exports.cancelOrder = onCall({ region: REGION }, async (req) => {
  const uid = requireAuth(req);
  const orderId = str((req.data || {}).orderId, 60);
  const ref = col('orders').doc(orderId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().uid !== uid) throw new HttpsError('not-found', 'Order not found.');
    const o = snap.data();
    if (!lib.customerCanCancel(o)) {
      throw new HttpsError('failed-precondition', 'This order can no longer be cancelled online. Please call the restaurant.');
    }
    const now = Date.now();
    tx.update(ref, {
      status: 'Cancelled',
      paymentStatus: 'cancelled',
      cancelledAtMs: now,
      updatedAtMs: now,
      statusHistory: FieldValue.arrayUnion({ status: 'Cancelled', atMs: now }),
    });
  });
  return { ok: true };
});

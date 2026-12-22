'use strict';
// Pure business rules (no framework imports) so they can be unit-tested.

const FLOW = [
  'Order Placed',
  'Order Confirmed',
  'Preparing Your Order',
  'Ready for Delivery',
  'Out for Delivery',
  'Delivered',
];

// Orders created before the delivery upgrade used these labels.
const LEGACY = {
  Pending: 'Order Placed',
  Confirmed: 'Order Confirmed',
  Preparing: 'Preparing Your Order',
  'Ready for Pickup': 'Ready for Delivery',
  Completed: 'Delivered',
};
const normalizeStatus = (s) => LEGACY[s] || s;

// Placeholder defaults, used only until the admin saves real values
// (Admin dashboard -> Delivery Charges).
const DEFAULT_DELIVERY = {
  restaurant: { lat: 17.724774683221146, lng: 83.30431887517267, label: 'Olive Restaurant, Dwaraka Nagar' },
  slabs: [
    { upToKm: 3, fee: 30 },
    { upToKm: 5, fee: 50 },
    { upToKm: 8, fee: 80 },
    { upToKm: 12, fee: 120 },
  ],
  handlingCharge: 12,
};

// Returns a clean, validated slab list, or null when the input is unusable.
function sanitizeSlabs(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out = [];
  let prev = 0;
  for (const s of raw) {
    const upToKm = Number(s && s.upToKm);
    const fee = Number(s && s.fee);
    if (!Number.isFinite(upToKm) || !Number.isFinite(fee) || upToKm <= prev || fee < 0) return null;
    out.push({ upToKm, fee: Math.round(fee) });
    prev = upToKm;
  }
  return out;
}

// Fee for a road distance in km, or null when it is beyond the last slab.
function feeForDistance(km, slabs) {
  for (const s of slabs) if (km <= s.upToKm) return s.fee;
  return null;
}

// Authoritative coupon list. Keep the client copy in index.html in sync (display only).
const COUPONS = {
  OLIVE15: { code: 'OLIVE15', type: 'percent', value: 15, minOrder: 0 },
  VIZAG50: { code: 'VIZAG50', type: 'flat', value: 50, minOrder: 299 },
  FIRST10: { code: 'FIRST10', type: 'percent', value: 10, minOrder: 0 },
};

function couponDiscount(coupon, subtotal) {
  if (!coupon || subtotal < coupon.minOrder) return 0;
  const raw = coupon.type === 'percent' ? Math.round((subtotal * coupon.value) / 100) : coupon.value;
  return Math.min(raw, subtotal);
}

// Returns an error message when the admin may not move `order` to `next`, otherwise null.
function transitionProblem(order, next) {
  const cur = normalizeStatus(order.status);
  if (cur === 'Delivered' || cur === 'Cancelled') return 'This order is already closed.';
  if (next === 'Cancelled') {
    return cur === 'Out for Delivery' ? 'An order that is out for delivery cannot be cancelled.' : null;
  }
  const ni = FLOW.indexOf(next);
  if (ni < 0) return 'Unknown status.';
  if (cur === 'Payment Pending') return 'This order is waiting for online payment and cannot move forward until it is paid.';
  if (ni <= FLOW.indexOf(cur)) return 'Status can only move forward.';
  return null;
}

// Customers may cancel only before preparation starts and only if no online payment was taken.
function customerCanCancel(order) {
  const cur = normalizeStatus(order.status);
  if (!['Payment Pending', 'Order Placed', 'Order Confirmed'].includes(cur)) return false;
  return !(order.paymentMethod === 'online' && order.paymentStatus === 'paid');
}

module.exports = {
  FLOW,
  normalizeStatus,
  DEFAULT_DELIVERY,
  sanitizeSlabs,
  feeForDistance,
  COUPONS,
  couponDiscount,
  transitionProblem,
  customerCanCancel,
};

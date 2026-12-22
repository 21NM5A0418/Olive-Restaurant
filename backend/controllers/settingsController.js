'use strict';
const { getSetting, setSetting } = require('../database');
const business = require('../lib/business');
const { getDeliveryConfig } = require('../lib/delivery');
const payments = require('../lib/payments');
const v = require('../middleware/validate');
const { HttpError } = require('../middleware/errors');

const DEFAULT_HOURS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  .map((day) => ({ day, hours: '7:00 AM – 11:00 PM', isOpen: true }));

const read = () => ({
  openingHours: getSetting('openingHours', DEFAULT_HOURS),
  googleRating: getSetting('googleRating', '4.8'),
  googleReviewsCount: getSetting('googleReviewsCount', 1200),
  delivery: getDeliveryConfig(),
});

exports.get = (req, res) => res.json(read());

exports.update = (req, res) => {
  const b = req.body || {};
  if (b.openingHours !== undefined) {
    if (!Array.isArray(b.openingHours) || b.openingHours.length !== 7) throw new HttpError(400, 'Opening hours must list all 7 days.');
    setSetting('openingHours', b.openingHours.map((h) => ({
      day: v.text(h.day, 'Day', { max: 20 }), hours: v.text(h.hours, 'Hours', { max: 40, required: false }), isOpen: v.bool(h.isOpen),
    })));
  }
  if (b.googleRating !== undefined) {
    const n = Number(b.googleRating);
    if (!(n >= 0 && n <= 5)) throw new HttpError(400, 'Google rating must be between 0 and 5.');
    setSetting('googleRating', String(b.googleRating).trim());
  }
  if (b.googleReviewsCount !== undefined) setSetting('googleReviewsCount', v.int(b.googleReviewsCount, 'Review count', { min: 0, max: 10000000 }));
  if (b.delivery !== undefined) {
    const d = b.delivery || {};
    const slabs = business.sanitizeSlabs(d.slabs);
    if (!slabs) throw new HttpError(400, 'Slabs must have increasing distances and a charge of 0 or more.');
    const lat = Number(d.restaurant && d.restaurant.lat); const lng = Number(d.restaurant && d.restaurant.lng);
    if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) throw new HttpError(400, 'Enter a valid restaurant latitude and longitude.');
    const handling = Number(d.handlingCharge);
    if (!(handling >= 0)) throw new HttpError(400, 'Handling charge must be 0 or more.');
    setSetting('delivery', { restaurant: { lat, lng, label: v.text(d.restaurant.label, 'Label', { max: 80, required: false }) }, slabs, handlingCharge: Math.round(handling) });
  }
  res.json(read());
};

// What the browser needs to know about the server's capabilities.
exports.config = (req, res) => res.json({
  onlinePayments: payments.configured(),
  addressPricing: !!process.env.MAPS_API_KEY,
  estimatedDistance: !process.env.MAPS_API_KEY && (process.env.DISTANCE_FALLBACK || 'haversine') === 'haversine',
});

'use strict';
// Road distance + delivery fee. Prices come from admin-configured slabs stored in the database.
const business = require('./business');
const { HttpError } = require('../middleware/errors');
const { getSetting } = require('../database');

const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

function getDeliveryConfig() {
  const d = getSetting('delivery', {}) || {};
  const r = d.restaurant || {};
  const restaurant = Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lng))
    ? { lat: Number(r.lat), lng: Number(r.lng), label: str(r.label, 80) }
    : business.DEFAULT_DELIVERY.restaurant;
  const handling = Number(d.handlingCharge);
  return {
    restaurant,
    slabs: business.sanitizeSlabs(d.slabs) || business.DEFAULT_DELIVERY.slabs,
    handlingCharge: Number.isFinite(handling) && handling >= 0 ? Math.round(handling) : business.DEFAULT_DELIVERY.handlingCharge,
  };
}

function parseAddress(d) {
  const a = d.address || {};
  const address = { line1: str(a.line1, 120), area: str(a.area, 80), pincode: str(a.pincode, 6), landmark: str(a.landmark, 80) };
  const lat = Number(d.lat);
  const lng = Number(d.lng);
  const hasPin = d.lat != null && d.lng != null && d.lat !== '' && d.lng !== '' && Number.isFinite(lat) && Number.isFinite(lng);
  if (hasPin && (lat < 6 || lat > 38 || lng < 68 || lng > 98)) {
    throw new HttpError(400, 'Your location is outside our delivery country. Please type your address.');
  }
  if (!hasPin && (!address.line1 || !address.area || !/^\d{6}$/.test(address.pincode))) {
    throw new HttpError(400, 'Please enter your house/street, area and a 6-digit pincode.');
  }
  return { address, pin: hasPin ? { lat, lng } : null };
}

const toRad = (x) => (x * Math.PI) / 180;
function haversineMeters(a, b) {
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function googleRoute(origin, address, pin) {
  const destination = pin
    ? { location: { latLng: { latitude: pin.lat, longitude: pin.lng } } }
    : { address: [address.line1, address.area, address.pincode, 'India'].filter(Boolean).join(', ') };
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': process.env.MAPS_API_KEY,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
      destination, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', regionCode: 'IN', languageCode: 'en',
    }),
  });
  if (res.status === 400 || res.status === 404) {
    throw new HttpError(400, "We couldn't find a drivable route to that address. Please check it or use your current location.");
  }
  if (!res.ok) {
    console.error('Routes API error', res.status, await res.text());
    throw new HttpError(503, 'Delivery distance could not be calculated right now. Please try again.');
  }
  const body = await res.json();
  const route = body.routes && body.routes[0];
  if (!route || !Number.isFinite(route.distanceMeters)) {
    throw new HttpError(400, "We couldn't find a drivable route to that address. Please check it or use your current location.");
  }
  return { meters: route.distanceMeters, seconds: parseInt(String(route.duration || '0').replace('s', ''), 10) || 0, estimated: false };
}

async function routeDistance(origin, address, pin) {
  if (process.env.MAPS_API_KEY) return googleRoute(origin, address, pin);
  // No Maps key: a straight-line estimate is only possible when we know the customer's coordinates.
  if (pin && (process.env.DISTANCE_FALLBACK || 'haversine') === 'haversine') {
    const factor = Number(process.env.ROAD_FACTOR) > 1 ? Number(process.env.ROAD_FACTOR) : 1.3;
    const meters = haversineMeters(origin, pin) * factor;
    return { meters, seconds: Math.round(meters / 6.5), estimated: true };
  }
  throw new HttpError(503, 'Address-based delivery pricing needs a Google Maps key on the server (MAPS_API_KEY). Please use "Use my current location" or call the restaurant.');
}

/** Validates the address, measures the distance and applies the admin-configured slabs. */
async function deliveryQuote(cfg, body) {
  const { address, pin } = parseAddress(body);
  const { meters, seconds, estimated } = await routeDistance(cfg.restaurant, address, pin);
  const distanceKm = Math.round(meters / 100) / 10;
  const fee = business.feeForDistance(distanceKm, cfg.slabs);
  if (fee === null) {
    const max = cfg.slabs[cfg.slabs.length - 1].upToKm;
    throw new HttpError(422, `Sorry, this address is ${distanceKm} km away and we currently deliver up to ${max} km.`);
  }
  return { address, pin, distanceKm, fee, durationMin: Math.round(seconds / 60), estimated };
}

module.exports = { getDeliveryConfig, deliveryQuote, haversineMeters };

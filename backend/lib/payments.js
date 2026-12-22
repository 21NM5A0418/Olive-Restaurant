'use strict';
const crypto = require('crypto');
const { HttpError } = require('../middleware/errors');

const configured = () => !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

function client() {
  if (!configured()) throw new HttpError(503, 'Online payment is not configured on this server. Please choose Cash on Delivery.');
  const Razorpay = require('razorpay');
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const hmac = (secret, payload) => crypto.createHmac('sha256', secret).update(payload).digest('hex');

const verifyCheckoutSignature = (rzOrderId, rzPaymentId, signature) =>
  safeEqual(hmac(process.env.RAZORPAY_KEY_SECRET || '', `${rzOrderId}|${rzPaymentId}`), signature);

const verifyWebhookSignature = (rawBody, signature) =>
  !!process.env.RAZORPAY_WEBHOOK_SECRET && safeEqual(hmac(process.env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);

module.exports = { configured, client, verifyCheckoutSignature, verifyWebhookSignature };

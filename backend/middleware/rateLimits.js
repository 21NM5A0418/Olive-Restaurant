'use strict';
const { rateLimit } = require('express-rate-limit');

const make = (windowMs, limit, message) =>
  rateLimit({
    windowMs, limit, standardHeaders: true, legacyHeaders: false,
    skip: () => process.env.DISABLE_RATE_LIMIT === '1',
    handler: (req, res) => res.status(429).json({ error: message }),
  });

module.exports = {
  general: make(60 * 1000, 300, 'Too many requests. Please slow down.'),
  login: make(15 * 60 * 1000, 10, 'Too many sign-in attempts. Please try again in 15 minutes.'),
  submit: make(60 * 60 * 1000, 30, 'Too many submissions from this device. Please try again later.'),
};

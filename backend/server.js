'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
require('./database');   // opens restaurant.db and creates any missing tables
const { authenticate } = require('./middleware/auth');
const { notFound, errorHandler } = require('./middleware/errors');
const limits = require('./middleware/rateLimits');
const orders = require('./controllers/orderController');
const routes = require('./routes');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);   // correct client IPs (rate limits) when deployed behind a reverse proxy

// The site is a single HTML page with inline scripts and third-party CDNs, so the default CSP would break it.
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// CORS: same-origin needs nothing; other browser origins must be listed in CORS_ORIGINS.
const allowed = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use('/api', cors({
  origin: (origin, cb) => cb(null, !origin || allowed.includes(origin)),
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 600,
}));

app.use('/api', limits.general);

// Razorpay webhook needs the raw body to verify its signature, so it is mounted before express.json().
app.post('/api/payments/razorpay/webhook', express.raw({ type: '*/*', limit: '1mb' }), orders.webhook);

app.use('/api', express.json({ limit: '100kb' }), authenticate, routes);
app.use('/api', notFound);

// Serve the website itself (index.html one folder up). Only that single file is exposed, never the backend folder.
const FRONTEND = path.resolve(__dirname, process.env.FRONTEND_FILE || '../index.html');
app.get(['/', '/index.html'], (req, res) => res.sendFile(FRONTEND));

app.use(errorHandler);

const PORT = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Olive Restaurant API + website running at http://localhost:${PORT}`);
    console.log(`  Online payments : ${require('./lib/payments').configured() ? 'enabled (Razorpay)' : 'not configured (Cash on Delivery only)'}`);
    console.log(`  Distance pricing: ${process.env.MAPS_API_KEY ? 'Google Routes API' : 'location-pin estimate only (set MAPS_API_KEY for typed addresses)'}`);
  });
}

module.exports = app;

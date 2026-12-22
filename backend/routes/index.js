'use strict';
const express = require('express');
const { asyncHandler: ah } = require('../middleware/errors');
const { requireSession, requireAdmin } = require('../middleware/auth');
const limits = require('../middleware/rateLimits');

const auth = require('../controllers/authController');
const menu = require('../controllers/menuController');
const specials = require('../controllers/specialsController');
const feedback = require('../controllers/feedbackController');
const orders = require('../controllers/orderController');
const reservations = require('../controllers/reservationController');
const settings = require('../controllers/settingsController');
const loyalty = require('../controllers/loyaltyController');
const leads = require('../controllers/leadsController');
const campaigns = require('../controllers/campaignsController');

const r = express.Router();

r.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));
r.get('/config', settings.config);

// --- auth ---
r.post('/auth/guest', limits.submit, auth.guest);
r.post('/auth/admin/login', limits.login, ah(auth.adminLogin));
r.post('/auth/admin/password', requireAdmin, ah(auth.changePassword));
r.get('/auth/me', requireSession, auth.me);

// --- menu (public read, admin write) ---
r.get('/menu', menu.list);
r.get('/menu/:id', menu.get);
r.post('/menu', requireAdmin, menu.create);
r.put('/menu/:id', requireAdmin, menu.update);
r.delete('/menu/:id', requireAdmin, menu.remove);

// --- today's specials ---
r.get('/specials', specials.list);
r.post('/specials', requireAdmin, specials.create);
r.put('/specials/:id', requireAdmin, specials.update);
r.delete('/specials/:id', requireAdmin, specials.remove);

// --- feedback ---
r.post('/feedback', limits.submit, feedback.create);
r.get('/feedback', feedback.list);
r.get('/feedback/:id', feedback.get);
r.delete('/feedback/:id', requireAdmin, feedback.remove);

// --- orders ---
r.post('/delivery/quote', requireSession, ah(orders.quote));
r.post('/orders', requireSession, limits.submit, ah(orders.create));
r.get('/orders', requireSession, orders.list);
r.get('/orders/:id', requireSession, orders.get);
r.post('/orders/:id/verify-payment', requireSession, ah(orders.verifyPayment));
r.post('/orders/:id/cancel', requireSession, orders.cancel);
r.patch('/orders/:id/status', requireAdmin, orders.updateStatus);

// --- reservations ---
r.post('/reservations', limits.submit, reservations.create);
r.get('/reservations', requireSession, reservations.list);
r.patch('/reservations/:id/status', requireAdmin, reservations.updateStatus);

// --- settings, loyalty, leads, campaigns ---
r.get('/settings', settings.get);
r.put('/settings', requireAdmin, settings.update);
r.post('/loyalty/enroll', requireSession, limits.submit, loyalty.enroll);
r.get('/loyalty', requireAdmin, loyalty.list);
r.patch('/loyalty/:id/birthday', requireSession, loyalty.setBirthday);
r.post('/leads', limits.submit, leads.create);
r.get('/leads', requireAdmin, leads.list);
r.get('/campaigns', requireAdmin, campaigns.list);
r.post('/campaigns', requireAdmin, campaigns.create);

module.exports = r;

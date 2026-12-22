'use strict';
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { HttpError } = require('./errors');

let secret = process.env.JWT_SECRET;
if (!secret || secret.startsWith('change-me')) {
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set to a long random value in production.');
  secret = crypto.randomBytes(48).toString('hex');
  console.warn('[auth] JWT_SECRET is not set - using a temporary random secret. Logins will reset on every restart.');
}

const signToken = (payload, expiresIn) => jwt.sign(payload, secret, { expiresIn, algorithm: 'HS256' });

/** Reads "Authorization: Bearer <token>" if present. Never rejects; use the guards below to require it. */
function authenticate(req, res, next) {
  const header = req.get('Authorization') || '';
  const m = /^Bearer (.+)$/.exec(header);
  req.auth = null;
  if (m) {
    try {
      const p = jwt.verify(m[1], secret, { algorithms: ['HS256'] });
      req.auth = { uid: String(p.uid), role: p.role };
    } catch (e) {
      return next(new HttpError(401, e.name === 'TokenExpiredError' ? 'Your session has expired. Please sign in again.' : 'Invalid session token.'));
    }
  }
  next();
}

const requireSession = (req, res, next) =>
  next(req.auth ? undefined : new HttpError(401, 'No session. Please refresh the page and try again.'));

const requireAdmin = (req, res, next) => {
  if (!req.auth) return next(new HttpError(401, 'Admin sign-in required.'));
  if (req.auth.role !== 'admin') return next(new HttpError(403, 'Admin access required.'));
  next();
};

const isAdmin = (req) => !!req.auth && req.auth.role === 'admin';

module.exports = { signToken, authenticate, requireSession, requireAdmin, isAdmin };

'use strict';
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { db } = require('../database');
const { signToken } = require('../middleware/auth');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');

// Compared against when the e-mail is unknown, so response time does not reveal which accounts exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

/** Anonymous visitor session (the equivalent of the old anonymous sign-in). Lets a customer see only their own orders. */
exports.guest = (req, res) => {
  const uid = 'g_' + crypto.randomBytes(12).toString('hex');
  res.status(201).json({ token: signToken({ uid, role: 'guest' }, '90d'), uid, role: 'guest' });
};

exports.adminLogin = async (req, res) => {
  const email = v.text(req.body.email, 'Email', { max: 120 }).toLowerCase();
  const password = v.text(req.body.password, 'Password', { max: 200 });
  const user = db.prepare('SELECT id, email, password_hash, role FROM users WHERE email = ?').get(email);
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Sign-in failed. Check your email and password.');
  res.json({ token: signToken({ uid: String(user.id), role: 'admin' }, '8h'), uid: String(user.id), role: 'admin', email: user.email });
};

/** Lets a signed-in admin change their own password (stored as a bcrypt hash). */
exports.changePassword = async (req, res) => {
  const current = v.text(req.body.currentPassword, 'Current password', { max: 200 });
  const next = v.text(req.body.newPassword, 'New password', { min: 10, max: 200 });
  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(Number(req.auth.uid));
  if (!user || !(await bcrypt.compare(current, user.password_hash))) throw new HttpError(401, 'Current password is incorrect.');
  const rounds = Number(process.env.BCRYPT_ROUNDS) || 12;
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(next, rounds), user.id);
  res.json({ ok: true });
};

exports.me = (req, res) => res.json({ uid: req.auth.uid, role: req.auth.role });

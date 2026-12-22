'use strict';
const { db } = require('../database');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');
const { isAdmin } = require('../middleware/auth');

const toFeedback = (r, admin) => ({
  id: String(r.id),
  name: r.name,
  overallRating: r.overall_rating,
  comments: r.comments,
  createdAtMs: r.created_at_ms,
  createdAtStr: r.created_at_str,
  ...(admin ? { email: r.email } : {}),   // e-mail addresses are private: only the admin sees them
});

exports.create = (req, res) => {
  const b = req.body || {};
  const f = {
    name: v.text(b.name, 'Full name', { min: 2, max: 80 }),
    email: v.email(b.email, 'Email address'),
    rating: v.int(b.overallRating ?? b.rating, 'Rating', { min: 1, max: 5 }),
    comments: v.text(b.comments ?? b.message, 'Feedback message', { min: 5, max: 600 }),
  };
  const now = Date.now();
  const info = db.prepare('INSERT INTO feedback (name, email, overall_rating, comments, created_at_ms, created_at_str) VALUES (?,?,?,?,?,?)')
    .run(f.name, f.email, f.rating, f.comments, now, new Date(now).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
  const row = db.prepare('SELECT * FROM feedback WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(toFeedback(row, false));
};

exports.list = (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
  const rows = db.prepare('SELECT * FROM feedback ORDER BY created_at_ms DESC, id DESC LIMIT ?').all(limit);
  res.json(rows.map((r) => toFeedback(r, isAdmin(req))));
};

exports.get = (req, res) => {
  const row = db.prepare('SELECT * FROM feedback WHERE id = ?').get(Number(req.params.id) || 0);
  if (!row) throw new HttpError(404, 'Feedback not found.');
  res.json(toFeedback(row, isAdmin(req)));
};

exports.remove = (req, res) => {
  const info = db.prepare('DELETE FROM feedback WHERE id = ?').run(Number(req.params.id) || 0);
  if (!info.changes) throw new HttpError(404, 'Feedback not found.');
  res.json({ ok: true });
};

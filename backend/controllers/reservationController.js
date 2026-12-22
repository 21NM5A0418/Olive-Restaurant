'use strict';
const { db } = require('../database');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');
const { isAdmin } = require('../middleware/auth');

const toRes = (r) => ({
  id: String(r.id), uid: r.uid, name: r.name, phone: r.phone, date: r.date, time: r.time, guests: r.guests,
  notes: r.notes, status: r.status, createdAtMs: r.created_at_ms, createdAtStr: r.created_at_str,
});
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

exports.create = (req, res) => {
  const b = req.body || {};
  const r = {
    name: v.text(b.name, 'Name', { min: 2, max: 80 }),
    phone: v.phone(b.phone),
    date: v.date(b.date, 'Reservation date'),
    time: v.text(b.time, 'Time', { max: 20 }),
    guests: v.int(b.guests, 'Number of guests', { min: 1, max: 50 }),
    notes: v.text(b.notes, 'Notes', { max: 300, required: false }),
  };
  if (r.date < todayIST()) throw new HttpError(400, 'Please choose today or a future date.');
  const dup = db.prepare('SELECT id FROM reservations WHERE phone = ? AND date = ? AND time = ? AND status != ?').get(r.phone, r.date, r.time, 'Cancelled');
  if (dup) throw new HttpError(409, 'You already have a reservation for that date and time.');
  const now = Date.now();
  const info = db.prepare('INSERT INTO reservations (uid, name, phone, date, time, guests, notes, status, created_at_ms, created_at_str) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(req.auth ? req.auth.uid : null, r.name, r.phone, r.date, r.time, r.guests, r.notes, 'Confirmed', now, new Date(now).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
  res.status(201).json(toRes(db.prepare('SELECT * FROM reservations WHERE id = ?').get(info.lastInsertRowid)));
};

// Admin: every reservation. A customer session: only the ones made from that session.
exports.list = (req, res) => {
  const rows = isAdmin(req)
    ? db.prepare('SELECT * FROM reservations ORDER BY created_at_ms DESC, id DESC LIMIT 500').all()
    : db.prepare('SELECT * FROM reservations WHERE uid = ? ORDER BY created_at_ms DESC, id DESC LIMIT 100').all(req.auth.uid);
  res.json(rows.map(toRes));
};

exports.updateStatus = (req, res) => {
  const status = v.oneOf(req.body && req.body.status, 'Status', ['Confirmed', 'Seated', 'Completed', 'Cancelled', 'No-show']);
  const info = db.prepare('UPDATE reservations SET status = ? WHERE id = ?').run(status, Number(req.params.id) || 0);
  if (!info.changes) throw new HttpError(404, 'Reservation not found.');
  res.json(toRes(db.prepare('SELECT * FROM reservations WHERE id = ?').get(Number(req.params.id))));
};

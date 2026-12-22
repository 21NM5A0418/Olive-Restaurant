'use strict';
const { db } = require('../database');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');

const toMember = (r) => ({ id: String(r.id), phone: r.phone, name: r.name, visits: r.visits, freeMealsEarned: r.free_meals_earned, birthdayMonth: r.birthday_month, lastOrderCode: r.last_order_code });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Sign-in / sign-up: returns the member for this phone number, creating it the first time.
exports.enroll = (req, res) => {
  const name = v.text(req.body && req.body.name, 'Name', { min: 2, max: 60 });
  const phone = v.phone(req.body && req.body.phone, 'Mobile number');
  let row = db.prepare('SELECT * FROM loyalty_members WHERE phone = ?').get(phone);
  let created = false;
  if (!row) {
    db.prepare('INSERT INTO loyalty_members (phone, name) VALUES (?, ?)').run(phone, name);
    row = db.prepare('SELECT * FROM loyalty_members WHERE phone = ?').get(phone);
    created = true;
  }
  res.status(created ? 201 : 200).json({ ...toMember(row), created });
};

exports.list = (req, res) => res.json(db.prepare('SELECT * FROM loyalty_members ORDER BY id DESC LIMIT 1000').all().map(toMember));

exports.setBirthday = (req, res) => {
  const month = v.oneOf(req.body && req.body.birthdayMonth, 'Birthday month', MONTHS);
  const info = db.prepare('UPDATE loyalty_members SET birthday_month = ? WHERE id = ?').run(month, Number(req.params.id) || 0);
  if (!info.changes) throw new HttpError(404, 'Member not found.');
  res.json(toMember(db.prepare('SELECT * FROM loyalty_members WHERE id = ?').get(Number(req.params.id))));
};

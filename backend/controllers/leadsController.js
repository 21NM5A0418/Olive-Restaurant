'use strict';
const { db } = require('../database');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');

const toLead = (r) => ({ id: r.phone, name: r.name, phone: r.phone, consent: !!r.consent, offerCode: r.offer_code, source: r.source, createdAtMs: r.created_at_ms, createdAtStr: r.created_at_str });

exports.create = (req, res) => {
  const b = req.body || {};
  const name = v.text(b.name, 'Name', { min: 2, max: 60 });
  const phone = v.phone(b.phone, 'Mobile number');
  if (!v.bool(b.consent)) throw new HttpError(400, 'Please accept the offer terms to continue.');
  if (db.prepare('SELECT 1 FROM marketing_leads WHERE phone = ?').get(phone)) {
    throw new HttpError(409, 'This phone number has already claimed the welcome offer! Show code OLIVE15 at our counter.');
  }
  const now = Date.now();
  db.prepare('INSERT INTO marketing_leads (phone, name, consent, offer_code, source, created_at_ms, created_at_str) VALUES (?,?,?,?,?,?,?)')
    .run(phone, name, 1, 'OLIVE15', 'Website Discount Popup', now, new Date(now).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
  res.status(201).json(toLead(db.prepare('SELECT * FROM marketing_leads WHERE phone = ?').get(phone)));
};

exports.list = (req, res) => res.json(db.prepare('SELECT * FROM marketing_leads ORDER BY created_at_ms DESC LIMIT 2000').all().map(toLead));

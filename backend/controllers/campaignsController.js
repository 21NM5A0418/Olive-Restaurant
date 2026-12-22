'use strict';
const { db } = require('../database');
const v = require('../middleware/validate');

const toCampaign = (r) => ({ id: String(r.id), ...JSON.parse(r.data), createdAtMs: r.created_at_ms });

exports.list = (req, res) => res.json(db.prepare('SELECT * FROM festival_campaigns ORDER BY created_at_ms DESC LIMIT 200').all().map(toCampaign));

exports.create = (req, res) => {
  const b = req.body || {};
  const data = { festival: v.text(b.festival, 'Festival', { max: 60 }), message: v.text(b.message, 'Message', { max: 1000 }), createdAtStr: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) };
  const info = db.prepare('INSERT INTO festival_campaigns (data, created_at_ms) VALUES (?, ?)').run(JSON.stringify(data), Date.now());
  res.status(201).json(toCampaign(db.prepare('SELECT * FROM festival_campaigns WHERE id = ?').get(info.lastInsertRowid)));
};

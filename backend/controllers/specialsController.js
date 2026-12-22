'use strict';
const crypto = require('crypto');
const { db } = require('../database');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');
const { isAdmin } = require('../middleware/auth');

const toSpecial = (r) => ({ id: r.id, title: r.title, description: r.description, originalPrice: r.original_price, specialPrice: r.special_price, tag: r.tag, image: r.image, active: !!r.active });

function parse(body, current) {
  const has = (k) => body[k] !== undefined;
  const c = current || {};
  return {
    title: has('title') || !current ? v.text(body.title, 'Title', { max: 120 }) : c.title,
    description: has('description') ? v.text(body.description, 'Description', { max: 500, required: false }) : (c.description || ''),
    originalPrice: has('originalPrice') ? v.price(body.originalPrice || 0, 'Original price') : (c.originalPrice || 0),
    specialPrice: has('specialPrice') || !current ? v.price(body.specialPrice, 'Offer price') : c.specialPrice,
    tag: has('tag') ? v.text(body.tag, 'Tag', { max: 60, required: false }) : (c.tag || ''),
    image: has('image') ? v.url(body.image, 'Image link') : (c.image || ''),
    active: has('active') ? v.bool(body.active) : (current ? c.active : true),
  };
}

// Admins see inactive specials too; the public site only gets active ones.
exports.list = (req, res) => {
  const rows = db.prepare(`SELECT * FROM todays_specials ${isAdmin(req) ? '' : 'WHERE active = 1'} ORDER BY created_at_ms, rowid`).all();
  res.json(rows.map(toSpecial));
};

exports.create = (req, res) => {
  const d = parse(req.body || {}, null);
  const id = 'sp' + crypto.randomBytes(5).toString('hex');
  db.prepare('INSERT INTO todays_specials (id, title, description, original_price, special_price, tag, image, active, created_at_ms) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, d.title, d.description, d.originalPrice, d.specialPrice, d.tag, d.image, d.active ? 1 : 0, Date.now());
  res.status(201).json(toSpecial(db.prepare('SELECT * FROM todays_specials WHERE id = ?').get(id)));
};

exports.update = (req, res) => {
  const row = db.prepare('SELECT * FROM todays_specials WHERE id = ?').get(req.params.id);
  if (!row) throw new HttpError(404, 'Special not found.');
  const d = parse(req.body || {}, toSpecial(row));
  db.prepare('UPDATE todays_specials SET title=?, description=?, original_price=?, special_price=?, tag=?, image=?, active=? WHERE id=?')
    .run(d.title, d.description, d.originalPrice, d.specialPrice, d.tag, d.image, d.active ? 1 : 0, row.id);
  res.json(toSpecial(db.prepare('SELECT * FROM todays_specials WHERE id = ?').get(row.id)));
};

exports.remove = (req, res) => {
  const info = db.prepare('DELETE FROM todays_specials WHERE id = ?').run(req.params.id);
  if (!info.changes) throw new HttpError(404, 'Special not found.');
  res.json({ ok: true });
};

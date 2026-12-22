'use strict';
const crypto = require('crypto');
const { db } = require('../database');
const { HttpError } = require('../middleware/errors');
const v = require('../middleware/validate');

const CATEGORIES = ['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Starters', 'Main Course', 'Beverages', 'Desserts'];

const toDish = (r) => ({ id: r.id, name: r.name, category: r.category, price: r.price, isVeg: !!r.is_veg, description: r.description, image: r.image });

function parseDish(body, { partial = false, current = null } = {}) {
  const pick = (key, fn) => (body[key] !== undefined || !partial ? fn(body[key]) : undefined);
  const out = {
    name: pick('name', (x) => v.text(x, 'Dish name', { max: 120 })),
    category: pick('category', (x) => v.oneOf(x, 'Category', CATEGORIES)),
    price: pick('price', (x) => v.price(x, 'Price')),
    isVeg: pick('isVeg', (x) => v.bool(x)),
    description: pick('description', (x) => v.text(x, 'Description', { max: 500, required: false })),
    image: pick('image', (x) => v.url(x, 'Image link')),
  };
  if (current) for (const k of Object.keys(out)) if (out[k] === undefined) out[k] = current[k];
  return out;
}

exports.list = (req, res) => {
  const { category, veg, q } = req.query;
  let sql = 'SELECT * FROM menu_items';
  const where = []; const args = [];
  if (category) { where.push('category = ?'); args.push(String(category)); }
  if (veg === 'true' || veg === '1') where.push('is_veg = 1');
  if (q) { where.push('(name LIKE ? OR description LIKE ?)'); args.push(`%${String(q).slice(0, 60)}%`, `%${String(q).slice(0, 60)}%`); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY created_at_ms, rowid';
  res.json(db.prepare(sql).all(...args).map(toDish));
};

exports.get = (req, res) => {
  const row = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(req.params.id);
  if (!row) throw new HttpError(404, 'Dish not found.');
  res.json(toDish(row));
};

exports.create = (req, res) => {
  const d = parseDish(req.body || {});
  const id = 'm' + crypto.randomBytes(5).toString('hex');
  db.prepare('INSERT INTO menu_items (id, name, category, price, is_veg, description, image, created_at_ms) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, d.name, d.category, d.price, d.isVeg ? 1 : 0, d.description, d.image, Date.now());
  res.status(201).json(toDish(db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id)));
};

exports.update = (req, res) => {
  const row = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(req.params.id);
  if (!row) throw new HttpError(404, 'Dish not found.');
  const d = parseDish(req.body || {}, { partial: true, current: toDish(row) });
  db.prepare('UPDATE menu_items SET name=?, category=?, price=?, is_veg=?, description=?, image=? WHERE id=?')
    .run(d.name, d.category, d.price, d.isVeg ? 1 : 0, d.description, d.image, row.id);
  res.json(toDish(db.prepare('SELECT * FROM menu_items WHERE id = ?').get(row.id)));
};

exports.remove = (req, res) => {
  const info = db.prepare('DELETE FROM menu_items WHERE id = ?').run(req.params.id);
  if (!info.changes) throw new HttpError(404, 'Dish not found.');
  res.json({ ok: true });
};

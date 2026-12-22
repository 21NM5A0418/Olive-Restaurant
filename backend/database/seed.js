'use strict';
// Usage: npm run seed
// Inserts the sample menu, today's specials, default settings and the first admin account.
// It never overwrites data that already exists, so it is safe to run more than once.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const bcrypt = require('bcrypt');
const { db, getSetting, setSetting } = require('../database');
const business = require('../lib/business');
const data = require('./seed-data.json');

const now = Date.now();
const insertDish = db.prepare('INSERT OR IGNORE INTO menu_items (id, name, category, price, is_veg, description, image, created_at_ms) VALUES (?,?,?,?,?,?,?,?)');
const insertSpecial = db.prepare('INSERT OR IGNORE INTO todays_specials (id, title, description, original_price, special_price, tag, image, active, created_at_ms) VALUES (?,?,?,?,?,?,?,?,?)');

const tx = db.transaction(() => {
  data.menu.forEach((m, i) => insertDish.run(m.id, m.name, m.category, m.price, m.isVeg ? 1 : 0, m.description || '', m.image || '', now + i));
  data.specials.forEach((s, i) => insertSpecial.run(s.id, s.title, s.description || '', s.originalPrice || 0, s.specialPrice, s.tag || '', s.image || '', s.active === false ? 0 : 1, now + i));
  if (getSetting('openingHours') === null) setSetting('openingHours', data.openingHours);
  if (getSetting('googleRating') === null) setSetting('googleRating', '4.8');
  if (getSetting('googleReviewsCount') === null) setSetting('googleReviewsCount', 1200);
  if (getSetting('delivery') === null) setSetting('delivery', business.DEFAULT_DELIVERY);
});
tx();

(async () => {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email || password.length < 10) {
    console.log('Skipped admin account: set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 10 characters in .env, then run "npm run seed" again.');
  } else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    console.log('Admin account already exists:', email);
  } else {
    const hash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS) || 12);
    db.prepare('INSERT INTO users (email, password_hash, role, created_at_ms) VALUES (?,?,?,?)').run(email, hash, 'admin', Date.now());
    console.log('Created admin account:', email);
  }
  const c = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  console.log(`Seed complete: ${c('menu_items')} dishes, ${c('todays_specials')} specials, ${c('users')} admin user(s).`);
})();

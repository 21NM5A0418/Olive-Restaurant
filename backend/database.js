'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const dbFile = path.resolve(__dirname, process.env.DB_PATH || 'database/restaurant.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

/** Creates every table that does not exist yet (runs automatically when the server starts). */
function initSchema() {
  db.exec(fs.readFileSync(path.join(__dirname, 'database', 'schema.sql'), 'utf8'));
}
initSchema();

const getSetting = (key, fallback = null) => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
};
const setSetting = (key, value) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));

module.exports = { db, dbFile, initSchema, getSetting, setSetting };

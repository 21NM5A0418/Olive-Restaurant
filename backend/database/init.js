'use strict';
// Usage: npm run init-db            -> create missing tables
//        node database/init.js --reset -> delete restaurant.db and recreate it (DESTROYS ALL DATA)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');

const file = path.resolve(__dirname, '..', process.env.DB_PATH || 'database/restaurant.db');
if (process.argv.includes('--reset')) {
  for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(file + suffix); } catch { /* not there */ } }
  console.log('Removed', file);
}
const { dbFile } = require('../database');   // opening the database creates every table
console.log('Database ready:', dbFile);

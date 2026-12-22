'use strict';
// Small, dependency-free input validation. Every validator returns the cleaned value or throws HttpError(400).
const { HttpError } = require('./errors');

const bad = (msg) => { throw new HttpError(400, msg); };

const text = (v, label, { min = 0, max = 200, required = true } = {}) => {
  const s = (v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (!s && !required) return '';
  if (s.length < Math.max(1, min)) bad(`${label} is required${min > 1 ? ` (at least ${min} characters)` : ''}.`);
  if (s.length > max) bad(`${label} must be at most ${max} characters.`);
  return s;
};

const int = (v, label, { min = -Infinity, max = Infinity } = {}) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) bad(`${label} must be a whole number${Number.isFinite(min) ? ` between ${min} and ${max}` : ''}.`);
  return n;
};

const price = (v, label) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100000) bad(`${label} must be a number between 0 and 100000.`);
  return Math.round(n);
};

const phone = (v, label = 'Phone number') => {
  const digits = String(v == null ? '' : v).replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(digits)) bad(`${label} must be a valid 10-digit Indian mobile number.`);
  return digits;
};

const email = (v, label = 'Email') => {
  const s = text(v, label, { max: 120 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) bad(`${label} must be a valid email address.`);
  return s;
};

const oneOf = (v, label, list) => { if (!list.includes(v)) bad(`${label} must be one of: ${list.join(', ')}.`); return v; };

const bool = (v) => v === true || v === 'true' || v === 1 || v === '1';

const url = (v, label, { required = false } = {}) => {
  const s = text(v, label, { max: 500, required });
  if (!s) return '';
  if (!/^https?:\/\/[^\s]+$/i.test(s)) bad(`${label} must be an http(s) link.`);
  return s;
};

const date = (v, label = 'Date') => {
  const s = text(v, label, { max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z'))) bad(`${label} must be a valid date (YYYY-MM-DD).`);
  return s;
};

module.exports = { text, int, price, phone, email, oneOf, bool, url, date, bad };

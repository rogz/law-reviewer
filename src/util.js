const crypto = require('crypto');

class HttpError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
/** extra: more fields for the JSON answer (e.g. { waitSeconds }). */
const fail = (status, code, message, extra) => new HttpError(status, code, message, extra);

/** Readable random codes without look-alike characters (no 0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode(len) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return s;
}

/**
 * A code as typed on any keyboard → plain capital letters and numbers. Phone keyboards can type full-width letters
 * (５ＭＦＷ), letters of another alphabet that look the same (Cyrillic М, Greek Μ) or invisible spaces; this turns them
 * into the plain characters they look like. Dashes and other characters are kept (callers decide what to do with them).
 */
const LOOKALIKE = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', Ѕ: 'S', І: 'I', Ј: 'J', Ԛ: 'Q', Ԝ: 'W', Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X' };
function cleanCode(raw, max = 40) {
  const s = String(raw === undefined || raw === null ? '' : raw).normalize('NFKC').toUpperCase()
    .replace(/[\s\u00AD\u200B-\u200F\u2060\uFEFF]/g, '');
  return Array.from(s).map((c) => LOOKALIKE[c] || c).join('').slice(0, max);
}

const str = (v, max = 500) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const bool = (v, def) => (v === undefined || v === null || v === '' ? def : v === true || v === 'true' || v === 1 || v === '1');
const int = (v, def = 0, min = -Infinity, max = Infinity) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Wraps a CSV cell so Excel opens it safely (quotes, and no formula injection). */
function csvCell(v) {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** Minimal CSV parser (quotes, commas and newlines inside quotes). */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

// A picture sent by the page as a data: URL. Only real JPEG, PNG or WebP files (checked by their first bytes) up to maxKb.
const IMAGE_TYPES = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] };
function parseImage(dataUrl, maxKb) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw fail(400, 'IMAGE', 'Choose a picture (JPG, PNG or WebP).');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > maxKb * 1024) throw fail(400, 'TOO_BIG', 'That picture is too big. Choose a smaller one.');
  if (!IMAGE_TYPES[m[1]].every((x, k) => bytes[k] === x)) throw fail(400, 'IMAGE', 'That file is not a picture. Choose a JPG, PNG or WebP image.');
  return { mime: m[1], base64: bytes.toString('base64') };
}

module.exports = { HttpError, fail, randomCode, cleanCode, str, bool, int, isUuid, emailOk, sha256, toCsv, parseCsv, parseImage };

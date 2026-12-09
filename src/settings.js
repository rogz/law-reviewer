// Site settings, kept in the database and cached in memory (page views never wake the database).
const db = require('./db');

const DEFAULTS = {
  siteName: process.env.SITE_NAME || 'Law Reviewer',
  studentSignup: true,
  // AI providers, tried in this order; the next one is used when one fails or hits its free limit
  aiOrder: ['gemini', 'nvidia', 'groq', 'openrouter'],
  aiModels: {},          // provider → model name; empty = the default in src/ai.js
  aiConcurrency: 2,      // answers graded at the same time
};

let cache = null;

async function getSettings() {
  if (cache) return cache;
  const rows = await db.many('SELECT key, value FROM settings');
  const s = { ...DEFAULTS };
  for (const r of rows) if (r.key in DEFAULTS) s[r.key] = r.value;
  cache = s;
  return s;
}

async function saveSettings(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS)) continue;
    await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [k, JSON.stringify(v)]);
  }
  cache = null;
  return getSettings();
}

module.exports = { getSettings, saveSettings, DEFAULTS, clearCache: () => { cache = null; } };

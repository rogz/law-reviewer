// Site settings, kept in the database and cached in memory (page views never wake the database).
const db = require('./db');

const DEFAULTS = {
  siteName: process.env.SITE_NAME || 'Law Reviewer',
  studentSignup: true,
  requireCredits: true,  // students need a credit (1 per quiz try) or a day pass to start a quiz
  buyInfo: '',
  // Bigger quizzes cost more: 1 credit per this many questions or minutes, whichever comes to more (0 = don't count it)
  creditQuestions: 5,
  creditMinutes: 60,
  sebStrict: false,
  // Business details on the public policy pages (Terms, Privacy, Refunds, Pricing), which PayMongo asks for
  bizName: '',
  bizPhone: '',
  bizAddress: '',
  verifyEmail: false,    // new accounts must press the link in an email before they can sign in (needs SMTP_USER/SMTP_PASS)
  passesUpgraded: false, // set once the old "N-Day Pass" packages (N separate day passes) were turned into N-day passes
  storageLimitMb: 512,   // the database plan's size limit (Neon's free plan: 0.5 GB); the dashboard warns at 80%
  // Buying credits online with PayMongo (src/payments.js); needs PAYMONGO_SECRET_KEY on the server
  payOnline: false,
  packages: [
    { id: 'c1', name: '1 credit', credits: 1, dayPasses: 0, price: 50 },
    { id: 'c5', name: '5 credits', credits: 5, dayPasses: 0, price: 200 },
    { id: 'd1', name: '1 day pass (24 hours of quizzes)', credits: 0, dayPasses: 1, price: 100 },
  ],
  payMethods: ['qrph', 'gcash', 'paymaya', 'card'],      // Safe Exam Browser: accept it only with this site's exact settings (Config Key match)           // shown to students: how to buy credits or a day pass (e.g. GCash number and prices)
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

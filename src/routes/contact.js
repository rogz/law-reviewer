// The public Contact us form (/contact): anyone can send a message; admins read them in the quiz master Messages tab.
// The owner did not want their email shown on the site (Dec 2026), so this replaces a mailto link.
const express = require('express');
const db = require('../db');
const { fail, str, emailOk } = require('../util');

const router = express.Router();

// At most 5 messages per address per hour, so the form cannot be used to flood the list.
const sent = new Map();
const LIMIT = 5, WINDOW = 60 * 60000;

router.post('/', async (req, res) => {
  const b = req.body || {};
  // a hidden field people never see: robots that fill it in get a quiet "ok" and nothing is saved
  if (str(b.website, 200)) return res.json({ ok: true });
  const name = str(b.name, 120), email = str(b.email, 200).toLowerCase(), subject = str(b.subject, 150), message = str(b.message, 4000);
  if (!name || !subject || !message) throw fail(400, 'MISSING', 'Please fill in your name, email, subject and message.');
  if (!emailOk(email)) throw fail(400, 'EMAIL', 'Please enter a valid email address, so we can reply.');
  const key = req.ip || '', now = Date.now();
  const t = (sent.get(key) || []).filter((x) => now - x < WINDOW);
  if (t.length >= LIMIT) throw fail(429, 'TOO_MANY', 'You have sent several messages already. Please wait an hour, or wait for our reply.');
  t.push(now); sent.set(key, t);
  await db.query('INSERT INTO contact_messages (user_id, name, email, subject, message) VALUES ($1, $2, $3, $4, $5)',
    [req.user ? req.user.id : null, name, email, subject, message]);
  res.json({ ok: true });
});

module.exports = router;

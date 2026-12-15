// Email verification for new accounts (owner asked, Dec 2026). When Site settings "New accounts must verify their email" is on
// (and emails are set up, src/mailer.js), a student who signs up cannot sign in until they press the button in the email.
// Accounts made before, and accounts made by an admin, count as verified.
const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const { getSettings } = require('./settings');
const { sha256, fail } = require('./util');

const HOURS = 24;          // how long a link works
const PER_HOUR = 3;        // emails per account per hour

/** On only when the admin turned it on and the server can send emails. */
async function required() {
  return !!(await getSettings()).verifyEmail && mailer.configured();
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Makes a new link for the account and emails it. Throws TOO_MANY after PER_HOUR emails in an hour. */
async function sendLink(user, baseUrl) {
  const recent = (await db.one(`SELECT count(*)::int AS n FROM email_tokens WHERE user_id = $1 AND created_at > now() - interval '1 hour'`, [user.id])).n;
  if (recent >= PER_HOUR) throw fail(429, 'TOO_MANY', 'We already sent you several emails this hour. Check your spam or promotions folder, or try again later.');
  const token = crypto.randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO email_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`, [user.id, sha256(token), HOURS]);
  const s = await getSettings();
  const site = s.siteName || 'Law Reviewer';
  const link = `${baseUrl}/verify?t=${encodeURIComponent(token)}`;
  const first = String(user.name || '').split(/\s+/)[0];
  await mailer.send({
    to: user.email,
    subject: `Verify your email for ${site}`,
    text: `Hi ${first || 'there'},\n\nPlease verify your email to finish creating your ${site} account. Open this link:\n\n${link}\n\n`
      + `The link works for ${HOURS} hours. If you did not sign up, you can ignore this email.\n`,
    html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#111;line-height:1.5">
<div style="background:#750014;color:#fff;padding:16px 22px;font-size:18px;font-weight:bold">${esc(site)}</div>
<div style="padding:22px;border:1px solid #ddd;border-top:0">
<p style="margin-top:0">Hi ${esc(first || 'there')},</p>
<p>Please verify your email to finish creating your account.</p>
<p style="margin:26px 0"><a href="${esc(link)}" style="background:#750014;color:#fff;text-decoration:none;padding:12px 22px;font-weight:bold;display:inline-block">Verify my email</a></p>
<p style="font-size:13px;color:#555">The button works for ${HOURS} hours. If it does not open, copy this link into your browser:<br><span style="word-break:break-all">${esc(link)}</span></p>
<p style="font-size:13px;color:#555;margin-bottom:0">If you did not sign up, you can ignore this email.</p></div></div>`,
  });
}

/** Uses a link: marks the account verified and returns its id, or null when the link is wrong, used or expired. */
async function useLink(token) {
  if (!token || String(token).length > 200) return null;
  const row = await db.one(`UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(String(token))]);
  if (!row) return null;
  await db.query('UPDATE users SET email_verified = true WHERE id = $1', [row.user_id]);
  await db.query('DELETE FROM email_tokens WHERE user_id = $1 AND used_at IS NULL', [row.user_id]);
  return row.user_id;
}

module.exports = { required, sendLink, useLink, HOURS };

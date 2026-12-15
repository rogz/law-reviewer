// Links sent by email (src/mailer.js), kept hashed in email_tokens:
// - verify: email verification for new accounts (owner asked, Dec 2026). When Site settings "New accounts must verify their email"
//   is on, a student who signs up cannot sign in until they press the button. Accounts made before, and by an admin, count as verified.
// - reset: "Forgot your password?" (owner asked, Dec 2026): a link to choose a new password, for 1 hour.
const crypto = require('crypto');
const db = require('./db');
const mailer = require('./mailer');
const { getSettings } = require('./settings');
const { sha256, fail } = require('./util');

const HOURS = 24;          // how long a verify link works
const RESET_HOURS = 1;     // how long a reset link works
const PER_HOUR = 3;        // emails of one kind per account per hour

/** On only when the admin turned it on and the server can send emails. */
async function required() {
  return !!(await getSettings()).verifyEmail && mailer.configured();
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A new one-use link for the account (purpose verify | reset); throws TOO_MANY after PER_HOUR in an hour. Returns the token. */
async function newToken(userId, purpose, hours) {
  const recent = (await db.one(`SELECT count(*)::int AS n FROM email_tokens WHERE user_id = $1 AND purpose = $2 AND created_at > now() - interval '1 hour'`, [userId, purpose])).n;
  if (recent >= PER_HOUR) throw fail(429, 'TOO_MANY', 'We already sent you several emails this hour. Check your spam or promotions folder, or try again later.');
  const token = crypto.randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO email_tokens (user_id, token_hash, purpose, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`, [userId, sha256(token), purpose, hours]);
  return token;
}

/** The email in the site's look, with one big button. */
function emailHtml(site, first, lines, button, link, note) {
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#111;line-height:1.5">
<div style="background:#750014;color:#fff;padding:16px 22px;font-size:18px;font-weight:bold">${esc(site)}</div>
<div style="padding:22px;border:1px solid #ddd;border-top:0">
<p style="margin-top:0">Hi ${esc(first || 'there')},</p>
${lines.map((l) => `<p>${esc(l)}</p>`).join('')}
<p style="margin:26px 0"><a href="${esc(link)}" style="background:#750014;color:#fff;text-decoration:none;padding:12px 22px;font-weight:bold;display:inline-block">${esc(button)}</a></p>
<p style="font-size:13px;color:#555">${esc(note)} If the button does not open, copy this link into your browser:<br><span style="word-break:break-all">${esc(link)}</span></p>
<p style="font-size:13px;color:#555;margin-bottom:0">If you did not ask for this, you can ignore this email.</p></div></div>`;
}

/** Makes a new verify link for the account and emails it. */
async function sendLink(user, baseUrl) {
  const token = await newToken(user.id, 'verify', HOURS);
  const site = (await getSettings()).siteName || 'Law Reviewer';
  const link = `${baseUrl}/verify?t=${encodeURIComponent(token)}`;
  const first = String(user.name || '').split(/\s+/)[0];
  await mailer.send({
    to: user.email,
    subject: `Verify your email for ${site}`,
    text: `Hi ${first || 'there'},\n\nPlease verify your email to finish creating your ${site} account. Open this link:\n\n${link}\n\n`
      + `The link works for ${HOURS} hours. If you did not sign up, you can ignore this email.\n`,
    html: emailHtml(site, first, ['Please verify your email to finish creating your account.'], 'Verify my email', link, `The button works for ${HOURS} hours.`),
  });
}

/** Emails a link to choose a new password. */
async function sendReset(user, baseUrl) {
  const token = await newToken(user.id, 'reset', RESET_HOURS);
  const site = (await getSettings()).siteName || 'Law Reviewer';
  const link = `${baseUrl}/reset?t=${encodeURIComponent(token)}`;
  const first = String(user.name || '').split(/\s+/)[0];
  await mailer.send({
    to: user.email,
    subject: `Reset your ${site} password`,
    text: `Hi ${first || 'there'},\n\nSomeone (hopefully you) asked to reset the password of your ${site} account. Open this link to choose a new one:\n\n${link}\n\n`
      + `The link works for 1 hour and only once. If you did not ask for this, ignore this email: your password stays the same.\n`,
    html: emailHtml(site, first, [`Someone (hopefully you) asked to reset the password of your ${site} account.`, 'Press the button to choose a new one.'],
      'Reset my password', link, 'The button works for 1 hour and only once. Your password stays the same until you choose a new one.'),
  });
}

/** Uses a verify link: marks the account verified and returns its id, or null when the link is wrong, used or expired. */
async function useLink(token) {
  if (!token || String(token).length > 200) return null;
  const row = await db.one(`UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = 'verify' AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(String(token))]);
  if (!row) return null;
  await db.query('UPDATE users SET email_verified = true WHERE id = $1', [row.user_id]);
  await db.query(`DELETE FROM email_tokens WHERE user_id = $1 AND purpose = 'verify' AND used_at IS NULL`, [row.user_id]);
  return row.user_id;
}

/** Is this reset link still good? (the page checks before showing the form) */
async function resetValid(token) {
  if (!token || String(token).length > 200) return false;
  return !!(await db.one(`SELECT 1 FROM email_tokens WHERE token_hash = $1 AND purpose = 'reset' AND used_at IS NULL AND expires_at > now()`, [sha256(String(token))]));
}

/** Uses a reset link: returns the account id, or null when the link is wrong, used or expired. */
async function useReset(token) {
  if (!token || String(token).length > 200) return null;
  const row = await db.one(`UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = 'reset' AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(String(token))]);
  if (!row) return null;
  await db.query(`DELETE FROM email_tokens WHERE user_id = $1 AND purpose = 'reset' AND used_at IS NULL`, [row.user_id]);
  return row.user_id;
}

module.exports = { required, sendLink, sendReset, useLink, useReset, resetValid, HOURS, RESET_HOURS };

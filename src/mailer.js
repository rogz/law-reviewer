// Sending emails (account verification). Owner's choice (Dec 2026): a Gmail account made for the site, with an app password.
// Set in ~/law-reviewer/.env on the server (never in the repository):
//   SMTP_USER  the Gmail address the emails come from, e.g. lawreviewer.site@gmail.com
//   SMTP_PASS  its 16-letter app password (Google Account → Security → 2-Step Verification → App passwords)
// Optional: SMTP_HOST (default smtp.gmail.com), SMTP_PORT (465), MAIL_FROM_NAME (default: the site name).
// MAIL_FAKE=1 (tests, local runs): nothing is sent; emails are kept in `outbox`.
const nodemailer = require('nodemailer');
const { getSettings } = require('./settings');

const outbox = [];
let transport = null, transportKey = '';

const fake = () => process.env.MAIL_FAKE === '1';
const configured = () => fake() || !!(process.env.SMTP_USER && process.env.SMTP_PASS);
/** The address emails come from (shown to admins only). */
const fromAddress = () => (fake() ? 'site@example.test' : process.env.SMTP_USER || '');

function getTransport() {
  const key = [process.env.SMTP_HOST, process.env.SMTP_PORT, process.env.SMTP_USER, process.env.SMTP_PASS].join('|');
  if (transport && key === transportKey) return transport;
  const port = Number(process.env.SMTP_PORT) || 465;
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: String(process.env.SMTP_PASS || '').replace(/\s+/g, '') }, // Google shows the app password in groups of 4
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
  });
  transportKey = key;
  return transport;
}

/** Sends one email. Throws MAIL_FAILED with a plain message when the email service refuses. */
async function send({ to, subject, text, html }) {
  if (!configured()) { const e = new Error('Emails are not set up on the server yet.'); e.code = 'NO_MAIL'; throw e; }
  const s = await getSettings();
  const name = (process.env.MAIL_FROM_NAME || s.siteName || 'Law Reviewer').replace(/["<>]/g, '');
  if (fake()) { outbox.push({ to, subject, text, html, from: name }); return; }
  try {
    await getTransport().sendMail({ from: { name, address: process.env.SMTP_USER }, to, subject, text, html });
  } catch (err) {
    console.error('Email not sent:', err.code || '', err.response || err.message);
    const e = new Error(err.responseCode === 535 || err.code === 'EAUTH'
      ? 'Gmail refused the sign-in: check SMTP_USER and the app password (SMTP_PASS) on the server.'
      : 'The email could not be sent right now. Please try again in a few minutes.');
    e.code = 'MAIL_FAILED';
    throw e;
  }
}

module.exports = { send, configured, fromAddress, outbox };

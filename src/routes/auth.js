// Sign up, sign in, sign out, profile and password.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const { getSettings } = require('../settings');
const verify = require('../verify');
const seb = require('../seb');
const { fail, str, emailOk, parseImage, isUuid } = require('../util');

const router = express.Router();
const secure = (req) => req.secure || req.get('x-forwarded-proto') === 'https';

router.get('/me', async (req, res) => {
  const s = await getSettings();
  res.json({ ok: true, user: auth.publicUser(req.user), site: { name: s.siteName, studentSignup: !!s.studentSignup, canResetByEmail: require('../mailer').configured() } });
});

// The courses offered, for the home page (names only)
router.get('/courses', async (req, res) => {
  const rows = await db.many('SELECT name FROM courses WHERE NOT archived AND listed ORDER BY name');
  res.json({ ok: true, courses: rows.map((r) => r.name) });
});

router.post('/register', async (req, res) => {
  const s = await getSettings();
  if (!s.studentSignup) throw fail(403, 'CLOSED', 'Sign-up is closed. Ask your quiz master for an account.');
  const b = req.body || {};
  const email = str(b.email, 200).toLowerCase();
  const name = str(b.name, 120);
  if (!name) throw fail(400, 'NAME', 'Please enter your name.');
  if (!emailOk(email)) throw fail(400, 'EMAIL', 'Please enter a valid email address.');
  const problem = auth.passwordProblem(b.password);
  if (problem) throw fail(400, 'PASSWORD', problem);
  const mustVerify = await verify.required();
  const old = await db.one('SELECT id, email_verified FROM users WHERE email = $1', [email]);
  // signing up again before verifying: the details are updated and a new email is sent
  if (old && (old.email_verified || !mustVerify)) throw fail(409, 'EXISTS', 'An account with this email already exists. Sign in instead.');
  const hash = await auth.hashPassword(b.password);
  const u = old
    ? await db.one(`UPDATE users SET password_hash = $2, name = $3 WHERE id = $1 RETURNING id`, [old.id, hash, name])
    : await db.one(`INSERT INTO users (email, password_hash, name, role, school, student_no, email_verified) VALUES ($1, $2, $3, 'student', $4, $5, $6) RETURNING id`,
      [email, hash, name, str(b.school, 160), str(b.studentNo, 60), !mustVerify]);
  if (!mustVerify) await auth.startSession(res, u.id, secure(req));
  // a join code typed on the sign-up form: join that course right away
  if (b.joinCode) {
    const c = await db.one('SELECT id FROM courses WHERE join_code = $1 AND NOT archived', [str(b.joinCode, 20).toUpperCase()]);
    if (c) await db.query('INSERT INTO enrollments (course_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.id, u.id]);
  }
  if (mustVerify) {
    let mailError = null;
    try { await verify.sendLink({ id: u.id, email, name }, seb.baseUrl(req)); } catch (e) { mailError = e.message; }
    return res.json({ ok: true, verify: true, email, mailError });
  }
  res.json({ ok: true, user: auth.publicUser(await db.one('SELECT * FROM users WHERE id = $1', [u.id])) });
});

// Send the verify email again (from the sign-in page). Says the same whatever the email, so it does not reveal who has an account.
const resent = new Map();
router.post('/resend-verify', async (req, res) => {
  const email = str((req.body || {}).email, 200).toLowerCase();
  const key = req.ip || '', now = Date.now();
  const t = (resent.get(key) || []).filter((x) => now - x < 3600e3);
  if (t.length >= 10) throw fail(429, 'TOO_MANY', 'Too many tries. Please wait an hour.');
  t.push(now); resent.set(key, t);
  const u = emailOk(email) && await db.one('SELECT id, email, name, email_verified FROM users WHERE email = $1', [email]);
  if (u && !u.email_verified) await verify.sendLink(u, seb.baseUrl(req));
  res.json({ ok: true });
});

router.post('/login', async (req, res) => {
  const b = req.body || {};
  const email = str(b.email, 200).toLowerCase();
  const key = email + '|' + (req.ip || '');
  if (auth.tooManyTries(key)) throw fail(429, 'TOO_MANY', 'Too many tries. Wait 15 minutes and try again.');
  const u = await db.one('SELECT * FROM users WHERE email = $1', [email]);
  if (!u || !(await auth.checkPassword(b.password || '', u.password_hash))) {
    auth.noteFailedTry(key);
    throw fail(401, 'WRONG', 'Wrong email or password.');
  }
  if (u.disabled) throw fail(403, 'DISABLED', 'This account is turned off. Ask your quiz master.');
  if (!u.email_verified) throw fail(403, 'NOT_VERIFIED', `Please verify your email first: open the email we sent to ${u.email} and press Verify my email.`);
  auth.clearTries(email);
  await auth.startSession(res, u.id, secure(req));
  res.json({ ok: true, user: auth.publicUser(u) });
});

router.post('/logout', async (req, res) => {
  await auth.endSession(req, res);
  res.json({ ok: true });
});

router.post('/profile', auth.requireUser, async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 120);
  if (!name) throw fail(400, 'NAME', 'Please enter your name.');
  await db.query('UPDATE users SET name = $2, school = $3, student_no = $4, nickname = $5 WHERE id = $1',
    [req.user.id, name, str(b.school, 160), str(b.studentNo, 60), str(b.nickname, 40)]);
  res.json({ ok: true, user: auth.publicUser(await db.one('SELECT * FROM users WHERE id = $1', [req.user.id])) });
});

// Profile photo. The page shrinks it to a small square JPEG first; here we only accept real JPEG, PNG or WebP images up to 300 KB.
router.post('/avatar', auth.requireUser, async (req, res) => {
  const b = req.body || {};
  if (b.remove) {
    await db.query('DELETE FROM avatars WHERE user_id = $1', [req.user.id]);
    await db.query('UPDATE users SET avatar_at = NULL WHERE id = $1', [req.user.id]);
    return res.json({ ok: true, avatarUrl: '' });
  }
  const img = parseImage(b.image, 300);
  await db.query(`INSERT INTO avatars (user_id, mime, image) VALUES ($1, $2, $3)
    ON CONFLICT (user_id) DO UPDATE SET mime = EXCLUDED.mime, image = EXCLUDED.image`, [req.user.id, img.mime, img.base64]);
  const u = await db.one('UPDATE users SET avatar_at = now() WHERE id = $1 RETURNING id, avatar_at', [req.user.id]);
  res.json({ ok: true, avatarUrl: auth.avatarUrl(u) });
});

// Anyone signed in can see a photo (it shows next to names). The address changes with each new photo, so it can be cached.
// Course pictures: seen by anyone signed in (Browse courses). Same caching as photos.
router.get('/course-image/:id', auth.requireUser, async (req, res) => {
  const a = isUuid(req.params.id) ? await db.one('SELECT mime, image FROM course_images WHERE course_id = $1', [req.params.id]) : null;
  if (!a) throw fail(404, 'NOT_FOUND', 'No picture.');
  res.set('Cache-Control', 'private, max-age=604800, immutable').set('X-Content-Type-Options', 'nosniff').type(a.mime).send(Buffer.from(a.image, 'base64'));
});

router.get('/avatar/:id', auth.requireUser, async (req, res) => {
  const ok = /^[0-9a-f-]{36}$/i.test(req.params.id);
  const a = ok ? await db.one('SELECT mime, image FROM avatars WHERE user_id = $1', [req.params.id]) : null;
  if (!a) throw fail(404, 'NOT_FOUND', 'No photo.');
  res.set('Cache-Control', 'private, max-age=604800, immutable').set('X-Content-Type-Options', 'nosniff').type(a.mime).send(Buffer.from(a.image, 'base64'));
});

// Forgot your password? Emails a link to choose a new one. Says the same whatever the email, so it does not reveal who has an account.
const forgot = new Map();
router.post('/forgot', async (req, res) => {
  if (!require('../mailer').configured()) throw fail(400, 'NO_MAIL', 'Password reset by email is not available yet. Ask your quiz master to reset your password.');
  const email = str((req.body || {}).email, 200).toLowerCase();
  if (!emailOk(email)) throw fail(400, 'EMAIL', 'Please enter the email address of your account.');
  const key = req.ip || '', now = Date.now();
  const t = (forgot.get(key) || []).filter((x) => now - x < 3600e3);
  if (t.length >= 10) throw fail(429, 'TOO_MANY', 'Too many tries. Please wait an hour.');
  t.push(now); forgot.set(key, t);
  const u = await db.one('SELECT id, email, name, disabled FROM users WHERE email = $1', [email]);
  if (u && !u.disabled) {
    try { await verify.sendReset(u, seb.baseUrl(req)); }
    catch (e) { if (e.code !== 'TOO_MANY') throw e; } // too many: stay quiet, the earlier emails still work
  }
  res.json({ ok: true });
});

// The new password from the link in the email. Signs the person in and signs out their other devices.
router.post('/reset', async (req, res) => {
  const b = req.body || {};
  const problem = auth.passwordProblem(b.password);
  if (problem) throw fail(400, 'PASSWORD', problem);
  const userId = await verify.useReset(String(b.token || ''));
  if (!userId) throw fail(400, 'LINK', 'This link does not work any more (it lasts 1 hour and works once). Ask for a new one from the sign-in page.');
  await db.query('UPDATE users SET password_hash = $2, must_change_password = false, email_verified = true WHERE id = $1', [userId, await auth.hashPassword(b.password)]);
  await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  const u = await db.one('SELECT * FROM users WHERE id = $1', [userId]);
  auth.clearTries(u.email);
  if (u.disabled) return res.json({ ok: true, disabled: true });
  await auth.startSession(res, u.id, secure(req));
  res.json({ ok: true, user: auth.publicUser(u) });
});

router.post('/password', auth.requireUser, async (req, res) => {
  const b = req.body || {};
  if (!req.user.must_change_password && !(await auth.checkPassword(b.current || '', req.user.password_hash))) throw fail(400, 'WRONG', 'Your current password is not right.');
  const problem = auth.passwordProblem(b.password);
  if (problem) throw fail(400, 'PASSWORD', problem);
  await db.query('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [req.user.id, await auth.hashPassword(b.password)]);
  res.json({ ok: true });
});

module.exports = router;

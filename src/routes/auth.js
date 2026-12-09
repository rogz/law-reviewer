// Sign up, sign in, sign out, profile and password.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const { getSettings } = require('../settings');
const { fail, str, emailOk } = require('../util');

const router = express.Router();
const secure = (req) => req.secure || req.get('x-forwarded-proto') === 'https';

router.get('/me', async (req, res) => {
  const s = await getSettings();
  res.json({ ok: true, user: auth.publicUser(req.user), site: { name: s.siteName, studentSignup: !!s.studentSignup } });
});

// The courses offered, for the home page (names only)
router.get('/courses', async (req, res) => {
  const rows = await db.many('SELECT name FROM courses WHERE NOT archived ORDER BY name');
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
  if (await db.one('SELECT 1 FROM users WHERE email = $1', [email])) throw fail(409, 'EXISTS', 'An account with this email already exists. Sign in instead.');
  const u = await db.one(`INSERT INTO users (email, password_hash, name, role, school, student_no) VALUES ($1, $2, $3, 'student', $4, $5) RETURNING id`,
    [email, await auth.hashPassword(b.password), name, str(b.school, 160), str(b.studentNo, 60)]);
  await auth.startSession(res, u.id, secure(req));
  // a join code typed on the sign-up form: join that course right away
  if (b.joinCode) {
    const c = await db.one('SELECT id FROM courses WHERE join_code = $1 AND NOT archived', [str(b.joinCode, 20).toUpperCase()]);
    if (c) await db.query('INSERT INTO enrollments (course_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.id, u.id]);
  }
  res.json({ ok: true, user: auth.publicUser(await db.one('SELECT * FROM users WHERE id = $1', [u.id])) });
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
  await db.query('UPDATE users SET name = $2, school = $3, student_no = $4 WHERE id = $1', [req.user.id, name, str(b.school, 160), str(b.studentNo, 60)]);
  res.json({ ok: true });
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

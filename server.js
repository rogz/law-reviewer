// Law Reviewer website — start with `npm start`.
// Settings come from environment variables (see README):
//   DATABASE_URL   PostgreSQL connection (leave empty to use the built-in database in ./data)
//   ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME   the site owner's account (created on first start)
//   GEMINI_API_KEY, NVIDIA_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY   free AI keys (at least one)
//   PORT           web port (default 3000)
//   HOST           address to listen on (default: all; 127.0.0.1 when behind nginx)
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('./src/db');
const auth = require('./src/auth');
const legal = require('./src/legal');
const seb = require('./src/seb');
const { HttpError } = require('./src/util');
const { getSettings } = require('./src/settings');

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('X-Frame-Options', 'DENY');
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use((req, res, next) => { require('./src/worker').touch(); next(); }); // the site is in use (see worker.js)

  // Asked by the deploy script on the server itself: wait while students are taking a quiz. Not reachable from outside.
  app.get('/deploy-check', async (req, res, next) => {
    try {
      const ip = req.socket.remoteAddress || '';
      if (req.get('X-Forwarded-For') || !/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(ip)) return res.status(404).json({ ok: false });
      const active = (await db.one(`SELECT count(*)::int AS n FROM attempts WHERE status = 'IN_PROGRESS' AND last_seen > now() - interval '10 minutes'`)).n;
      res.json({ ok: true, paused: false, busy: active > 0, activeAttempts: active });
    } catch (e) { next(e); }
  });

  // API
  const api = express.Router();
  api.use(auth.loadUser);
  api.use(express.json({ limit: '1mb' }));
  api.use(auth.sameSiteOnly);
  // Safe Exam Browser's JavaScript API key (SEB for Mac/iPad may not send the key header): remembered like the header
  api.post('/seb-key', (req, res) => {
    const b = req.body || {};
    const quizId = String(b.quizId || '').toLowerCase();
    if (!/^([0-9a-f-]{36}|check)$/.test(quizId)) return res.json({ ok: true, level: null });
    let level = seb.checkJs(req, quizId, b.url, b.configKey);
    if (level === 'detected' && seb.fromCookie(req, quizId) === 'verified') level = 'verified';
    if (level) seb.rememberLevel(req, res, quizId, level);
    res.json({ ok: true, level });
  });
  api.use('/contact', require('./src/routes/contact'));
  api.use('/auth', require('./src/routes/auth'));
  api.use('/student', require('./src/routes/student'));
  api.use('/master', require('./src/routes/master'));
  api.use((req, res, next) => next(new HttpError(404, 'NOT_FOUND', 'Not found.')));
  app.use('/api', api);

  // Pages
  const pub = path.join(__dirname, 'public');
  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const page = (file) => async (req, res, next) => {
    try {
      const html = await fs.promises.readFile(path.join(pub, file), 'utf8');
      let name = 'Law Reviewer';
      try { name = (await getSettings()).siteName || name; } catch (e) { /* database not ready: use the default */ }
      res.set('Cache-Control', 'no-cache').type('html').send(html.replace(/\{site\}/g, escHtml(name)));
    } catch (e) { next(e); }
  };
  const home = (u) => (u.role === 'student' ? '/student' : '/master');
  app.get(['/', '/index.html'], auth.loadUser, (req, res, next) => {
    if (!req.user) return next();
    const nx = String(req.query.next || '');
    res.redirect(302, nx.startsWith('/') && !nx.startsWith('//') ? nx : home(req.user));
  }, page('index.html'));
  app.get('/student', page('student.html'));
  app.get('/master', page('master.html'));
  app.get('/quiz', (req, res, next) => {
    const id = String(req.query.id || '').toLowerCase();
    if (/^[0-9a-f-]{36}$/.test(id)) seb.rememberPage(req, res, id);
    next();
  }, page('quiz.html'));
  // Safe Exam Browser: the settings file for a quiz (or the test page), a test page, and the page SEB quits on
  app.get('/seb/:file', (req, res) => {
    const m = /^([0-9a-f-]{36}|check)\.seb$/i.exec(req.params.file);
    if (!m) return res.status(404).type('text').send('Not found');
    res.set('Cache-Control', 'no-store').type('application/seb').set('Content-Disposition', 'attachment; filename="quiz.seb"')
      .send(seb.plist(seb.settings(seb.baseUrl(req), m[1].toLowerCase())));
  });
  app.get('/seb-check', (req, res) => {
    const level = seb.rememberPage(req, res, 'check');
    const msg = level === 'verified' ? '✓ Safe Exam Browser works on this computer, with this site\'s settings. You are ready for your quizzes.'
      : level === 'detected' ? '✓ Safe Exam Browser works on this computer (its settings could not be fully checked; tell your quiz master if a quiz refuses to start).'
      : seb.isSebAgent(req.get('user-agent')) ? 'Safe Exam Browser is open, checking…' : 'This page is not open in Safe Exam Browser.';
    res.set('Cache-Control', 'no-store').type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Safe Exam Browser check</title>
<link rel="stylesheet" href="/assets/theme.css"></head><body><main class="wrap" style="max-width:640px"><div class="panel"><div class="hd"><h2>Safe Exam Browser check</h2></div>
<div class="bd"><p id="msg" style="font-size:17px">${msg}</p><p><a class="btn" href="/seb-quit">Quit Safe Exam Browser</a></p></div></div></main>
<script src="/assets/seb-js.js"></script><script>${level ? '' : `sebJsKey('check').then(function (l) { if (l) document.getElementById('msg').textContent = l === 'verified' ? '✓ Safe Exam Browser works on this computer, with this site\\'s settings. You are ready for your quizzes.' : '✓ Safe Exam Browser works on this computer (its settings could not be fully checked).'; });`}</script></body></html>`);
  });
  app.get('/seb-quit', (req, res) => res.type('html').send('<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Done</title><body style="font:16px Helvetica,Arial,sans-serif;padding:40px;text-align:center"><p>You can close Safe Exam Browser now.</p></body>'));
  // The link in the verify email: marks the account verified and signs the student in
  app.get('/verify', async (req, res, next) => {
    try {
      const userId = await require('./src/verify').useLink(String(req.query.t || ''));
      if (userId) {
        await auth.startSession(res, userId, req.secure || req.get('x-forwarded-proto') === 'https');
        return res.redirect(302, '/student?verified=1');
      }
      res.status(400).set('Cache-Control', 'no-store').type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Link not valid</title>
<link rel="stylesheet" href="/assets/theme.css"></head><body><main class="wrap" style="max-width:560px;padding-top:40px"><div class="panel"><div class="hd"><h2>This link does not work any more</h2></div>
<div class="bd"><p>It may have expired (links work for 24 hours) or been used already. If your email is already verified, just sign in.
Otherwise, try to sign in and press <b>Send the email again</b>.</p><p><a class="btn primary" href="/#signin">Go to sign in</a></p></div></div></main></body></html>`);
    } catch (e) { next(e); }
  });
  // The link in the "Reset your password" email: a small page to choose a new password
  app.get('/reset', async (req, res, next) => {
    try {
      const t = String(req.query.t || '');
      const good = /^[\w-]{20,100}$/.test(t) && await require('./src/verify').resetValid(t);
      const site = escHtml((await getSettings()).siteName || 'Law Reviewer');
      res.status(good ? 200 : 400).set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Choose a new password · ${site}</title><link rel="stylesheet" href="/assets/theme.css"></head><body><main class="wrap" style="max-width:520px;padding-top:40px">
<div class="panel"><div class="hd"><h2>${good ? 'Choose a new password' : 'This link does not work any more'}</h2></div><div class="bd">
${good ? `<form id="rf"><div class="field"><label for="p1">New password</label><input type="password" id="p1" autocomplete="new-password" required minlength="8"><div class="hint">At least 8 characters.</div></div>
<div class="field"><label for="p2">Type it again</label><input type="password" id="p2" autocomplete="new-password" required></div>
<p class="note bad" id="err" hidden></p><button class="btn primary" style="width:100%">Save my new password</button></form>
<script>
(function () {
  var f = document.getElementById('rf'), err = document.getElementById('err');
  f.onsubmit = function (e) {
    e.preventDefault();
    var a = document.getElementById('p1').value, b = document.getElementById('p2').value;
    if (a !== b) { err.hidden = false; err.textContent = 'The two passwords are not the same.'; return; }
    f.querySelector('button').disabled = true;
    fetch('/api/auth/reset', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ token: ${JSON.stringify(t)}, password: a }) })
      .then(function (r) { return r.json(); }).then(function (r) {
        if (r.ok && r.user) { location.href = r.user.role === 'student' ? '/student?reset=1' : '/master'; return; }
        if (r.ok) { location.href = '/#signin'; return; }
        err.hidden = false; err.textContent = r.error || 'Something went wrong. Please try again.'; f.querySelector('button').disabled = false;
      }).catch(function () { err.hidden = false; err.textContent = 'Check your internet connection and try again.'; f.querySelector('button').disabled = false; });
  };
})();
</script>` : `<p>Reset links work for 1 hour and only once. Go back to sign in, press <b>Forgot your password?</b> and ask for a new link.</p><p><a class="btn primary" href="/#signin">Go to sign in</a></p>`}
</div></div></main></body></html>`);
    } catch (e) { next(e); }
  });
  app.get('/result', page('result.html'));
  // Public policy pages (PayMongo asks for them): business details and prices come from Site settings
  for (const [route] of legal.PAGES) {
    app.get(route, auth.loadUser, async (req, res, next) => {
      try { res.set('Cache-Control', 'no-cache').type('html').send(await legal.render(route.slice(1), req.user)); } catch (e) { next(e); }
    });
  }
  app.use(express.static(pub, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

  // Errors → JSON for the API, plain text otherwise
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || (err.type === 'entity.too.large' ? 413 : err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500 && !err.code) console.error(err);
    const message = status >= 500 && !err.code ? 'Something went wrong on the server. Please try again.' :
      err.type === 'entity.too.large' ? 'That is too large to upload.' : err.message;
    if (req.originalUrl.startsWith('/api')) return res.status(status).json({ ...(err.extra || {}), ok: false, code: err.code || 'ERROR', error: message });
    res.status(status).type('text').send(message);
  });
  return app;
}

/** Creates or promotes the site owner's account from ADMIN_EMAIL / ADMIN_PASSWORD. */
async function ensureAdmin() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!email) return;
  const existing = await db.one('SELECT id, role FROM users WHERE email = $1', [email]);
  if (existing) {
    if (existing.role !== 'admin') await db.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [existing.id]);
    return;
  }
  if (!process.env.ADMIN_PASSWORD) { console.warn('ADMIN_EMAIL is set but ADMIN_PASSWORD is not: no admin account created.'); return; }
  await db.query(`INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'admin')`,
    [email, await auth.hashPassword(process.env.ADMIN_PASSWORD), process.env.ADMIN_NAME || 'Quiz Master']);
  console.log('Admin account created for ' + email);
}

/** Reads KEY=value lines from .env when the variables are not set already (handy on your own computer). */
function loadDotEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

let listening = false;

/**
 * The database cannot be reached (e.g. Neon's monthly free compute is used up): instead of nginx's "502 Bad Gateway",
 * answer every page with a short "back soon" message, and try the database again every 5 minutes. When it answers,
 * stop, so systemd starts the full site again. /healthz still says ok, so a deploy does not roll back because of it.
 */
function restingMode(err) {
  const http = require('http');
  const port = Number(process.env.PORT || 3000);
  const name = process.env.SITE_NAME || 'Law Reviewer';
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}: back soon</title><style>body{font-family:Helvetica,Arial,sans-serif;margin:0;color:#111}header{background:#750014;color:#fff;padding:18px 24px;font-weight:700;font-size:20px}
main{max-width:620px;margin:48px auto;padding:0 24px;line-height:1.55}h1{font-size:28px;margin:0 0 12px}</style></head>
<body><header>${name}</header><main><h1>We'll be back soon</h1><p>The site is taking a short break. Please try again later.</p>
<p>Your account, results and the answers you already handed in are safe.</p></main></body></html>`;
  http.createServer((req, res) => {
    if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true,"resting":true}'); }
    if (req.url.startsWith('/api/')) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '300' });
      return res.end(JSON.stringify({ ok: false, code: 'RESTING', error: 'The site is taking a short break. Please try again later.' }));
    }
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '300', 'Cache-Control': 'no-store' });
    res.end(page);
  }).listen(port, process.env.HOST || undefined, () => console.log(`Database not reachable (${err.message}). Showing the "back soon" page on port ${port}; trying again every 5 minutes.`));
  setInterval(async () => {
    if (await dbAnswers()) {
      console.log('The database answers again: restarting the site.');
      process.exit(0); // systemd (Restart=always) starts the full site
    }
  }, 5 * 60 * 1000);
}

/** Whether the PostgreSQL database answers a simple query (own connection, closed after). */
async function dbAnswers() {
  const { Client } = require('pg');
  const url = process.env.DATABASE_URL;
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 15000,
    ssl: /sslmode=disable|localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } });
  try { await c.connect(); await c.query('SELECT 1'); return true; } catch (e) { return false; } finally { c.end().catch(() => {}); }
}

async function main() {
  loadDotEnv();
  if (process.env.AI_FAKE === '1') require('./src/fake-ai').install();
  await db.connect();
  await ensureAdmin();
  await require('./src/payments').upgradeDayPassPackages();
  await db.query('DELETE FROM sessions WHERE expires_at < now()');
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || undefined;
  listening = true;
  createApp().listen(port, host, () => console.log(`Law Reviewer running on http://${host || 'localhost'}:${port} (database: ${db.kind})`));
  await require('./src/worker').start();
  require('./src/payments').start();
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    if (listening || !process.env.DATABASE_URL) process.exit(1);
    // only when the database itself is the problem; any other error stops, so a bad update is rolled back
    dbAnswers().then((up) => (up ? process.exit(1) : restingMode(e)));
  });
}

module.exports = { createApp, ensureAdmin };

// Makes the student guide PDF: "How to use Law Reviewer", from signing up to reading your grade, in the site's look,
// with real screenshots (made-up demo data, stand-in AI). Written simply, for anyone.
// Run with: node tools/student-guide.js [out.pdf]   (Playwright's Chromium; uses a throw-away in-memory database)
process.env.ADMIN_EMAIL = 'admin@demo.local';
process.env.ADMIN_PASSWORD = 'admin-demo-pass-1';
['GEMINI_API_KEY', 'NVIDIA_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'PAYMONGO_SECRET_KEY'].forEach((k) => { delete process.env[k]; });
const os = require('os'), path = require('path'), fs = require('fs');
const { chromium, request } = require('playwright');
const db = require('../src/db');
const ai = require('../src/ai');
const auth = require('../src/auth');
const worker = require('../src/worker');
const { createApp, ensureAdmin } = require('../server');
const { Q } = require('./teaser-demo');

const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'Law-Reviewer-Student-Guide.pdf'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-'));
const PASS = 'demo-pass-2027';

// the stand-in AI: the rubrics and grades written for the demo
ai.setMock(async (messages) => {
  const sys = messages[0].content, user = messages[1].content;
  const q = Q.find((x) => user.includes(x.question.slice(0, 40))) || Q[0];
  if (sys.includes('preparing a grading rubric')) return q.rubric;
  const ids = [...user.matchAll(/^(K\d+) \[/gm)].map((m) => m[1]);
  return { key_points: ids.map((id, i) => ({ id, credit: q.judged[i][0], evidence: q.judged[i][1], comment: q.judged[i][2] })),
    alac: { answer: 'Answered directly.', basis: 'Correct law cited.', application: 'Applied to the facts.', conclusion: 'Clear conclusion.' },
    strengths: q.strengths, improvements: q.improvements, feedback: q.feedback, alternative_answer: false, confidence: 0.92 };
});
const focusFix = () => { try { document.hasFocus = () => true; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); } catch (e) { /* */ } };

(async () => {
  await db.connect({ databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();

  // ── demo data ──
  const hash = await auth.hashPassword(PASS);
  await db.one(`INSERT INTO users (email, password_hash, name, role) VALUES ('atty.reyes@demo.law', $1, 'Atty. Lea Reyes', 'admin') RETURNING id`, [hash]);
  const r = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'X-Requested-With': 'fetch' } });
  await r.post('/api/auth/login', { data: { email: 'atty.reyes@demo.law', password: PASS } });
  const m = { post: async (u, b) => (await r.post('/api' + u, { data: b || {} })).json(), get: async (u) => (await r.get('/api' + u)).json() };
  const mk = async (name, description) => { await m.post('/master/courses', { name, description }); return (await m.get('/master/courses')).courses.find((c) => c.name === name); };
  const pil = await mk('Private International Law', 'Bar review in conflict of laws: nationality, marriage and divorce, contracts, torts and succession with foreign elements. Essay questions with guided answers, in ALAC form.');
  const com = await mk('Commercial Law', 'Negotiable instruments, insurance, transportation, corporations and banking: bar essay drills with guided answers.');
  await mk('Remedial Law', 'Civil procedure, evidence, special proceedings and criminal procedure. Timed essay quizzes in the style of the bar exam.');
  const esc = (s) => '"' + s.replace(/"/g, '""') + '"';
  const csv = 'QuestionID,Topic,Question,GuidedAnswer,Points\n' + Q.map((q) => [q.code, q.topic, esc(q.question), esc(q.guided), 10].join(',')).join('\n');
  await m.post(`/master/courses/${pil.id}/import`, { csv, save: true });
  for (const q of (await m.get(`/master/courses/${pil.id}/questions`)).questions) await m.post(`/master/questions/${q.id}/rubric`, { rubric: Q.find((x) => x.code === q.qcode).rubric, approve: true, verified: true });
  const quiz = await m.post('/master/quizzes', { courseId: pil.id, title: 'Conflict of Laws: Quiz 1', drawCount: 2, timeLimitMin: 60, focusWarnings: 2, focusAction: 'submit', blockCopyPaste: true, requireSeb: true, published: true });
  await m.post('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, creditQuestions: 5, creditMinutes: 60,
    buyInfo: 'Send the payment by GCash to your quiz master, then message them the reference number.' });

  // ── screenshots ──
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(focusFix);
  await ctx.addInitScript(() => { const s = document.createElement('style'); s.textContent = '.__hl{outline:4px solid #f2b33d!important;outline-offset:3px!important;box-shadow:0 0 0 9px rgba(242,179,61,.28)!important;border-radius:4px}'; const add = () => (document.head || document.documentElement).appendChild(s); if (document.documentElement) add(); else document.addEventListener('DOMContentLoaded', add); });
  let page = await ctx.newPage();
  global.__page = page;
  page.on('pageerror', (e) => console.error('page error: ' + e.message));
  page.on('dialog', (d) => d.accept());
  const SH = {};
  const hl = (sel) => page.locator(sel).first().evaluate((e) => e.classList.add('__hl'));
  const unhl = () => page.evaluate(() => document.querySelectorAll('.__hl').forEach((e) => e.classList.remove('__hl')));
  const snap = async (name, sel, opts = {}) => {
    await page.waitForTimeout(350);
    const file = path.join(TMP, name + '.png');
    if (sel) await page.locator(sel).first().screenshot({ path: file });
    else await page.screenshot({ path: file, clip: opts.clip });
    SH[name] = name + '.png';
  };

  // 1. the website
  await page.goto(BASE + '/');
  await page.waitForSelector('#tabIn');
  await snap('home', null, { clip: { x: 0, y: 0, width: 1280, height: 640 } });
  // 2. sign up
  await page.click('#tabUp');
  await page.fill('#upName', 'Miguel Santos'); await page.fill('#upEmail', 'miguel.santos@email.com'); await page.fill('#upPw', 'mysecret123');
  await hl('#formUp button');
  await snap('signup', '.auth');
  await unhl();
  await page.click('#formUp button');
  await page.waitForURL(/\/student/); await page.waitForSelector('#tab-quizzes');
  await snap('welcome', null, { clip: { x: 0, y: 0, width: 1280, height: 560 } });
  // 3. join with a code
  await page.goto(BASE + '/student#courses'); await page.waitForSelector('#joinForm');
  await page.fill('#joinCode', pil.joinCode);
  await hl('#joinForm button');
  await snap('joincode', '#tab-courses .panel');
  await unhl();
  await page.click('#joinForm button');
  await page.waitForTimeout(800);
  // 4. or browse and ask to join
  await page.goto(BASE + '/student#browse'); await page.reload(); await page.waitForSelector('#tab-browse .course-card');
  await hl('#tab-browse .course-card:has-text("Commercial Law") button:has-text("Ask to join")');
  await snap('browse', '#tab-browse');
  await unhl();
  await page.locator('#tab-browse .course-card:has-text("Commercial Law") button:has-text("Ask to join")').click();
  await page.waitForSelector('#reqMsg');
  await page.fill('#reqMsg', 'Hello! I am a 4th year law student from Section B.');
  await hl('.dialog .ft button:has-text("Send request")');
  await snap('askjoin', '.dialog');
  await page.click('.dialog .ft button:has-text("Send request")');
  await page.waitForTimeout(600);
  // 5. credits (the quiz master adds 3)
  const sid = (await db.one(`SELECT id FROM users WHERE email = 'miguel.santos@email.com'`)).id;
  await m.post('/master/users/' + sid + '/credits', { credits: 3, note: 'GCash' });
  await page.goto(BASE + '/student#quizzes'); await page.reload(); await page.waitForSelector('#wallet');
  await snap('credits', '#wallet');
  await hl('#tab-quizzes .card:has-text("Conflict of Laws") a.btn');
  await snap('quizcard', '#tab-quizzes .panel:has-text("Private International Law")');
  await unhl();
  // 6. start the quiz
  await page.locator('#tab-quizzes .card:has-text("Conflict of Laws") a.btn').click();
  await page.waitForSelector('#screen-rules:not([hidden])');
  // 6b. Safe Exam Browser: outside it, the quiz page shows how to open it
  await page.waitForSelector('#sebBox:not([hidden])');
  await hl('#sebOpen');
  await snap('sebbox', '#sebBox');
  await unhl();
  // ... then carry on in a browser that says it is Safe Exam Browser (user agent + key header, accepted as "detected")
  const quizUrl = page.url();
  const state = await ctx.storageState();
  const sebCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, storageState: state,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 SEB/3.7',
    extraHTTPHeaders: { 'X-SafeExamBrowser-ConfigKeyHash': 'a'.repeat(64) } });
  await sebCtx.addInitScript(() => { const s = document.createElement('style'); s.textContent = '.__hl{outline:4px solid #f2b33d!important;outline-offset:3px!important;box-shadow:0 0 0 9px rgba(242,179,61,.28)!important;border-radius:4px}'; const add = () => (document.head || document.documentElement).appendChild(s); if (document.documentElement) add(); else document.addEventListener('DOMContentLoaded', add); });
  page = await sebCtx.newPage();
  global.__page = page;
  page.on('pageerror', (e) => console.error('page error: ' + e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(quizUrl);
  await page.waitForSelector('#screen-rules:not([hidden])');
  await page.waitForSelector('#ruleSeb:not([hidden])');
  await page.check('#agree');
  await hl('#startBtn');
  await snap('rules', '#screen-rules .panel');
  await unhl();
  await page.click('#startBtn');
  await page.waitForSelector('#screen-quiz:not([hidden])');
  // 7. write
  const text = await page.textContent('#qText');
  const q1 = Q.find((x) => text.includes(x.question.slice(0, 40)));
  await page.locator('#essay').fill(q1.answer); await page.locator('#essay').dispatchEvent('input');
  await page.waitForTimeout(11000);
  await snap('quiz', null, { clip: { x: 0, y: 0, width: 1280, height: 820 } });
  await page.click('#nextBtn');
  const q2 = Q.find((x) => x !== q1);
  await page.locator('#essay').fill(q2.answer); await page.locator('#essay').dispatchEvent('input');
  await page.waitForTimeout(600);
  // 8. hand in
  await page.click('#submitBtn');
  await page.waitForSelector('.dialog .ft button:has-text("Hand in")');
  await hl('.dialog .ft button:has-text("Hand in")');
  await snap('handin', '.dialog[role=dialog]');
  await page.click('.dialog .ft button:has-text("Hand in")');
  await page.waitForSelector('#screen-done:not([hidden])');
  await worker.drain();
  await hl('#doneQuit');
  await snap('done', '#screen-done .panel');
  // 9. the grade
  await page.goto(BASE + '/student#results'); await page.reload(); await page.waitForSelector('#tab-results table');
  await hl('#tab-results a.btn, #tab-results [href^="/result"]');
  await snap('results', '#tab-results .panel');
  await unhl();
  const href = await page.locator('#tab-results [href^="/result"]').first().getAttribute('href');
  await page.goto(BASE + href); await page.waitForSelector('.big-score');
  await snap('score', 'main .panel');
  const mar = '.panel[id^=ans-]:has(h3:has-text("Marriage"))';
  await snap('alac', mar + ' .alac');
  await snap('kp', mar + ' ul.kp');
  await snap('feedback', mar + ' .grid2');
  await hl(mar + ' [data-flag]');
  await snap('flag', mar + ' [data-flag]', {});
  await page.locator(mar + ' [data-flag]').evaluate((e) => e.closest('div').parentElement.scrollIntoView());
  const flagBox = await page.locator(mar + ' details').first().evaluate((e) => { const r = e.getBoundingClientRect(); return { y: r.top + scrollY }; });
  await page.locator(mar + ' details summary').click();
  await page.waitForTimeout(300);
  await snap('guided', mar + ' details');
  void flagBox;

  // ── the document ──
  fs.copyFileSync(path.join(__dirname, '..', 'public', 'assets', 'logo.svg'), path.join(TMP, 'logo.svg'));
  fs.writeFileSync(path.join(TMP, 'guide.html'), guideHtml(SH, quiz));
  const doc = await (await browser.newContext()).newPage();
  await doc.goto('file://' + path.join(TMP, 'guide.html'));
  await doc.evaluate(() => document.fonts.ready);
  await doc.pdf({ path: OUT, format: 'A4', printBackground: true, margin: { top: '0', bottom: '0', left: '0', right: '0' } });
  console.log('guide: ' + OUT);
  await browser.close(); server.close();
  process.exit(0);
})().catch(async (e) => { console.error(e); if (global.__page) await global.__page.screenshot({ path: path.join(TMP, 'failed.png') }).then(() => console.error('screenshot: ' + path.join(TMP, 'failed.png'))).catch(() => {}); process.exit(1); });

function guideHtml(S) {
  const img = (n, cls = '') => `<figure class="${cls}"><img src="${S[n]}"></figure>`;
  const step = (n, title, body) => `<section class="step"><div class="num">${n}</div><div class="sbody"><h2>${title}</h2>${body}</div></section>`;
  const tip = (t, kind = '') => `<div class="tip ${kind}"><b>${kind === 'warn' ? 'Remember' : 'Tip'}</b> ${t}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Helvetica Neue', Helvetica, Inter, Arial, sans-serif; color: #000; font-size: 15px; line-height: 1.5; }
  .page { width: 210mm; height: 297mm; position: relative; overflow: hidden; page-break-after: always; padding: 20mm 18mm 18mm; }
  .page:last-child { page-break-after: auto; }
  .band { position: absolute; left: 0; right: 0; top: 0; height: 9mm; background: #750014; color: #fff; display: flex; align-items: center; justify-content: space-between; padding: 0 18mm; font-size: 11px; font-weight: 700; letter-spacing: .4px; }
  .band img { height: 5.5mm; vertical-align: middle; margin-right: 6px; }
  .foot { position: absolute; left: 18mm; right: 18mm; bottom: 9mm; display: flex; justify-content: space-between; font-size: 10.5px; color: #5c5c5c; border-top: 1px solid #000; padding-top: 6px; }
  .cover { background: #750014; color: #fff; padding: 0; }
  .cover .in { position: absolute; inset: 0; padding: 32mm 20mm; display: flex; flex-direction: column; }
  .cover .logo { width: 30mm; height: 30mm; border: 3px solid #fff; display: grid; place-items: center; }
  .cover .logo img { width: 20mm; }
  .cover .kicker { margin-top: 22mm; font-size: 14px; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; color: #f2b33d; }
  .cover h1 { font-size: 64px; line-height: 1.02; margin: 6mm 0 0; letter-spacing: -1.5px; }
  .cover .lede { font-size: 20px; margin-top: 10mm; max-width: 140mm; line-height: 1.45; }
  .cover .map { margin-top: auto; border-top: 2px solid #fff; padding-top: 8mm; display: grid; grid-template-columns: repeat(4, 1fr); gap: 6mm; }
  .cover .map div b { display: block; font-size: 34px; line-height: 1; color: #f2b33d; }
  .cover .map div span { font-size: 14px; font-weight: 600; }
  .cover .url { margin-top: 8mm; font-size: 15px; }
  h1.h { font-size: 34px; margin: 0 0 2mm; letter-spacing: -.5px; border-bottom: 3px solid #000; padding-bottom: 3mm; }
  .intro { font-size: 16px; margin: 3mm 0 6mm; color: #222; }
  .step { display: grid; grid-template-columns: 13mm 1fr; gap: 5mm; margin-bottom: 7mm; }
  .num { width: 13mm; height: 13mm; background: #750014; color: #fff; font-weight: 800; font-size: 22px; display: grid; place-items: center; }
  .step h2 { margin: 1mm 0 2mm; font-size: 21px; letter-spacing: -.2px; }
  .step p { margin: 0 0 2.5mm; font-size: 15px; }
  .step ol, .step ul { margin: 0 0 3mm; padding-left: 5mm; } .step li { margin-bottom: 1.4mm; }
  figure { margin: 2mm 0 3mm; border: 1px solid #d9d9d9; box-shadow: 0 2px 10px rgba(0,0,0,.08); background: #fff; }
  figure img { display: block; width: 100%; }
  figure.half { width: 70%; } figure.small { width: 52%; } figure.xs { width: 44%; }
  .tip { border-left: 4px solid #750014; background: #f4f4f4; padding: 3mm 4mm; margin: 2mm 0 3mm; font-size: 14px; }
  .tip b { color: #750014; margin-right: 4px; }
  .tip.warn { border-color: #e3122c; background: #fdecea; } .tip.warn b { color: #c0392b; }
  .hl { background: #fff1d1; padding: 0 3px; font-weight: 700; border: 1px solid #f2b33d; }
  .btnlike { display: inline-block; background: #750014; color: #fff; font-weight: 700; font-size: 13px; padding: 1px 7px; }
  .alac { display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; margin: 3mm 0; }
  .alac div { border: 2px solid #000; padding: 3mm 4mm; }
  .alac b { display: block; font-size: 26px; color: #750014; line-height: 1; }
  .alac span { font-size: 13.5px; }
  .keys { display: grid; grid-template-columns: auto 1fr; gap: 1.5mm 4mm; margin: 2mm 0 3mm; align-items: center; font-size: 14.5px; }
  .keys i { font-style: normal; font-weight: 800; width: 7mm; height: 7mm; display: grid; place-items: center; color: #fff; }
  .words { display: grid; grid-template-columns: 38mm 1fr; gap: 3mm 6mm; font-size: 15px; margin-top: 4mm; }
  .words dt { font-weight: 800; color: #750014; } .words dd { margin: 0; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 6mm; align-items: start; }
  </style></head><body>
  ${page0()}
  ${pageN(1, `
    <h1 class="h">Let's get started</h1>
    <p class="intro">This guide shows you how to use Law Reviewer, one step at a time. Follow the pictures. The <span class="hl">yellow box</span> in each picture shows you where to click.</p>
    ${step(1, 'Open the website', `<p>Open your web browser (like Chrome or Safari) and type this address:</p>
      <p style="font-size:20px;font-weight:800;color:#750014;margin:2mm 0 3mm">review.abnjworks.com</p>
      ${img('home', 'half')}`)}
    ${step(2, 'Make your account', `<ol><li>Click <b>Create account</b>.</li><li>Type your <b>full name</b>, your <b>email</b> and a <b>password</b> (at least 8 letters or numbers). Keep your password somewhere safe!</li>
      <li>Have a join code? Type it in the last box. No code? Leave it empty.</li><li>Click <span class="btnlike">Create account</span>.</li></ol>
      ${img('signup', 'xs')}
      `)}
  `)}
  ${pageN(2, `
    ${step(3, 'Welcome! This is your home page', `<p>After you sign up, you see <b>My quizzes</b>. On the left side there is a menu:</p>
      <ul><li><b>My quizzes</b>: the quizzes you can take.</li><li><b>My results</b>: your scores.</li><li><b>My courses</b>: the courses you joined.</li><li><b>Browse courses</b>: all the courses you can join.</li></ul>
      ${img('welcome')}`)}
    ${step(4, 'Join a course with a code', `<p>Your quiz master gives you a <b>join code</b>, like a secret password for the class.</p>
      <ol><li>Click <b>My courses</b>.</li><li>Type the code in the box.</li><li>Click <span class="btnlike">Join course</span>. You're in!</li></ol>
      ${img('joincode')}`)}
  `)}
  ${pageN(3, `
    ${step(5, 'No code? Ask to join', `<ol><li>Click <b>Browse courses</b>. You see all the courses.</li><li>Find the course you want. Click <span class="btnlike">Ask to join</span>.</li></ol>
      ${img('browse')}
      <ol start="3"><li>You can write a short note to your quiz master, like your school or section.</li><li>Click <span class="btnlike">Send request</span>.</li></ol>
      ${img('askjoin', 'half')}
      ${tip('Now wait for your quiz master to say yes. When they do, the course shows up in <b>My quizzes</b>.')}`)}
  `)}
  ${pageN(4, `
    ${step(6, 'Get credits', `<p>To take a quiz, you need <b>credits</b>. Think of a credit like a <b>ticket</b> for one quiz.</p>
      ${img('credits')}
      <ul><li><b>Short quiz</b> (up to 5 questions or 1 hour) = <b>1 credit</b>.</li><li><b>Longer quiz</b> (10 questions or 2 hours) = <b>2 credits</b>, and so on.</li>
      <li>A <b>day pass</b> lets you take as many quizzes as you want for 24 hours.</li></ul>
      <p>Each quiz shows how many credits it needs. To get credits, ask your quiz master. When online payment is on, you can also click <span class="btnlike">Buy credits</span> and pay with GCash, Maya or a card.</p>
      ${img('quizcard', 'half')}`)}
  `)}
  ${pageN(5, `
    ${step(7, 'Open the quiz in Safe Exam Browser', `<p>Most quizzes must be taken in <b>Safe Exam Browser</b>. It is a free app that locks your computer while you take the quiz, so you can't open other apps or websites. This keeps the quiz fair for everyone.</p>
      <p><b>Before quiz day</b> (do this only once):</p>
      <ol><li>On the quiz page, click <b>safeexambrowser.org</b>. Download Safe Exam Browser and install it.</li>
      <li>Click <b>Test it</b>. If Safe Exam Browser opens and says it works, you're ready!</li></ol>
      <p><b>On quiz day:</b></p>
      <ol start="3"><li>Go to <b>My quizzes</b> and click <span class="btnlike">Start</span> on the quiz.</li><li>Click <span class="btnlike">Open in Safe Exam Browser</span>. If your computer asks, say <b>Open</b> or <b>Allow</b>.</li>
      <li>Safe Exam Browser opens the quiz on the whole screen. Sign in again there with your email and password.</li></ol>
      ${img('sebbox')}
      ${tip('Use a <b>computer</b> (Windows or Mac) or an <b>iPad</b>. Phones, Android tablets and Chromebooks cannot run Safe Exam Browser.', 'warn')}`)}
  `)}
  ${pageN(6, `
    ${step(8, 'Start a quiz', `<ol><li>In Safe Exam Browser, you see the quiz rules. It says <b>You are in Safe Exam Browser</b>.</li><li><b>Read the rules.</b> They tell you how much time you have and what not to do.</li>
      <li>Tick the box that says you read the rules.</li><li>Click <span class="btnlike">Start quiz</span>. The clock starts now!</li></ol>
      ${img('rules', 'half')}
      ${tip('<b>Stay on the quiz page.</b> In Safe Exam Browser, other apps are locked until you hand in. That is normal! If a quiz does not use Safe Exam Browser, do not open other tabs or apps: each time you leave, you get a warning, and too many warnings hand in your quiz by itself.', 'warn')}`)}
  `)}
  ${pageN(7, `
    ${step(9, 'Write your answers', `<p>Read the question. Then type your answer in the big box. The clock at the top shows how much time is left.</p>
      ${img('quiz')}
      <p>Write your answer in <b>ALAC</b> form. It's easy:</p>
      <div class="alac"><div><b>A</b><span><b>Answer.</b> Say your answer first: "Yes" or "No".</span></div><div><b>L</b><span><b>Legal basis.</b> Name the law that says so.</span></div>
        <div><b>A</b><span><b>Application.</b> Connect the law to the story in the question.</span></div><div><b>C</b><span><b>Conclusion.</b> Say your answer again, in one sentence.</span></div></div>
      ${tip('Your answers are saved by themselves while you type. If your computer turns off, just open the quiz again. Your answers will still be there (but the clock keeps going).')}`)}
  `)}
  ${pageN(8, `
    ${step(10, 'Hand in your quiz', `<ol><li>Use the numbers at the top, or <b>Next</b>, to go to the other questions.</li><li>When you're done, click <span class="btnlike">Hand in quiz</span>.</li>
      <li>The site asks if you're sure. Click <span class="btnlike">Hand in</span>.</li><li>Click <b>Quit Safe Exam Browser</b> to unlock your computer.</li></ol>
      <div class="two">${img('handin')}${img('done')}</div>
      ${tip('After you hand in, you cannot change your answers anymore. So check them first!')}`)}
    ${step(11, 'See your grade', `<p>Grading takes about a minute. Then click <b>My results</b> and <span class="btnlike">View</span> (or click <b>See my result</b> right after you hand in).</p>
      ${img('results')}`)}
  `)}
  ${pageN(9, `
    <h1 class="h">Reading your grade</h1>
    <p class="intro">Your result page tells you how you did and how to do better next time.</p>
    ${step('A', 'Your score', `<p>The big number on the right is your score. Below it you see the points for each question.</p>${img('score', 'small')}`)}
    ${step('B', 'Your ALAC bars', `<p>Each bar shows how well you did in one part of ALAC. A full green bar means that part was great!</p>${img('alac')}`)}
    ${step('C', 'Key points', `<p>These are the important things the guided answer says. Next to each one you see:</p>
      <div class="keys"><i style="background:#2e8540">✓</i><span><b>made</b>: you said it. Great!</span><i style="background:#c38b00">½</i><span><b>partly made</b>: you said some of it.</span><i style="background:#c0392b">✕</i><span><b>missing</b>: you forgot it. Learn this one!</span></div>
      ${img('kp')}`)}
  `)}
  ${pageN(10, `
    ${step('D', 'What you did well, and how to get better', `<p>Read these tips. Then click <b>Show the guided answer</b> to see the model answer. Compare it with yours.</p>${img('feedback')}${img('guided')}`)}
    ${step('E', 'Think the grade is wrong?', `<p>Click <b>Ask my quiz master to check this grade</b> and say why. Your quiz master will look at it.</p>`)}
    <h1 class="h" style="margin-top:8mm">Words to know</h1>
    <dl class="words">
      <dt>Quiz master</dt><dd>Your teacher. They make the courses and quizzes and check your grades.</dd>
      <dt>Course</dt><dd>A subject, like Private International Law. You join it with a code or by asking.</dd>
      <dt>Credit</dt><dd>A ticket for one quiz. Bigger quizzes need more credits.</dd>
      <dt>Day pass</dt><dd>Take as many quizzes as you want for 24 hours.</dd>
      <dt>Guided answer</dt><dd>The model answer your quiz master wrote. Your answer is graded against it.</dd>
      <dt>Safe Exam Browser</dt><dd>A free app that locks your computer during a quiz, so no one can cheat.</dd>
      <dt>ALAC</dt><dd>Answer, Legal basis, Application, Conclusion: the way to write a bar essay.</dd>
    </dl>
    ${tip('Taking a quiz again? You can pick <b>New questions</b> (ones you have not seen yet) or <b>Same questions as my last try</b> to practice them again. Keep practicing!')}
  `)}
  </body></html>`;
  function page0() {
    return `<div class="page cover"><div class="in"><div class="logo"><img src="logo.svg"></div>
      <div class="kicker">Student guide</div><h1>How to use<br>Law Reviewer</h1>
      <div class="lede">Practice bar essays and get graded in minutes. This guide shows you how, step by step: from making your account to reading your grade.</div>
      <div class="map"><div><b>1</b><span>Sign up</span></div><div><b>2</b><span>Join a course</span></div><div><b>3</b><span>Take a quiz</span></div><div><b>4</b><span>See your grade</span></div></div>
      <div class="url">review.abnjworks.com</div></div></div>`;
  }
  function pageN(n, inner) {
    return `<div class="page"><div class="band"><span><img src="logo.svg">LAW REVIEWER</span><span>STUDENT GUIDE</span></div>${inner}
      <div class="foot"><span>review.abnjworks.com</span><span>Page ${n + 1}</span></div></div>`;
  }
}

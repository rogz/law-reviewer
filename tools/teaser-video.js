// Makes the teaser video, in the style of the Exam Wizard teaser: a moving maroon background, a headline with points on the
// left, the real page in a browser frame on the right, section cards, and original background music.
//   1. sets up made-up demo data in a throw-away in-memory database (stand-in AI, no keys needed)
//   2. takes sharp screenshots of the real pages (quiz master and student)
//   3. draws every frame of the animation in a browser page (1920 × 1080, 30 fps)
//   4. makes the music (tools/teaser-music.py, numpy) and puts it together with ffmpeg
// Output: public/assets/teaser.mp4 + teaser.webp (for the home page), and with --hq a 1080p copy (path printed).
// Run with: node tools/teaser-video.js [--hq]   (needs ffmpeg, python3 with numpy, Playwright's Chromium)
// Re-make it when the pages change. Every name in it is made up; the questions are written for the demo (tools/teaser-demo.js).
process.env.ADMIN_EMAIL = 'admin@demo.local';
process.env.ADMIN_PASSWORD = 'admin-demo-pass-1';
['GEMINI_API_KEY', 'NVIDIA_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY'].forEach((k) => { delete process.env[k]; });
process.env.PAYMONGO_SECRET_KEY = 'sk_live_demo_only'; // shows the Buy credits page as it looks when live (no payment is made)
const os = require('os'), path = require('path'), fs = require('fs'), { execFileSync, spawn } = require('child_process');
const { chromium, request } = require('playwright');
const db = require('../src/db');
const ai = require('../src/ai');
const auth = require('../src/auth');
const worker = require('../src/worker');
const { createApp, ensureAdmin } = require('../server');
const { Q, MORE } = require('./teaser-demo');

const HQ = process.argv.includes('--hq');
const OUT = path.join(__dirname, '..', 'public', 'assets');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'teaser-'));
const PASS = 'demo-pass-2027';
const FPS = 30, VW = 1920, VH = 1080;
const BPM = 96, BAR = 240 / BPM; // 2.5 s: scene changes land on the music's bars

// ── the stand-in AI ──
const sentences = (s) => s.split(/(?<=\.)\s+(?=[A-Z])/).map((x) => x.trim()).filter(Boolean);
const genericRubric = (guided) => {
  const ss = sentences(guided.replace(/\n+/g, ' ')), cut = (x) => x.length > 110 ? x.slice(0, 107).replace(/\s+\S*$/, '') + '…' : x;
  const parts = [['answer', ss[0], 20], ['basis', ss[1], 35], ['application', ss[ss.length - 2], 25], ['conclusion', ss[ss.length - 1], 20]];
  return { conclusion: cut(ss[0]), alternatives: [], notes: '', key_points: parts.map(([part, s, w]) => ({ part, point: cut(s), weight: w })) };
};
const allQ = [...Q.map((q) => ({ code: q.code, topic: q.topic, question: q.question, guided: q.guided, full: q })),
  ...MORE.map(([code, topic, question, guided]) => ({ code, topic, question, guided }))];
const findQ = (text) => allQ.find((x) => text.includes(x.question.slice(0, 40))) || allQ[0];
ai.setMock(async (messages) => {
  const sys = messages[0].content, user = messages[1].content;
  const q = findQ(user);
  if (sys.includes('preparing a grading rubric')) return q.full ? q.full.rubric : genericRubric(q.guided);
  const ids = [...user.matchAll(/^(K\d+) \[[^\]]*\]: (.*)$/gm)];
  const answer = ((/<student_answer>\n([\s\S]*)\n<\/student_answer>/.exec(user) || [])[1] || '');
  if (q.full && answer.trim() === q.full.answer.trim()) {
    return { key_points: ids.map(([, id], i) => ({ id, credit: q.full.judged[i][0], evidence: q.full.judged[i][1], comment: q.full.judged[i][2] })),
      alac: { answer: 'Answered directly.', basis: 'Correct law cited.', application: 'Applied to the facts.', conclusion: 'Clear conclusion.' },
      strengths: q.full.strengths, improvements: q.full.improvements, feedback: q.full.feedback, alternative_answer: false, confidence: 0.92 };
  }
  const has = (p) => answer.toLowerCase().includes(p.replace(/…$/, '').slice(0, 28).toLowerCase());
  const kps = ids.map(([, id, point]) => ({ id, credit: has(point) ? 'full' : answer.length > 120 ? 'partial' : 'none', evidence: answer.slice(0, 60), comment: has(point) ? 'Correct.' : 'Not fully stated.' }));
  return { key_points: kps, alac: { answer: 'Answered.', basis: 'See the key points.', application: 'Applied to the facts.', conclusion: 'Concluded.' },
    strengths: ['Clear structure'], improvements: ['State the legal basis in full'], feedback: 'Good effort. Follow ALAC and cite the exact provision.', alternative_answer: false, confidence: 0.9 };
});

// the quiz page always has focus while screenshots are taken
const focusFix = () => { try { document.hasFocus = () => true; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); } catch (e) { /* */ } };

(async () => {
  await db.connect({ databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();
  const log = (m) => console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + m);

  // ═════════ 1. Demo data ═════════
  log('demo data');
  const hash = await auth.hashPassword(PASS);
  const mkUser = async (email, name, role, nick) => (await db.one('INSERT INTO users (email, password_hash, name, role, nickname, credits) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [email, hash, name, role, nick || '', role === 'student' ? 6 : 0])).id;
  await mkUser('atty.reyes@demo.law', 'Atty. Lea Reyes', 'admin', 'Atty. Lea');
  const client = async (email) => {
    const r = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'X-Requested-With': 'fetch' } });
    const res = await (await r.post('/api/auth/login', { data: { email, password: PASS } })).json();
    if (!res.ok) throw new Error('login ' + email + ': ' + JSON.stringify(res));
    return { state: await r.storageState(), post: async (u, b) => (await r.post('/api' + u, { data: b || {} })).json(), get: async (u) => (await r.get('/api' + u)).json() };
  };
  const master = await client('atty.reyes@demo.law');
  await master.post('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', creditQuestions: 5, creditMinutes: 60,
    payOnline: true, payMethods: ['qrph', 'gcash', 'paymaya', 'card'], packages: [
      { name: '1 credit', credits: 1, dayPasses: 0, price: 50 }, { name: '5 credits', credits: 5, dayPasses: 0, price: 200 }, { name: '12 credits', credits: 12, dayPasses: 0, price: 450 },
      { name: '1 day pass', credits: 0, dayPasses: 1, price: 100 }, { name: '3 day passes', credits: 0, dayPasses: 3, price: 250 }] });

  const mkCourse = async (name, description) => { await master.post('/master/courses', { name, description }); return (await master.get('/master/courses')).courses.find((c) => c.name === name); };
  const pil = await mkCourse('Private International Law', 'Bar review in conflict of laws: nationality, domicile, marriage and divorce, contracts, torts, succession and jurisdiction with foreign elements. Essay questions with guided answers, in ALAC form.');
  await mkCourse('Commercial Law', 'Negotiable instruments, insurance, transportation, corporations, intellectual property and banking: bar essay drills with guided answers.');
  await mkCourse('Remedial Law', 'Civil procedure, evidence, special proceedings and criminal procedure. Timed essay quizzes in the style of the bar exam.');
  await mkCourse('Political Law', 'Constitutional law, administrative law, election law and public international law, with weekly essay quizzes.');
  const esc = (s) => '"' + s.replace(/"/g, '""') + '"';
  const csv = 'QuestionID,Topic,Question,GuidedAnswer,Points\n' + allQ.map((q) => [q.code, q.topic, esc(q.question), esc(q.guided), 10].join(',')).join('\n');
  const imp = await master.post(`/master/courses/${pil.id}/import`, { csv, save: true });
  if (!imp.ok) throw new Error('import: ' + JSON.stringify(imp));
  const bank = (await master.get(`/master/courses/${pil.id}/questions`)).questions;
  for (const q of bank) {
    await master.post(`/master/questions/${q.id}/rubric/generate`);
    const fresh = (await master.get(`/master/courses/${pil.id}/questions`)).questions.find((x) => x.id === q.id);
    const n = Number(q.qcode.slice(-1));
    if (n <= 6) await master.post(`/master/questions/${q.id}/rubric`, { rubric: fresh.rubric, approve: true, verified: n <= 3 });
  }
  await db.query(`UPDATE questions SET rubric_model = 'Google Gemini (gemini-3.5-flash-lite)'`);
  const quiz = await master.post('/master/quizzes', { courseId: pil.id, title: 'Conflict of Laws: Quiz 3', drawCount: 2, timeLimitMin: 60, focusWarnings: 2, focusAction: 'submit', blockCopyPaste: true, published: true });
  await master.post('/master/quizzes', { courseId: pil.id, title: 'Marriage and Divorce Drill', drawCount: 5, timeLimitMin: 60, focusWarnings: 2, focusAction: 'submit', published: true });
  const joinCode = pil.joinCode;

  // students who took the quiz over the last two weeks
  const names = ['Bea Villanueva', 'Carlo Mendoza', 'Danica Ramos', 'Enzo Navarro', 'Faith Aquino', 'Gabriel Castillo', 'Hannah Domingo', 'Ivan Bautista', 'Jasmine Cruz', 'Karl Flores'];
  let dayIdx = 0;
  for (const [i, name] of names.entries()) {
    const email = 's' + i + '@demo.student';
    await mkUser(email, name, 'student');
    const st = await client(email);
    await st.post('/student/join', { code: joinCode });
    for (let k = 0; k < (i % 3 === 0 ? 1 : 2); k++) {
      const s = await st.post('/student/start', { quizId: quiz.id });
      if (!s.ok) throw new Error('start: ' + JSON.stringify(s));
      const a = await st.get('/student/attempt/' + s.attemptId);
      const answers = {};
      for (const q of a.attempt.questions) {
        const dq = findQ(q.question);
        const ss = sentences(dq.guided.replace(/\n+/g, ' '));
        const drop = (i + k + q.position) % 4; // leave out one part now and then
        answers[q.position] = ss.filter((x, j) => !(drop === 1 && j === 1) && !(drop === 2 && j === ss.length - 2)).join(' ');
      }
      await st.post('/student/attempt/' + s.attemptId + '/submit', { answers });
      const daysAgo = [12, 11, 9, 8, 8, 7, 5, 4, 4, 3, 2, 2, 1, 1, 0, 0, 0, 0][dayIdx++ % 18];
      await db.query(`UPDATE attempts SET started_at = now() - make_interval(days => $2::int, mins => 75), submitted_at = now() - make_interval(days => $2::int, mins => 20 + $3::int) WHERE id = $1`, [s.attemptId, daysAgo, i * 7]);
    }
  }
  await worker.drain();
  // the student in the video
  await mkUser('miguel@demo.student', 'Miguel Santos', 'student', 'Migs');
  const miguel = await client('miguel@demo.student');
  await miguel.post('/student/join', { code: joinCode });

  // ═════════ 2. Screenshots ═════════
  const SHOT = {};
  async function shot(name, state, url, fn, opts = {}) {
    log('shot ' + name);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, storageState: state });
    await ctx.addInitScript(focusFix);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('page error (' + name + '): ' + e.message));
    await page.goto(BASE + url);
    const marks = (await fn(page)) || {};
    await page.waitForTimeout(500);
    const file = path.join(TMP, name + '.png');
    await page.screenshot({ path: file, fullPage: !!opts.full });
    const h = opts.full ? await page.evaluate(() => document.documentElement.scrollHeight) : 900;
    const u = new URL(page.url());
    SHOT[name] = { file: name + '.png', w: 1440, h, marks, url: 'review.abnjworks.com' + u.pathname + u.hash };
    await ctx.close();
  }
  const pickPil = async (p) => { await p.waitForSelector('#bCourse'); await p.selectOption('#bCourse', { label: 'Private International Law' }); await p.waitForSelector('[data-q]'); };
  const box = (page, sel) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; });

  await shot('dash', master.state, '/master#home', async (p) => { await p.waitForSelector('.kpi'); await p.waitForTimeout(800); });
  await shot('bank', master.state, '/master#bank', async (p) => { await pickPil(p); return { panel: await box(p, '.panel') }; });
  await shot('rubric', master.state, '/master#bank', async (p) => {
    await pickPil(p);
    await p.locator('tr:has-text("PIL-101") [data-q]').first().click();
    await p.waitForSelector('#rRows');
    await p.locator('h3:has-text("Rubric")').evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await p.waitForTimeout(300);
    return { rows: await box(p, '#rRows'), dlg: await box(p, '.dialog') };
  });
  await shot('quiz', master.state, '/master#quizzes', async (p) => {
    await p.waitForSelector('[data-edit]');
    await p.locator('tr:has-text("Conflict of Laws") [data-edit]').first().click();
    await p.waitForSelector('#zPool table');
    await p.locator('#zPool').evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await p.waitForTimeout(300);
    return { draw: await box(p, '#zDrawBox'), pool: await box(p, '#zPool'), dlg: await box(p, '.dialog') };
  });
  await shot('results', master.state, '/master#quizzes', async (p) => {
    await p.waitForSelector('[data-res]');
    await p.locator('tr:has-text("Conflict of Laws") [data-res]').first().click();
    await p.waitForSelector('#rQuiz');
    await p.waitForTimeout(500);
    return { panel: await box(p, '.panel') };
  });
  await shot('browse', miguel.state, '/student#browse', async (p) => { await p.waitForSelector('#tab-browse .course-card'); return { tab: await box(p, '#tab-browse') }; });

  // Miguel takes the quiz: the quiz page mid-answer, then the result. Only the two questions written in full are drawn for him.
  await db.query(`UPDATE questions SET archived = true WHERE qcode NOT IN ('PIL-101', 'PIL-102')`);
  await shot('take', miguel.state, '/student#quizzes', async (p) => {
    await p.waitForSelector('.card a.btn');
    await p.locator('.card:has-text("Conflict of Laws") a.btn').first().click();
    await p.waitForSelector('#screen-rules:not([hidden])');
    await p.click('#agree'); await p.click('#startBtn');
    await p.waitForSelector('#screen-quiz:not([hidden])');
    const text = await p.textContent('#qText');
    const dq = Q.find((x) => text.includes(x.question.slice(0, 40))) || Q[0];
    await p.locator('#essay').fill(dq.answer.split('\n\n').slice(0, 3).join('\n\n'));
    await p.locator('#essay').dispatchEvent('input');
    await p.waitForTimeout(12500); // the timer moves, "Saved" shows
    return { q: await box(p, '.quizbar .inner'), wrap: await box(p, '.qwrap') };
  });
  await db.query(`UPDATE questions SET archived = false`);
  const attemptId = (await db.one(`SELECT a.id FROM attempts a JOIN users u ON u.id = a.user_id WHERE u.email = 'miguel@demo.student' ORDER BY a.started_at DESC LIMIT 1`)).id;
  const mine = await db.many(`SELECT an.position, q.qcode FROM answers an JOIN questions q ON q.id = an.question_id WHERE an.attempt_id = $1`, [attemptId]);
  const handIn = {}; mine.forEach((r) => { handIn[r.position] = Q.find((x) => x.code === r.qcode).answer; });
  await miguel.post('/student/attempt/' + attemptId + '/submit', { answers: handIn });
  await worker.drain();
  await shot('result', miguel.state, '/result?id=' + attemptId, async (p) => {
    await p.waitForSelector('.big-score');
    const mar = '.panel[id^=ans-]:has(h3:has-text("Marriage"))';
    return { wrap: await box(p, 'main.wrap'), score: await box(p, '.big-score'), alac: await box(p, mar + ' .alac'), kp: await box(p, mar + ' ul.kp') };
  }, { full: true });
  await shot('shop', miguel.state, '/student#quizzes', async (p) => {
    await p.waitForSelector('#buyBtn'); await p.click('#buyBtn'); await p.waitForSelector('.shop-cols');
    return { cols: await box(p, '.shop-cols'), dlg: await box(p, '.dialog') };
  });

  // ═════════ 3. The animation ═════════
  // Scenes, in bars of the music (2.5 s). Accent words go in [brackets].
  const MQ = 'For quiz masters', ST = 'For students';
  const scenes = [
    { kind: 'intro', bars: 2 },
    { kind: 'card', bars: 1, tag: MQ, lines: ['Your questions.', '[Graded your way.]'] },
    { kind: 'shot', bars: 2, tag: MQ, img: 'dash', title: ['Everything at', 'a [glance]'], bullets: ['Quizzes handed in, scores, what needs you', 'A checklist to get you started'] },
    { kind: 'shot', bars: 2, tag: MQ, img: 'bank', title: ['A question bank', '[for the bar]'], bullets: ['Upload questions with guided answers', 'Topics, courses and search', 'Move questions between courses'] },
    { kind: 'shot', bars: 2, tag: MQ, img: 'rubric', title: ['Rubrics drafted', '[by AI]'], bullets: ['Key points with weights, from your guided answer', 'Approve all at once, verify one by one'], ring: { mark: 'rows', at: 1.6 } },
    { kind: 'shot', bars: 2, tag: MQ, img: 'quiz', title: ['A new set', '[every try]'], bullets: ['Questions drawn from the bank, by topic', 'Retakes get questions not seen yet', 'Timer, tab-switch warnings, Safe Exam Browser'], ring: { mark: 'pool', at: 1.8 } },
    { kind: 'shot', bars: 2, tag: MQ, img: 'results', title: ['Results,', '[already graded]'], bullets: ['Points come from your rubric\'s weights', 'Check any grade, add a comment', 'Let a voided student continue'] },
    { kind: 'card', bars: 1, tag: ST, lines: ['Write like', '[an examinee.]'], alt: true },
    { kind: 'shot', bars: 2, tag: ST, img: 'browse', title: ['Find your', '[course]'], bullets: ['Browse the courses, ask to join', 'Or type the code from your quiz master'], alt: true },
    { kind: 'shot', bars: 2, tag: ST, img: 'take', title: ['Real exam', '[conditions]'], bullets: ['ALAC essays against the clock', 'Saved as you type', 'Leaving the page counts'], alt: true },
    { kind: 'shot', bars: 2, tag: ST, img: 'result', title: ['Graded in', '[minutes]'], bullets: ['Answer, Legal basis, Application, Conclusion', 'Key points made or missed, and why', 'The guided answer to learn from'], alt: true,
      pan: { mark: 'alac', at: 1.2, dur: 1.6, offset: 300 }, ring: { mark: 'alac', at: 2.9 } },
    { kind: 'shot', bars: 2, tag: ST, img: 'shop', title: ['Pay per quiz', 'with [GCash]'], bullets: ['Credits or a 24-hour day pass', 'GCash, Maya, QR Ph or card', 'Each quiz shows its price'], alt: true, ring: { mark: 'cols', at: 1.8 } },
    { kind: 'outro', bars: 3, extra: 1.5 },
  ];
  // camera moves: zoom into part of the page (x, y, w in page pixels), at a time in the scene
  const M = (n) => SHOT[n].marks;
  const area = (m, y, padX = 24) => ({ x: m.x - padX, w: m.w + 2 * padX, y });
  const cams = {
    bank: [{ to: area(M('bank').panel, M('bank').panel.y - 16), at: 1.0, dur: 1.3 }],
    rubric: [{ to: area(M('rubric').dlg, M('rubric').rows.y - 120), at: 0.9, dur: 1.3 }],
    quiz: [{ to: area(M('quiz').dlg, M('quiz').pool.y - 30), at: 0.9, dur: 1.3 }],
    results: [{ to: area(M('results').panel, M('results').panel.y - 16), at: 1.0, dur: 1.3 }],
    browse: [{ to: area(M('browse').tab, M('browse').tab.y - 16), at: 1.0, dur: 1.3 }],
    take: [{ to: area({ x: Math.min(M('take').q.x, M('take').wrap.x), w: Math.max(M('take').q.w, M('take').wrap.w) }, 0, 16), at: 0.9, dur: 1.3 }],
    result: [{ to: area(M('result').wrap, 0), at: 0.8, dur: 1.1 }, { to: area(M('result').wrap, M('result').alac.y - 300), at: 2.2, dur: 1.3 }],
    shop: [{ to: area(M('shop').dlg, M('shop').dlg.y - 20), at: 0.9, dur: 1.3 }],
  };
  scenes.forEach((s) => { if (cams[s.img]) s.cams = cams[s.img]; delete s.pan; });
  scenes.find((s) => s.img === 'rubric').ring = { mark: 'rows', at: 2.4 };
  scenes.find((s) => s.img === 'quiz').ring = { mark: 'draw', at: 2.4 };
  scenes.find((s) => s.img === 'result').ring = { mark: 'alac', at: 3.6 };
  scenes.find((s) => s.img === 'shop').ring = { mark: 'cols', at: 2.4 };
  let t0 = 0;
  for (const s of scenes) { s.start = t0; s.dur = s.bars * BAR + (s.extra || 0); t0 += s.dur; }
  const TOTAL = t0;
  const totalBars = scenes.reduce((n, s) => n + s.bars, 0);
  const quietBar = scenes.slice(0, scenes.findIndex((s) => s.alt)).reduce((n, s) => n + s.bars, 0); // drums rest under the students card
  const outroBar = totalBars - scenes[scenes.length - 1].bars;

  const logo = fs.readFileSync(path.join(OUT, 'logo.svg'), 'utf8').replace(/#fff\b/g, '#750014');
  fs.writeFileSync(path.join(TMP, 'logo.svg'), logo);
  fs.writeFileSync(path.join(TMP, 'stage.html'), stageHtml(scenes, SHOT));

  // music first, so frames go straight into the final file
  const wav = path.join(TMP, 'music.wav');
  execFileSync('python3', [path.join(__dirname, 'teaser-music.py'), wav, '--bpm', String(BPM), '--bars', String(totalBars), '--quiet', String(quietBar), '--end', String(outroBar)], { stdio: 'inherit' });

  const page = await (await browser.newContext({ viewport: { width: VW, height: VH } })).newPage();
  page.on('pageerror', (e) => console.error('stage error: ' + e.message));
  await page.goto('file://' + path.join(TMP, 'stage.html'));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => window.__ready === true);
  if (process.env.STILLS) { // quick look: a few frames only
    for (const t of process.env.STILLS.split(',').map(Number)) { await page.evaluate((x) => window.render(x), t); await page.screenshot({ path: path.join(process.env.STILL_DIR || TMP, 'still-' + t + '.png') }); }
    log('stills in ' + (process.env.STILL_DIR || TMP)); await browser.close(); server.close(); process.exit(0);
  }
  const nFrames = Math.round(TOTAL * FPS);
  log('rendering ' + nFrames + ' frames');
  const hq = path.join(TMP, 'teaser-hq.mp4');
  const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-i', wav,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-af', `afade=t=out:st=${(TOTAL - 1.2).toFixed(2)}:d=1.2`,
    '-t', TOTAL.toFixed(2), '-movflags', '+faststart', hq], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, bad) => ff.on('close', (c) => (c === 0 ? ok() : bad(new Error('ffmpeg ' + c)))));
  for (let f = 0; f < nFrames; f++) {
    await page.evaluate((t) => window.render(t), f / FPS);
    const buf = await page.screenshot({ type: 'jpeg', quality: 94 });
    if (!ff.stdin.write(buf)) await new Promise((ok) => ff.stdin.once('drain', ok));
    if (f % 300 === 0) log('frame ' + f + ' / ' + nFrames);
  }
  ff.stdin.end();
  await done;

  // the home page copy: 1280 × 720, smaller; poster from the question bank scene
  const web = path.join(OUT, 'teaser.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', hq, '-vf', 'scale=1280:720:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', web]);
  const posterAt = scenes[3].start + 1.6;
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', posterAt.toFixed(2), '-i', web, '-frames:v', '1', '-q:v', '82', path.join(OUT, 'teaser.webp')]);
  const mb = (f) => (fs.statSync(f).size / 1048576).toFixed(1) + ' MB';
  log('home page copy: ' + web + ' (' + TOTAL.toFixed(1) + ' s, ' + mb(web) + ')');
  if (HQ) { const keep = process.env.HQ_OUT || path.join(os.tmpdir(), 'law-reviewer-teaser-1080p.mp4'); fs.copyFileSync(hq, keep); log('1080p copy: ' + keep + ' (' + mb(keep) + ')'); }
  await browser.close(); server.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

// ─────────────────────────── the stage: one page, drawn for any time t ───────────────────────────
function stageHtml(scenes, SHOT) {
  const VIEW_H = Math.round(1060 * 900 / 1440);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  html, body { width: ${VW}px; height: ${VH}px; overflow: hidden; background: #2a040c; font-family: 'Inter Display', 'Inter', sans-serif; color: #fff; -webkit-font-smoothing: antialiased; }
  #bg { position: absolute; inset: 0; background: linear-gradient(135deg, #24030a 0%, #45081a 45%, #5e0c1f 100%); overflow: hidden; }
  .blob { position: absolute; left: 0; top: 0; border-radius: 50%; filter: blur(90px); }
  .scene { position: absolute; inset: 0; opacity: 0; }
  .pill { display: inline-block; font: 800 19px/1 'Inter', sans-serif; letter-spacing: 2.2px; text-transform: uppercase; padding: 9px 16px 8px; border-radius: 999px; background: #f2b33d; color: #3a0610; }
  .alt .pill { background: #6fd6c6; color: #0d2c2a; }
  .acc { color: #f2b33d; } .alt .acc { color: #6fd6c6; }
  .text { position: absolute; left: 110px; top: 50%; width: 620px; transform: translateY(-50%); }
  .text h1 { font-size: 76px; line-height: 1.04; font-weight: 800; letter-spacing: -1.6px; margin: 26px 0 34px; }
  .text h1 span.l, .center h1 span.l { display: block; }
  .text ul { list-style: none; padding: 0; }
  .text li { position: relative; padding-left: 36px; font: 500 27px/1.35 'Inter', sans-serif; color: rgba(255,255,255,.9); margin-bottom: 16px; }
  .text li::before { content: ''; position: absolute; left: 4px; top: 12px; width: 14px; height: 14px; border-radius: 50%; background: #f2b33d; box-shadow: 0 0 0 5px rgba(242,179,61,.22); }
  .alt .text li::before { background: #6fd6c6; box-shadow: 0 0 0 5px rgba(111,214,198,.22); }
  .frame { position: absolute; left: 770px; top: 50%; width: 1060px; border-radius: 14px; overflow: hidden; background: #fff; box-shadow: 0 40px 90px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.08); transform-origin: 50% 50%; }
  .chrome { height: 44px; background: #ececef; display: flex; align-items: center; gap: 9px; padding: 0 16px; border-bottom: 1px solid #d9d9de; }
  .chrome i { width: 13px; height: 13px; border-radius: 50%; display: block; } .chrome i:nth-child(1) { background: #ff5f57; } .chrome i:nth-child(2) { background: #febc2e; } .chrome i:nth-child(3) { background: #28c840; }
  .chrome .url { margin-left: 18px; flex: 1; max-width: 520px; height: 28px; border-radius: 8px; background: #fff; color: #555; font: 500 15px/28px 'Inter', sans-serif; padding: 0 14px; border: 1px solid #ddd; }
  .view { position: relative; width: 1060px; height: ${VIEW_H}px; overflow: hidden; }
  .view img { position: absolute; left: 0; top: 0; width: 1060px; display: block; }
  .ring { position: absolute; border: 5px solid #f2b33d; border-radius: 10px; box-shadow: 0 0 0 9999px rgba(20,0,5,.28), 0 0 26px rgba(242,179,61,.7); opacity: 0; }
  .alt .ring { border-color: #6fd6c6; box-shadow: 0 0 0 9999px rgba(0,15,15,.28), 0 0 26px rgba(111,214,198,.7); }
  .center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
  .center h1 { font-size: 120px; line-height: 1.02; font-weight: 800; letter-spacing: -3px; margin-top: 30px; }
  .icon { width: 150px; height: 150px; border-radius: 34px; background: #fff; display: grid; place-items: center; box-shadow: 0 24px 60px rgba(0,0,0,.45); }
  .icon img { width: 96px; height: 96px; }
  .brand { font-size: 112px; font-weight: 800; letter-spacing: -3px; margin-top: 34px; }
  .tagline { font: 500 34px/1.3 'Inter', sans-serif; color: rgba(255,255,255,.86); margin-top: 18px; }
  .site { margin-top: 30px; font: 700 26px/1 'Inter', sans-serif; padding: 14px 26px; border-radius: 999px; background: #f2b33d; color: #3a0610; }
  .site.plain { background: none; color: #f2b33d; padding: 0; }
  </style></head><body>
  <div id="bg"><div class="blob" id="b1" style="width:900px;height:900px;background:rgba(196,30,58,.55)"></div><div class="blob" id="b2" style="width:760px;height:760px;background:rgba(242,179,61,.2)"></div>
    <div class="blob" id="b3" style="width:820px;height:820px;background:rgba(120,10,40,.7)"></div></div>
  <div id="scenes"></div>
  <script>
  const SC = ${JSON.stringify(scenes)};
  const SHOT = ${JSON.stringify(SHOT)};
  const VIEW_W = 1060;
  const acc = (s) => s.replace(/\\[(.+?)\\]/g, '<span class="acc">$1</span>');
  const host = document.getElementById('scenes');
  SC.forEach((s, i) => {
    const d = document.createElement('div'); d.className = 'scene' + (s.alt ? ' alt' : ''); d.id = 's' + i;
    if (s.kind === 'shot') {
      const sh = SHOT[s.img];
      d.innerHTML = '<div class="text"><span class="pill">' + s.tag + '</span><h1>' + s.title.map((l) => '<span class="l">' + acc(l) + '</span>').join('') + '</h1><ul>'
        + s.bullets.map((b) => '<li>' + b + '</li>').join('') + '</ul></div>'
        + '<div class="frame"><div class="chrome"><i></i><i></i><i></i><div class="url">' + sh.url + '</div></div><div class="view"><img src="' + sh.file + '"><div class="ring"></div></div></div>';
    } else if (s.kind === 'card') {
      d.innerHTML = '<div class="center"><span class="pill">' + s.tag + '</span><h1>' + s.lines.map((l) => '<span class="l">' + acc(l) + '</span>').join('') + '</h1></div>';
    } else {
      const outro = s.kind === 'outro';
      d.innerHTML = '<div class="center"><div class="icon"><img src="logo.svg"></div><div class="brand">Law <span class="acc">Reviewer</span></div>'
        + '<div class="tagline">' + (outro ? 'Free to sign up. Pay only for the quizzes you take.' : 'Practice the bar essays. Get graded like the bar.') + '</div>'
        + '<div class="site' + (outro ? '' : ' plain') + '">review.abnjworks.com</div></div>';
    }
    host.appendChild(d);
  });
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => { x = clamp(x); return 1 - Math.pow(1 - x, 3); };
  const inout = (x) => { x = clamp(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const set = (el, o, tf) => { el.style.opacity = o; el.style.transform = tf || ''; };
  window.render = (t) => {
    // background: slow drifting glows
    const b = (id, cx, cy, ax, ay, sp, ph, r) => { document.getElementById(id).style.transform = 'translate(' + (cx + ax * Math.sin(t * sp + ph) - r) + 'px,' + (cy + ay * Math.cos(t * sp * .8 + ph) - r) + 'px)'; };
    b('b1', 1500, 180, 160, 90, .22, 0, 450); b('b2', 300, 900, 200, 80, .17, 2, 380); b('b3', 900, 560, 260, 140, .12, 4, 410);
    SC.forEach((s, i) => {
      const el = document.getElementById('s' + i);
      const lt = t - s.start;
      const last = i === SC.length - 1;
      if (lt < 0 || lt >= s.dur) { el.style.opacity = 0; return; }
      const exitLen = last ? 1.0 : 0.38;
      const x = ease((lt - (s.dur - exitLen)) / exitLen);
      el.style.opacity = 1;
      if (s.kind === 'shot') {
        const tx = el.querySelector('.text'), fr = el.querySelector('.frame');
        const p = el.querySelector('.pill'), lines = el.querySelectorAll('h1 .l'), lis = el.querySelectorAll('li');
        const e = ease(lt / 0.5); set(p, e * (1 - x), 'translateY(' + (1 - e) * 18 + 'px)');
        lines.forEach((l, k) => { const e2 = ease((lt - 0.08 - k * 0.09) / 0.55); set(l, e2 * (1 - x), 'translateY(' + (1 - e2) * 34 + 'px)'); });
        lis.forEach((l, k) => { const e2 = ease((lt - 0.45 - k * 0.14) / 0.5); set(l, e2 * (1 - x), 'translateX(' + (1 - e2) * -26 + 'px)'); });
        tx.style.transform = 'translateY(-50%) translateX(' + (-60 * x) + 'px)';
        const ef = ease((lt - 0.1) / 0.75);
        const sc = (0.93 + 0.07 * ef) * (1 + 0.02 * clamp(lt / s.dur));
        fr.style.opacity = ef * (1 - x);
        fr.style.transform = 'translateY(-50%) translateX(' + ((1 - ef) * 140 + 70 * x) + 'px) scale(' + sc + ')';
        // camera: from the whole page into the parts that matter (zoom z, top-left ox/oy in page pixels), and the highlight ring
        const sh = SHOT[s.img], VIEW_H = VIEW_W * 900 / 1440;
        let cam = { x: 0, y: 0, w: sh.w };
        (s.cams || []).forEach((c) => { const e = inout((lt - c.at) / c.dur); cam = { x: cam.x + (c.to.x - cam.x) * e, y: cam.y + (c.to.y - cam.y) * e, w: cam.w + (c.to.w - cam.w) * e }; });
        const z = VIEW_W / cam.w, base = VIEW_W / sh.w;
        const ox = Math.max(0, Math.min(sh.w - cam.w, cam.x)), oy = Math.max(0, Math.min(sh.h - VIEW_H / z, cam.y));
        const img = el.querySelector('.view img');
        img.style.transformOrigin = '0 0';
        img.style.transform = 'translate(' + (-ox * z) + 'px,' + (-oy * z) + 'px) scale(' + (z / base) + ')';
        const ring = el.querySelector('.ring');
        if (s.ring && sh.marks[s.ring.mark]) {
          const m = sh.marks[s.ring.mark], pad = 10;
          const er = ease((lt - s.ring.at) / 0.4);
          ring.style.left = ((m.x - ox) * z - pad) + 'px'; ring.style.top = ((m.y - oy) * z - pad) + 'px';
          ring.style.width = (m.w * z + 2 * pad) + 'px'; ring.style.height = (m.h * z + 2 * pad) + 'px';
          ring.style.opacity = er * (1 - x);
          ring.style.transform = 'scale(' + (1.06 - 0.06 * er) + ')';
        }
      } else {
        let k = 0;
        el.querySelectorAll('.center > *').forEach((c) => {
          if (c.tagName === 'H1') {
            c.querySelectorAll('.l').forEach((l) => { const e = ease((lt - 0.05 - k * 0.12) / 0.6); k++; set(l, e * (1 - x), 'translateY(' + (1 - e) * 40 + 'px)'); });
            return;
          }
          const e = ease((lt - 0.05 - k * 0.12) / 0.6); k++;
          set(c, e * (1 - x), 'translateY(' + (1 - e) * 30 + 'px) scale(' + (c.classList.contains('icon') ? 0.8 + 0.2 * e : 1) + ')');
        });
      }
    });
  };
  Promise.all([...document.images].map((im) => im.decode().catch(() => {}))).then(() => { window.render(0); window.__ready = true; });
  </script></body></html>`;
}

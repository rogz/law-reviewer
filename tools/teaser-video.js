// Records the home page's teaser video from the real site with made-up demo data:
//   public/assets/teaser.mp4 (+ poster teaser.webp)
//   quiz master: bar questions with guided answers → AI drafts the rubrics → check and verify
//   student: a quiz, essays in ALAC form → graded result with key points, ALAC and feedback
// Run with: node tools/teaser-video.js   (needs ffmpeg; uses a throw-away in-memory database and a stand-in AI)
// Re-record when those screens change. Every name in the video is made up; the questions are written for the demo.
process.env.ADMIN_EMAIL = 'admin@demo.local';
process.env.ADMIN_PASSWORD = 'admin-demo-pass-1';
['GEMINI_API_KEY', 'NVIDIA_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'PAYMONGO_SECRET_KEY'].forEach((k) => { delete process.env[k]; });
const os = require('os'), path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const { chromium, request } = require('playwright');
const db = require('../src/db');
const ai = require('../src/ai');
const auth = require('../src/auth');
const worker = require('../src/worker');
const { createApp, ensureAdmin } = require('../server');

const OUT = path.join(__dirname, '..', 'public', 'assets');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'teaser-'));
const W = 1280, H = 720;
const PASS = 'demo-pass-2027';

// ── The demo questions (written for the video) ──
const Q = [
  {
    code: 'PIL-101', topic: 'Marriage',
    question: 'Rosa, a Filipina, and Kenji, a Japanese national, were married in Tokyo before a Japanese civil registrar, following Japanese law. '
      + 'They now live in Manila. Rosa\'s brother says the marriage is not valid in the Philippines because no Filipino priest or judge solemnized it. Is he correct? Explain.',
    guided: 'No, he is not correct. The marriage is valid in the Philippines.\n\nUnder Article 26 of the Family Code, a marriage solemnized outside the Philippines in accordance with the laws in force in the country where it was solemnized, '
      + 'and valid there as such, is also valid here (lex loci celebrationis), except those prohibited under Articles 35 (1), (4), (5) and (6), 36, 37 and 38.\n\n'
      + 'The marriage was celebrated in Japan before a Japanese civil registrar, following Japanese law, so it is valid there. None of the exceptions applies: '
      + 'both parties are of age, there is no prior marriage, and the marriage is not incestuous or void for reasons of public policy. A Filipino officer is not needed.\n\n'
      + 'Therefore the marriage of Rosa and Kenji is valid and recognized in the Philippines.',
    rubric: { conclusion: 'No; the marriage is valid in the Philippines.', alternatives: [], notes: '',
      key_points: [
        { part: 'answer', point: 'States that the brother is wrong: the marriage is valid in the Philippines', weight: 15 },
        { part: 'basis', point: 'Article 26 of the Family Code: valid where celebrated, valid here (lex loci celebrationis)', weight: 30 },
        { part: 'basis', point: 'Names the exceptions: Articles 35 (1), (4), (5), (6), 36, 37 and 38', weight: 15 },
        { part: 'application', point: 'Married in Japan following Japanese law, valid there; no exception applies; no Filipino officer needed', weight: 25 },
        { part: 'conclusion', point: 'Concludes the marriage is valid and recognized in the Philippines', weight: 15 },
      ] },
    answer: 'No, he is not correct. The marriage is valid.\n\nUnder Article 26 of the Family Code, a marriage valid where it was celebrated is also valid in the Philippines (lex loci celebrationis), '
      + 'except those void under Articles 35, 37 and 38.\n\nHere, Rosa and Kenji married in Tokyo before a Japanese civil registrar, following Japanese law. '
      + 'The marriage is valid in Japan, and none of the exceptions applies. A Filipino priest or judge is not needed.\n\nTherefore, the marriage is valid in the Philippines.',
    judged: [
      ['full', 'No, he is not correct. The marriage is valid.', 'You answered the question directly in your first sentence.'],
      ['full', 'Under Article 26 of the Family Code, a marriage valid where it was celebrated…', 'Correct legal basis, with the principle named.'],
      ['partial', 'except those void under Articles 35, 37 and 38', 'You named most exceptions, but not Article 35 (1), (4), (5), (6) exactly or Article 36.'],
      ['full', 'married in Tokyo before a Japanese civil registrar, following Japanese law', 'You applied the rule to the facts, including why no Filipino officer is needed.'],
      ['full', 'Therefore, the marriage is valid in the Philippines.', 'Clear conclusion.'],
    ],
    feedback: 'A well-organized answer that follows ALAC. Your answer and legal basis are on point. To get full marks, list the exceptions exactly: Article 35 (1), (4), (5) and (6), 36, 37 and 38.',
    strengths: ['Direct answer in the first sentence', 'Correct basis: Article 26 and lex loci celebrationis'],
    improvements: ['Cite the exceptions completely, including Article 36 (psychological incapacity)'],
  },
  {
    code: 'PIL-102', topic: 'Contracts',
    question: 'A Philippine company and a Singapore company signed a supply contract in Makati that says "this contract is governed by the laws of Singapore." '
      + 'A dispute is filed in a Makati court, but neither party presents any proof of Singapore law. What law should the court apply? Explain.',
    guided: 'The court should apply Philippine law.\n\nThe parties may choose the law that governs their contract (lex loci voluntatis; Article 1306, Civil Code), so Singapore law would normally apply. '
      + 'But foreign law must be pleaded and proved as a fact. When it is not proved, the court presumes that it is the same as Philippine law (processual presumption).\n\n'
      + 'Here, neither party proved Singapore law, so the court will presume it is the same as Philippine law.\n\nTherefore, the court should apply Philippine law.',
    rubric: { conclusion: 'Philippine law, under the processual presumption.', alternatives: [], notes: '',
      key_points: [
        { part: 'answer', point: 'Philippine law applies', weight: 15 },
        { part: 'basis', point: 'Parties may choose the governing law (lex loci voluntatis, Art. 1306)', weight: 20 },
        { part: 'basis', point: 'Foreign law must be pleaded and proved; if not, processual presumption', weight: 30 },
        { part: 'application', point: 'No one proved Singapore law, so it is presumed the same as Philippine law', weight: 20 },
        { part: 'conclusion', point: 'Concludes that Philippine law applies', weight: 15 },
      ] },
    answer: 'The court should apply Philippine law.\n\nThe parties may agree on the law that governs their contract under Article 1306 of the Civil Code. '
      + 'However, foreign law is a question of fact that must be proved; if it is not, it is presumed to be the same as ours under the doctrine of processual presumption.\n\n'
      + 'Since no one proved Singapore law, the court will treat it as the same as Philippine law.\n\nTherefore, Philippine law applies.',
    judged: [
      ['full', 'The court should apply Philippine law.', 'Correct answer, stated first.'],
      ['full', 'The parties may agree on the law that governs their contract under Article 1306', 'Correct basis for the choice of law.'],
      ['full', 'it is presumed to be the same as ours under the doctrine of processual presumption', 'You named the doctrine and explained it.'],
      ['full', 'Since no one proved Singapore law…', 'Good application to the facts.'],
      ['full', 'Therefore, Philippine law applies.', 'Clear conclusion.'],
    ],
    feedback: 'Excellent. Your answer is complete and follows ALAC: answer, legal basis, application and conclusion are all there.',
    strengths: ['Named the processual presumption', 'Short and complete'], improvements: ['You could mention lex loci voluntatis by name'],
  },
];

// The stand-in AI: drafts the rubrics above and grades the answers above, the way the real one replies
ai.setMock(async (messages) => {
  const sys = messages[0].content, user = messages[1].content;
  const q = Q.find((x) => user.includes(x.question.slice(0, 40))) || Q[0];
  if (sys.includes('preparing a grading rubric')) return q.rubric;
  const ids = [...user.matchAll(/^(K\d+) \[/gm)].map((m) => m[1]);
  return {
    key_points: ids.map((id, i) => ({ id, credit: (q.judged[i] || ['none'])[0], evidence: (q.judged[i] || [])[1] || '', comment: (q.judged[i] || [])[2] || '' })),
    alac: { answer: 'Answered directly.', basis: 'Correct law cited.', application: 'Applied to the facts.', conclusion: 'Clear conclusion.' },
    strengths: q.strengths, improvements: q.improvements, feedback: q.feedback, alternative_answer: false, confidence: 0.92,
  };
});

// caption bar and a visible mouse pointer, on every page of the recording; the quiz page always has focus
function overlay() {
  try { document.hasFocus = () => true; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); } catch (e) { /* */ }
  const add = () => {
    if (document.getElementById('__cur')) return;
    const k = Math.max(1, innerWidth / 1280);
    const c = document.createElement('div'); c.id = '__cur';
    c.style.cssText = 'position:fixed;left:-60px;top:-60px;width:' + 26 * k + 'px;height:' + 26 * k + 'px;border-radius:50%;background:rgba(255,196,0,.45);border:2px solid rgba(214,140,0,.95);pointer-events:none;z-index:2147483647;transform:translate(-50%,-50%);transition:transform .12s';
    document.body.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { c.style.transform = 'translate(-50%,-50%) scale(.6)'; }, true);
    addEventListener('mouseup', () => { c.style.transform = 'translate(-50%,-50%)'; }, true);
    const cap = document.createElement('div'); cap.id = '__cap';
    cap.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);max-width:86%;background:rgba(58,8,18,.93);color:#fff;font:600 ' + 23 * k + 'px/1.3 "Helvetica Neue",Helvetica,Arial,sans-serif;padding:' + 13 * k + 'px ' + 26 * k + 'px;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.3);text-align:center;z-index:2147483646;opacity:0;transition:opacity .35s;pointer-events:none';
    document.body.appendChild(cap);
    // a speck that changes every frame, so the recorder keeps writing frames while the page is still
    const tick = document.createElement('div'); tick.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;z-index:2147483647;pointer-events:none';
    document.body.appendChild(tick); let n = 0; const loop = () => { tick.style.background = (n++ % 2) ? 'rgba(128,128,128,.02)' : 'rgba(128,128,128,.03)'; requestAnimationFrame(loop); }; loop();
    window.__caption = (t) => { cap.textContent = t || ''; cap.style.opacity = t ? '1' : '0'; };
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add); else add();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await db.connect({ databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();

  // ── made-up people ──
  const hash = await auth.hashPassword(PASS);
  const mkUser = async (email, name, role) => (await db.one('INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,$3,$4) RETURNING id', [email, hash, name, role])).id;
  await mkUser('atty.reyes@demo.law', 'Atty. Lea Reyes', 'admin');
  const stuId = await mkUser('miguel@demo.student', 'Miguel Santos', 'student');
  await db.query('UPDATE users SET credits = 5 WHERE id = $1', [stuId]);

  const client = async (email) => {
    const r = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'X-Requested-With': 'fetch' } });
    const res = await (await r.post('/api/auth/login', { data: { email, password: PASS } })).json();
    if (!res.ok) throw new Error('login ' + email + ': ' + JSON.stringify(res));
    return { state: await r.storageState(), post: async (u, b) => (await r.post('/api' + u, { data: b || {} })).json(), get: async (u) => (await r.get('/api' + u)).json() };
  };
  const master = await client('atty.reyes@demo.law');
  const student = await client('miguel@demo.student');

  // ── the course and its question bank (no rubrics yet: the video makes them) ──
  const course = await master.post('/master/courses', { name: 'Private International Law', description: 'Bar review: conflict of laws, nationality, marriage, contracts and torts with foreign elements.' });
  const courseId = course.course ? course.course.id : course.id;
  const esc = (s) => '"' + s.replace(/"/g, '""') + '"';
  const csv = 'QuestionID,Topic,Question,GuidedAnswer,Points\n' + Q.map((q) => [q.code, q.topic, esc(q.question), esc(q.guided), 10].join(',')).join('\n');
  const imp = await master.post(`/master/courses/${courseId}/import`, { csv, save: true });
  if (!imp.ok) throw new Error('import: ' + JSON.stringify(imp));
  await student.post('/student/join', { code: (await master.get('/master/courses')).courses[0].joinCode });

  // ── recording helpers ──
  const segments = [];
  async function segment(state, fn, vw = W, vh = H) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, storageState: state, recordVideo: { dir: TMP, size: { width: W, height: H } } });
    await ctx.addInitScript(overlay);
    const page = await ctx.newPage();
    let mark = 0;
    const api = {
      page,
      ready: async (caption) => { await page.evaluate(overlay); await page.waitForTimeout(150); if (caption) await page.evaluate((c) => window.__caption(c), caption); mark = Date.now(); },
      caption: (c) => page.evaluate((t) => window.__caption(t), c),
      click: async (sel, after = 700) => {
        const el = page.locator(sel).first(); await el.waitFor({ state: 'visible' });
        await el.evaluate((e) => { const r = e.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 90) e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); });
        let b = await el.boundingBox();
        for (let i = 0; i < 40; i++) { await page.waitForTimeout(80); const b2 = await el.boundingBox(); if (b2 && b && Math.abs(b2.y - b.y) < 0.5 && Math.abs(b2.x - b.x) < 0.5) break; b = b2; }
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 22 }); await page.waitForTimeout(220);
        await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up();
        await page.waitForTimeout(after);
      },
      scrollTo: async (sel, block = 'start', root) => { await page.locator(sel).first().evaluate((e, b) => e.scrollIntoView({ block: b, inline: 'nearest', behavior: 'smooth' }), block); await page.waitForTimeout(1000); },
      scrollBy: async (y) => { await page.evaluate((d) => window.scrollBy({ top: d, behavior: 'smooth' }), y); await page.waitForTimeout(1000); },
      wait: (ms) => page.waitForTimeout(ms),
    };
    try { await fn(api); } catch (e) { await page.screenshot({ path: path.join(TMP, 'failed.png') }); console.error('screenshot: ' + path.join(TMP, 'failed.png')); throw e; }
    await page.waitForTimeout(300);
    const v = page.video();
    const tEnd = Date.now();
    await ctx.close();
    // the recording may start a little after the window opens, so the cut is measured back from the end
    const file = await v.path();
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
    segments.push({ file, ss: Math.max(0, dur - (tEnd - mark) / 1000 + 0.05) });
  }
  const card = (big, small, ms = 2800) => segment(undefined, async (s) => {
    await s.page.setContent(`<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#4a0a16,#750014 60%,#94122a);font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#fff">
      <div style="text-align:center;padding:0 60px"><div style="font-size:22px;letter-spacing:3px;text-transform:uppercase;opacity:.85;margin-bottom:18px">⚖ Law Reviewer</div>
      <div style="font-size:54px;font-weight:800;line-height:1.15">${big}</div><div style="font-size:26px;opacity:.9;margin-top:18px">${small}</div></div></body></html>`);
    await s.ready(); await s.wait(ms);
  });

  // ═════════ The teaser ═════════
  await card('Practice the bar essays', 'Graded against your guided answers, in minutes');

  // 1. Quiz master: the bank, AI-drafted rubrics, check and verify
  await segment(master.state, async (s) => {
    // the stand-in AI is named "test" on the page: show the name the real site uses
    const shown = ai.PROVIDERS.gemini.label + ' (' + ai.PROVIDERS.gemini.defaultModel + ')';
    await s.page.route(/\/api\/master\/(courses\/[^/]+\/questions|questions\/[^/]+\/rubric\/generate)$/, async (route) => {
      const res = await route.fetch(); const body = await res.json();
      (body.questions || []).forEach((q) => { if (q.rubricModel === 'test') q.rubricModel = shown; });
      if (body.model === 'test') body.model = shown;
      await route.fulfill({ response: res, json: body });
    });
    await s.page.goto(BASE + '/master#bank'); await s.page.waitForSelector('#bGen');
    await s.ready('Upload your bar questions with their guided answers');
    await s.wait(2200);
    await s.caption('The AI drafts a grading rubric from each guided answer');
    await s.click('#bGen', 300);
    await s.page.waitForSelector('#bApproveAll', { timeout: 30000 });
    await s.wait(1600);
    await s.caption('You check the key points and their weights');
    await s.click('[data-q]', 1200);
    await s.scrollTo('#rRows', 'start');
    await s.wait(2600);
    await s.caption('Then approve and verify it. Only approved questions go into quizzes.');
    await s.scrollTo('.approve-box', 'center');
    await s.click('#rVerified', 700);
    await s.click('.dialog .ft button:has-text("Save")', 1500);
  });
  // the other rubric approved too, and a quiz made (off camera)
  for (const q of (await master.get(`/master/courses/${courseId}/questions`)).questions) {
    if (q.rubricStatus !== 'approved') await master.post(`/master/questions/${q.id}/rubric`, { rubric: q.rubric, approve: true, verified: true });
  }
  const quiz = await master.post('/master/quizzes', { courseId, title: 'Conflict of Laws: Quiz 3', drawCount: 2, timeLimitMin: 60, focusWarnings: 2, focusAction: 'submit', blockCopyPaste: true, published: true });
  if (!quiz.ok) throw new Error('quiz: ' + JSON.stringify(quiz));

  // 2. Student: the quiz, written in ALAC form
  let attemptId = null;
  await segment(student.state, async (s) => {
    await s.page.goto(BASE + '/student#quizzes'); await s.page.waitForSelector('.card a.btn');
    await s.ready('Students join your course and take a quiz');
    await s.wait(1800);
    await s.click('.card a.btn', 1000);
    await s.page.waitForSelector('#screen-rules:not([hidden])');
    await s.caption('Every try draws a new set of questions from the bank');
    await s.wait(1500);
    await s.scrollTo('#agree', 'center');
    await s.click('#agree', 400);
    await s.click('#startBtn', 1200);
    await s.page.waitForSelector('#screen-quiz:not([hidden])');
    await s.caption('They write their essays in ALAC form, against the clock');
    const typeAnswer = async (fast) => {
      const text = await s.page.textContent('#qText');
      const q = Q.find((x) => text.startsWith(x.question.slice(0, 30)));
      if (fast) { await s.page.locator('#essay').fill(q.answer); await s.wait(1200); return; }
      await s.click('#essay', 200);
      const first = q.answer.split('\n\n').slice(0, 2).join('\n\n');
      await s.page.keyboard.type(first, { delay: 16 });
      await s.page.locator('#essay').fill(q.answer);
      await s.page.locator('#essay').dispatchEvent('input');
      await s.wait(900);
    };
    await typeAnswer(false);
    await s.caption('Answers are saved as they type');
    await s.wait(1200);
    await s.click('#nextBtn', 900);
    await typeAnswer(true);
    await s.page.locator('#essay').dispatchEvent('input');
    await s.caption('Hand in when done');
    await s.click('#submitBtn', 900);
    await s.click('.dialog .ft button:has-text("Hand in")', 1400);
    await s.page.waitForSelector('#screen-done:not([hidden])');
    attemptId = (await s.page.getAttribute('#doneResult', 'href')).split('id=')[1];
    await s.wait(1200);
  });
  await worker.drain();

  // 3. The result: score, key points, ALAC and feedback
  await segment(student.state, async (s) => {
    await s.page.goto(BASE + '/result?id=' + attemptId); await s.page.waitForSelector('.big-score');
    await s.ready('Graded against the guided answer, in minutes');
    await s.wait(3000);
    await s.caption('A score for Answer, Legal basis, Application and Conclusion');
    await s.scrollTo('.panel[id^=ans-]:has(h3:has-text("Marriage")) .alac', 'center');
    await s.wait(2800);
    await s.caption('Which key points they made or missed, and why');
    await s.scrollTo('.panel[id^=ans-]:has(h3:has-text("Marriage")) ul.kp', 'center');
    await s.wait(3200);
    await s.caption('What they did well, how to improve, and the guided answer');
    await s.scrollTo('.panel[id^=ans-]:has(h3:has-text("Marriage")) .grid2', 'center');
    await s.wait(2600);
    await s.caption('Not sure about a grade? They ask the quiz master to check it.');
    await s.wait(2400);
  });
  await card('Write like an examinee. Learn from every answer.', 'review.abnjworks.com', 3200);

  // ── put the pieces together (H.264, short fades) ──
  const parts = [];
  for (const [i, sg] of segments.entries()) {
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', sg.file]).toString().trim()) - sg.ss;
    const out = path.join(TMP, 'part-' + i + '.mp4');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(sg.ss), '-i', sg.file, '-vf',
      `fps=25,scale=${W}:${H},format=yuv420p,fade=t=in:st=0:d=0.3,fade=t=out:st=${Math.max(0, dur - 0.35).toFixed(2)}:d=0.3`,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '26', '-an', out]);
    parts.push(out);
  }
  const listFile = path.join(TMP, 'list.txt');
  fs.writeFileSync(listFile, parts.map((p) => "file '" + p + "'").join('\n'));
  const mp4 = path.join(OUT, 'teaser.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', mp4]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', process.env.POSTER_AT || '9', '-i', mp4, '-frames:v', '1', '-q:v', '80', path.join(OUT, 'teaser.webp')]);
  const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString().trim());
  console.log('teaser: ' + mp4 + ' (' + secs.toFixed(1) + ' s, ' + Math.round(fs.statSync(mp4).size / 1024) + ' KB)');
  await browser.close(); server.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

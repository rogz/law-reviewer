// Browser test of the quiz page: rules screen, typing and saving, alt-tab / tab-switch warnings, reload,
// hand-in on the warning after the last one, void mode, copy-paste block, and the timer.
// Uses a throw-away in-memory database and a fake AI, like test/run.js.
// Run with: npm run test:browser   (needs Playwright with Chromium: npm i -D playwright && npx playwright install chromium)
//
// Leaving the page is simulated: the page reads document.visibilityState and document.hasFocus(), which are
// replaced here (before the page's own scripts run) by values the test controls.
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'admin-pass-1';
['GEMINI_API_KEY', 'NVIDIA_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY'].forEach((k) => { delete process.env[k]; });
const { chromium } = require('playwright');
const db = require('../src/db');
const ai = require('../src/ai');
const worker = require('../src/worker');
const { createApp, ensureAdmin } = require('../server');

let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failures++; };

ai.setMock(async (messages) => {
  const sys = messages[0].content;
  const user = messages[1].content;
  if (sys.includes('preparing a grading rubric')) {
    return { conclusion: 'Valid.', key_points: [
      { part: 'answer', point: 'Valid: says it is valid', weight: 40 },
      { part: 'basis', point: 'Lex loci celebrationis applies', weight: 60 },
    ], alternatives: [] };
  }
  const ans = (/<student_answer>\n([\s\S]*)\n<\/student_answer>/.exec(user) || [])[1] || '';
  const ids = [...user.matchAll(/^(K\d+) \[[^\]]+\]: (\S+)/gm)];
  return {
    key_points: ids.map(([, id, word]) => ({ id, credit: ans.toLowerCase().includes(word.toLowerCase().replace(/:$/, '')) ? 'full' : 'none', evidence: ans.slice(0, 40), comment: 'ok' })),
    alac: { answer: 'a', basis: 'b', application: 'c', conclusion: 'd' }, strengths: ['s'], improvements: ['i'], feedback: 'Good effort.',
    alternative_answer: false, confidence: 0.9,
  };
});

// Runs in the page before its own scripts: lets the test hide the page or take focus away.
const INIT = () => {
  window.__t = { hidden: false, focused: true };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__t.hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__t.hidden });
  document.hasFocus = () => window.__t.focused;
};
const hide = (page) => page.evaluate(() => { window.__t.hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
const unhide = (page) => page.evaluate(() => { window.__t.hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
const blur = (page) => page.evaluate(() => { window.__t.focused = false; window.dispatchEvent(new Event('blur')); });
const refocus = (page) => page.evaluate(() => { window.__t.focused = true; window.dispatchEvent(new Event('focus')); });
const visible = (page, sel) => page.locator(sel).isVisible();

(async () => {
  await db.connect({ databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();
  try {
    // ── Set-up through the API: a course, 3 approved questions, a quiz with 2 warnings ──
    const caller = (c) => async (path, body) => (await c.request.post('/api' + path, { data: body || {}, headers: { 'X-Requested-With': 'fetch' } })).json();
    const adminCtx = await browser.newContext({ baseURL: BASE });
    const call = caller(adminCtx);
    const get = async (path) => (await adminCtx.request.get('/api' + path)).json();
    await call('/auth/login', { email: 'admin@test.local', password: 'admin-pass-1' });
    const course = await call('/master/courses', { name: 'Private International Law' });
    const joinCode = (await get('/master/courses')).courses[0].joinCode;
    const csv = 'QuestionID,Topic,Question,GuidedAnswer,Points\n' + [1, 2, 3].map((i) => `Q${i},Contracts,Question number ${i}?,Guided answer ${i}.,10`).join('\n');
    await call(`/master/courses/${course.id}/import`, { csv, save: true });
    for (const q of (await get(`/master/courses/${course.id}/questions`)).questions) {
      await call(`/master/questions/${q.id}/rubric/generate`);
      const fresh = (await get(`/master/courses/${course.id}/questions`)).questions.find((x) => x.id === q.id);
      await call(`/master/questions/${q.id}/rubric`, { rubric: fresh.rubric, approve: true });
    }
    const quiz = await call('/master/quizzes', { courseId: course.id, title: 'Warnings quiz', drawCount: 2, timeLimitMin: 30, focusWarnings: 2, focusAction: 'submit', blockCopyPaste: true, published: true });
    const voidQuiz = await call('/master/quizzes', { courseId: course.id, title: 'Void quiz', drawCount: 2, focusWarnings: 0, focusAction: 'void', published: true });
    ok(quiz.ok && voidQuiz.ok, 'set-up: course, approved questions and two quizzes');
    const ctx = await browser.newContext({ baseURL: BASE });
    await ctx.addInitScript(INIT);
    const stu = caller(ctx);
    ok((await stu('/auth/register', { name: 'Ana Santos', email: 'ana@test.local', password: 'student-pass' })).ok, 'student signs up');
    ok((await stu('/student/join', { code: joinCode })).ok, 'student joins the course');
    const anaId = (await get('/master/users')).users.find((u) => u.email === 'ana@test.local').id;
    await call('/master/users/' + anaId + '/credits', { credits: 4 });

    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // ── Rules screen ──
    await page.goto('/quiz?id=' + quiz.id);
    await page.locator('#screen-rules').waitFor();
    ok((await page.textContent('#rTitle')) === 'Warnings quiz' && (await page.textContent('#rCount')) === '2', 'rules screen shows the quiz and 2 questions');
    ok((await page.textContent('#ruleFocus')).includes('2 warnings'), 'rules say 2 warnings are allowed');
    ok((await page.textContent('#ruleCost')).includes('uses 1 credit'), 'rules say starting uses 1 credit');
    ok(await page.isDisabled('#startBtn'), 'Start is off until "I agree" is ticked');
    await page.check('#agree');
    await page.click('#startBtn');
    await page.locator('#screen-quiz').waitFor();
    ok(await visible(page, '#timer'), 'quiz started, timer shown');
    ok((await page.locator('#qnav button').count()) === 2, '2 question buttons');

    // ── Typing and saving ──
    await page.fill('#essay', 'Valid. Lex loci celebrationis applies here.');
    ok((await page.textContent('#wordCount')) === '6 words', 'word count');
    await page.click('#nextBtn');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent.includes('Saved'));
    ok((await page.textContent('#qHead')).startsWith('Question 2 of 2'), 'Next goes to question 2');
    ok(await page.locator('#qnav button[data-pos="1"].done').count() === 1, 'question 1 marked as answered');

    // ── Copy and paste are off ──
    await page.focus('#essay');
    await page.evaluate(() => { const e = new Event('paste', { bubbles: true, cancelable: true }); document.querySelector('#essay').dispatchEvent(e); window.__pasteBlocked = e.defaultPrevented; });
    ok(await page.evaluate(() => window.__pasteBlocked), 'pasting is blocked');
    ok((await page.textContent('#toast')).includes('Pasting is turned off'), 'pasting shows a message');

    // ── First time away: another tab ──
    await hide(page);
    await page.locator('#warnModal').waitFor();
    ok((await page.textContent('#warnTitle')).includes('warning 1 of 2'), 'tab switch: warning 1 of 2');
    await unhide(page);
    await page.waitForFunction(() => document.querySelector('#warnPill').textContent.includes('1 of 2'));
    ok(true, 'warnings pill shows 1 of 2');
    await page.click('#warnOk');
    await page.waitForTimeout(1000); // the page counts as back after 0.8 s in front

    // ── Second time away: another window in front for more than 1.5 s ──
    await blur(page);
    await page.waitForFunction(() => !document.querySelector('#warnModal').hidden, null, { timeout: 5000 });
    ok((await page.textContent('#warnTitle')).includes('warning 2 of 2'), 'other window in front: warning 2 of 2');
    ok((await page.textContent('#warnNext')).includes('last warning'), 'says it was the last warning');
    await refocus(page);
    await page.click('#warnOk');
    await page.waitForTimeout(1000);

    // ── A short loss of focus (browser pop-up) is not counted ──
    await blur(page);
    await page.waitForTimeout(500);
    await refocus(page);
    await page.waitForTimeout(1500);
    ok(await page.locator('#warnModal').isHidden(), 'focus lost for half a second: no warning');

    // ── Reload resumes the same attempt and is not counted ──
    await page.fill('#essay', 'Second answer text');
    await page.reload();
    await page.locator('#screen-quiz').waitFor();
    ok((await page.textContent('#warnPill')).includes('2 of 2'), 'reload: still 2 of 2 warnings (reload not counted)');
    await page.click('#qnav button[data-pos="1"]');
    ok((await page.inputValue('#essay')).startsWith('Valid. Lex loci'), 'reload: saved answer comes back');
    await page.click('#qnav button[data-pos="2"]');
    ok((await page.inputValue('#essay')) === 'Second answer text', 'reload: answer typed just before reloading was saved');

    // ── Third time away hands the quiz in ──
    await hide(page);
    await page.locator('#screen-done').waitFor();
    ok((await page.textContent('#doneTitle')) === 'Quiz handed in', 'third time away: quiz handed in');
    ok(await page.locator('#warnModal').isHidden(), 'no warning dialog left on screen');
    await unhide(page);

    // ── Result page ──
    await worker.drain();
    const resultHref = await page.getAttribute('#doneResult', 'href');
    await page.goto(resultHref);
    await page.locator('#ans-1').waitFor();
    const out = await page.textContent('#out');
    ok(/10 \/ 10/.test(out), 'result: full marks on the complete answer');
    ok(out.includes('Show the guided answer'), 'result: guided answer offered');

    // ── Printing a result: no buttons, the student's name, guided answers opened ──
    await page.evaluate(() => window.onbeforeprint && window.onbeforeprint());
    await page.emulateMedia({ media: 'print' });
    ok(await page.locator('#out .btn').first().isHidden() && await page.locator('.topbar').isHidden(), 'print: no menu or buttons on paper');
    ok(await page.locator('#out .print-only b').first().isVisible(), "print: the student's name is on top");
    ok(await page.locator('#out details[open] .answer-box.guided').first().isVisible(), 'print: the guided answer is opened');
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.onafterprint && window.onafterprint());
    ok(!(await page.locator('#out details[open]').count()), 'after printing, the guided answers fold back');
    ok(await page.locator('a[href="/seb-quit"]').count() === 0, 'outside Safe Exam Browser: no "Quit Safe Exam Browser" on the result');
    const sebCtx = await browser.newContext({ baseURL: BASE, storageState: await ctx.storageState(), userAgent: 'Mozilla/5.0 (Windows NT 10.0) SEB/3.7' });
    const sebPage = await sebCtx.newPage();
    await sebPage.goto(page.url());
    await sebPage.locator('#ans-1').waitFor();
    ok(await sebPage.locator('a.btn[href="/seb-quit"]').isVisible() && (await sebPage.textContent('#out')).includes('Print does nothing?'), 'in Safe Exam Browser: the result offers Quit Safe Exam Browser and how to print');
    // Safe Exam Browser on Mac: print() does nothing, so Print explains what to do
    await sebPage.evaluate(() => { window.print = () => {}; });
    await sebPage.click('#printBtn');
    await sebPage.locator('.dialog:has-text("Printing is not available here")').waitFor();
    ok(await sebPage.locator('.dialog .ft button:has-text("Quit Safe Exam Browser")').isVisible(), 'Mac Safe Exam Browser: Print that does nothing shows how to print instead');
    await sebPage.click('.dialog .ft button:has-text("Stay here")');
    // where printing works (Windows), no message
    await sebPage.evaluate(() => { window.print = () => { window.onbeforeprint(); window.onafterprint(); }; });
    await sebPage.click('#printBtn');
    await sebPage.waitForTimeout(1200);
    ok(!(await sebPage.locator('.dialog:has-text("Printing is not available here")').count()), 'where printing works, Print shows no message');
    await sebCtx.close();

    // ── Retake: choose the same questions as the last try ──
    await call('/master/quizzes', { id: quiz.id, courseId: course.id, title: 'Warnings quiz', drawCount: 2, timeLimitMin: 30, focusWarnings: 2, focusAction: 'submit', blockCopyPaste: true, maxAttempts: 0, published: true });
    const qids = (id) => db.many('SELECT question_id FROM answers WHERE attempt_id = $1 ORDER BY position', [id]).then((r) => r.map((x) => x.question_id).join());
    const prevTry = await db.one(`SELECT id FROM attempts WHERE quiz_id = $1 ORDER BY started_at DESC LIMIT 1`, [quiz.id]);
    await page.goto('/quiz?id=' + quiz.id);
    await page.locator('#screen-rules').waitFor();
    await page.locator('#rSet').waitFor();
    ok((await page.textContent('#rSet')).includes('Same questions as my last try (2 questions)'), 'retake: rules screen offers "Same questions as my last try"');
    ok(await page.isChecked('input[name=qset][value=new]'), 'retake: "New questions" is chosen by default');
    await page.check('input[name=qset][value=same]');
    await page.check('#agree');
    await page.click('#startBtn');
    await page.locator('#screen-quiz').waitFor();
    const sameTry = await db.one(`SELECT id FROM attempts WHERE quiz_id = $1 AND status = 'IN_PROGRESS'`, [quiz.id]);
    ok((await qids(sameTry.id)) === (await qids(prevTry.id)), 'retake with "same questions": the same questions in the same order');
    await call('/master/attempts/' + sameTry.id + '/hand-in', {});

    // ── Void mode: leaving once voids the quiz ──
    await page.goto('/quiz?id=' + voidQuiz.id);
    await page.check('#agree');
    await page.click('#startBtn');
    await page.locator('#screen-quiz').waitFor();
    ok(await page.locator('#warnPill').isHidden(), 'no warnings allowed: no warnings pill');
    await hide(page);
    await page.locator('#screen-done').waitFor();
    ok((await page.textContent('#doneTitle')) === 'Your quiz was voided', 'void mode: leaving voids the quiz');
    ok(await page.locator('#doneResult').isHidden(), 'voided: no result link');
    await unhide(page);

    // ── The quiz master lets the voided student continue ──
    const rp = await adminCtx.newPage();
    rp.on('pageerror', (e) => errors.push(e.message));
    await rp.goto('/master#results');
    await rp.locator('#rQuiz').waitFor();
    await rp.selectOption('#rQuiz', { label: 'Void quiz — ' + (await rp.locator('#rQuiz option', { hasText: 'Void quiz' }).textContent()).split(' — ')[1] });
    await rp.locator('[data-reopen]').waitFor();
    ok(await rp.locator('#rReopenAll').isVisible(), 'Results offer "Let all voided continue"');
    await rp.click('[data-reopen]');
    await rp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/reopen.png' : '/dev/null' }).catch(() => {});
    await rp.click('.dialog .ft button:has-text("Let them continue")');
    await rp.waitForFunction(() => !document.querySelector('[data-reopen]'));
    ok(true, 'Let continue: the quiz is no longer voided');
    // ── Results: All quizzes ──
    await rp.selectOption('#rQuiz', 'all');
    await rp.locator('th', { hasText: 'Quiz' }).waitFor();
    ok((await rp.locator('#rQuiz option').first().textContent()) === 'All quizzes' && await rp.locator('tbody tr', { hasText: 'Void quiz' }).count() > 0 && await rp.locator('tbody tr', { hasText: 'Warnings quiz' }).count() > 0,
      'Results: "All quizzes" lists the tries of every quiz with a Quiz column');
    await rp.fill('#rFind', 'void quiz');
    ok(await rp.locator('tbody tr:visible', { hasText: 'Warnings quiz' }).count() === 0 && await rp.locator('tbody tr:visible', { hasText: 'Void quiz' }).count() > 0, 'Results: search narrows the list');
    ok((await rp.getAttribute('a.btn:has-text("Download CSV")', 'href')) === '/api/master/results.csv', 'Results: Download CSV gives all results');
    await rp.close();
    await page.goto('/quiz?id=' + voidQuiz.id);
    await page.locator('#screen-quiz').waitFor();
    ok(await page.locator('#warnPill').isHidden(), 'the student is back in the same quiz');
    await hide(page);
    await page.locator('#screen-done').waitFor();
    await unhide(page);

    // ── Timer: the quiz is handed in at 0 ──
    await call('/master/quizzes', { id: voidQuiz.id, courseId: course.id, title: 'Void quiz', drawCount: 2, focusAction: 'record', timeLimitMin: 30, published: true });
    await page.goto('/quiz?id=' + voidQuiz.id);
    await page.check('#agree');
    await page.click('#startBtn');
    await page.locator('#screen-quiz').waitFor();
    await db.query(`UPDATE attempts SET deadline = now() + interval '3 seconds' WHERE status = 'IN_PROGRESS'`);
    await page.reload();
    await page.locator('#screen-done').waitFor({ timeout: 10000 });
    ok((await page.textContent('#doneText')).startsWith('Time ran out'), 'timer at 0: handed in automatically');

    // ── A quiz that needs Safe Exam Browser, opened in an ordinary browser ──
    const sebQuiz = await call('/master/quizzes', { courseId: course.id, title: 'SEB quiz', drawCount: 2, requireSeb: true, published: true });
    await page.goto('/quiz?id=' + sebQuiz.id);
    await page.locator('#screen-rules').waitFor();
    ok(await visible(page, '#sebBox'), 'SEB quiz in a normal browser: steps to open it in Safe Exam Browser');
    ok((await page.getAttribute('#sebOpen', 'href')).startsWith('seb://localhost:') && (await page.getAttribute('#sebOpen', 'href')).endsWith('/seb/' + sebQuiz.id + '.seb'), 'the button opens the quiz in Safe Exam Browser');
    await page.check('#agree');
    ok(await page.isDisabled('#startBtn'), 'Start stays off outside Safe Exam Browser');
    await page.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/seb-rules.png' : '/dev/null' }).catch(() => {});

    // ── Question bank: drag and drop a CSV ──
    const mp = await adminCtx.newPage();
    mp.on('pageerror', (e) => errors.push(e.message));
    await mp.goto('/master#bank');
    await mp.locator('#bRows').waitFor();
    const drop = (sel, name, text) => mp.evaluate(([sel, name, text]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], name, { type: name.endsWith('.csv') ? 'text/csv' : 'application/octet-stream' }));
      const el = document.querySelector(sel);
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, [sel, name, text]);
    const csv2 = 'QuestionID,Topic,Question,GuidedAnswer,Points\nQ9,Marriage,Dropped question?,Dropped answer.,10\n';
    const sample = await mp.request.get('/assets/sample-questions.csv');
    const sampleText = await sample.text();
    ok(sample.ok() && sampleText.includes('QuestionID,Topic,Question,GuidedAnswer,Points'), 'the sample CSV can be downloaded');
    await drop('#main', 'sample-questions.csv', sampleText);
    await mp.locator('#csvPreview .note').waitFor();
    ok((await mp.textContent('#csvPreview')).includes('2 of 2 questions are ready'), 'the sample CSV uploads as it is');
    await mp.click('.dialog .x');
    await drop('#main', 'more.csv', csv2);
    await mp.locator('#csvPreview .note').waitFor();
    ok((await mp.textContent('#csvDropText')) === 'more.csv', 'dropping a CSV on the page opens the upload box with that file');
    ok((await mp.textContent('#csvPreview')).includes('1 of 1 questions are ready'), 'the dropped file is previewed');
    await drop('#csvDrop', 'bank.xlsx', 'not a csv');
    await mp.waitForFunction(() => document.querySelector('#csvPreview').textContent.includes('CSV UTF-8'));
    ok(true, 'dropping an Excel file explains how to save it as CSV');
    await drop('#csvDrop', 'more.csv', csv2);
    await mp.waitForFunction(() => document.querySelector('#csvPreview').textContent.includes('ready to add'));
    await mp.click('#csvSave');
    await mp.waitForFunction(() => document.querySelector('#bRows').textContent.includes('Dropped question?'));
    ok(true, 'dropped questions are added to the bank');

    // ── Rubrics: make with AI, approve all at once, then verify one by one ──
    const q9 = () => mp.locator('#bRows tr', { hasText: 'Dropped question?' });
    await mp.click('#bGen');
    await mp.locator('#bApproveAll').waitFor();
    ok((await q9().textContent()).includes('Check rubric'), 'the new rubric waits to be checked');
    await mp.click('#bApproveAll');
    const confirmText = await mp.textContent('.dialog .bd');
    ok(!/[<>]/.test(confirmText) && confirmText.includes('Verify later'), 'the Approve all box reads as plain words (no code)');
    await mp.click('.dialog .ft button:has-text("Approve all")');
    await mp.waitForFunction(() => /Verify later/i.test([...document.querySelectorAll('#bRows tr')].find((r) => r.textContent.includes('Dropped question?')).textContent));
    ok(!(await mp.locator('#bApproveAll').count()), 'Approve all: rubrics approved and marked "Verify later"');
    await mp.selectOption('#bState', 'unverified');
    ok((await q9().count()) === 1 && (await mp.$$eval('#bRows tr', (rs) => rs.every((r) => /Verify later/i.test(r.textContent)))), 'the "Verify later" filter lists only those');
    await q9().locator('[data-q]').click();
    await mp.locator('#rVerified').waitFor();
    ok((await mp.isChecked('#rApproved')) && !(await mp.isChecked('#rVerified')), 'the question shows Approved ticked, Verified not yet');
    await mp.click('#rApproved');
    ok(!(await mp.isChecked('#rVerified')), 'unticking Approved also unticks Verified');
    await mp.click('#rVerified');
    ok(await mp.isChecked('#rApproved'), 'ticking Verified also ticks Approved');
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/rubric-checks.png' : '/dev/null' }).catch(() => {});
    await mp.click('.dialog .ft button:has-text("Save")');
    await mp.waitForFunction(() => !document.querySelector('.dialog') && document.querySelector('#bRows'));
    await mp.selectOption('#bState', '');
    await mp.waitForFunction(() => /Verified/.test([...document.querySelectorAll('#bRows tr')].find((r) => r.textContent.includes('Dropped question?')).textContent));
    ok(true, 'saved with Verified ticked: the question shows Verified');
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/bank.png' : '/dev/null' }).catch(() => {});

    // ── Profile: nickname and photo ──
    await mp.click('#profileBtn');
    await mp.fill('#pfNick', 'Teacher Rog');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await mp.setInputFiles('#pfFile', { name: 'me.png', mimeType: 'image/png', buffer: png });
    await mp.locator('#pfAv img').waitFor();
    ok(await mp.locator('#profileBtn img.avatar-img').count() === 1 && await mp.locator('#meAvatar img').count() === 1, 'a chosen photo shows in the top bar and side menu right away');
    await mp.click('.dialog .ft button:has-text("Save profile")');
    await mp.waitForFunction(() => document.querySelector('#profileBtn').textContent.includes('Teacher Rog'));
    ok((await mp.textContent('#meName')) === 'Teacher Rog', 'the nickname shows in the top bar and side menu');
    await mp.goto('/master#home');
    await mp.locator('.dash-hero h1').waitFor();
    ok((await mp.textContent('.dash-hero h1')).includes('Teacher Rog'), 'the dashboard greets you by nickname');
    ok(await mp.locator('#profileBtn img.avatar-img').evaluate((i) => i.complete && i.naturalWidth === 256), 'the photo is saved as a small square and loads after a reload');
    await mp.click('#profileBtn');
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/profile.png' : '/dev/null' }).catch(() => {});
    await mp.click('#pfDrop');
    await mp.waitForFunction(() => !document.querySelector('#profileBtn img'));
    ok(true, 'removing the photo goes back to the first letter');
    await mp.click('.dialog .x');

    // ── Browse courses: a student asks to join, the quiz master approves ──
    const longDesc = 'Finals review on negotiable instruments, insurance and transportation. ' + 'It covers corporation law, partnership, agency, trust, sales, credit transactions and banking. '.repeat(4) + 'THE END.';
    await call('/master/courses', { name: 'Commercial Law II', description: longDesc });
    // add a picture through the course editor
    await mp.goto('/master#courses');
    const cl2Card = () => mp.locator('.mcourse', { hasText: 'Commercial Law II' });
    await cl2Card().locator('.mc-more').waitFor();
    ok(await cl2Card().locator('.mc-desc').evaluate((d) => d.scrollHeight > d.clientHeight + 2), 'Courses page: a long description is cut to a few lines');
    await cl2Card().locator('.mc-more').click();
    ok((await cl2Card().locator('.mc-more').textContent()) === 'Show less' && await cl2Card().locator('.mc-desc').evaluate((d) => d.scrollHeight <= d.clientHeight + 2), 'Courses page: Read more shows all of it');
    await cl2Card().locator('[data-edit]').click();
    await mp.setInputFiles('#cImgFile', { name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
    await mp.locator('#cImgPrev img').waitFor();
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/course-edit.png' : '/dev/null' }).catch(() => {});
    await mp.click('.dialog .ft button:has-text("Save")');
    await cl2Card().locator('img.cover').waitFor();
    ok(await cl2Card().locator('img.cover').evaluate((i) => i.complete && i.naturalWidth === 960 && i.naturalHeight === 540), 'course picture added in the editor: saved as 960 × 540 and shown in the Courses list');
    const sp = await ctx.newPage();
    sp.on('pageerror', (e) => errors.push(e.message));
    await sp.goto('/student#browse');
    const cl2 = () => sp.locator('#browseCards .course-card', { hasText: 'Commercial Law II' });
    await cl2().waitFor();
    ok(await cl2().locator('img.cover').count() === 1 && await sp.locator('#browseCards .course-card', { hasText: 'Private International Law' }).locator('.cover.ph').count() === 1, 'Browse courses shows the picture, or initials when there is none');
    ok((await cl2().textContent()).includes('Finals review') && (await cl2().locator('[data-ask]').textContent()) === 'Ask to join', 'Browse courses lists the course with Ask to join');
    ok(await cl2().locator('.read-more').isVisible() && !(await sp.locator('#browseCards .course-card', { hasText: 'Private International Law' }).locator('.read-more').count()), 'a long description shows "Read more"');
    await cl2().locator('.read-more').click();
    ok((await sp.textContent('.course-detail')).includes('THE END.'), 'Read more shows the whole description');
    await sp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/course-detail.png' : '/dev/null' }).catch(() => {});
    await sp.click('.dialog .ft button:has-text("Close")');
    await cl2().locator('[data-ask]').click();
    await sp.fill('#reqMsg', 'Section B, Saturday class');
    await sp.click('.dialog .ft button:has-text("Send request")');
    await sp.waitForFunction(() => [...document.querySelectorAll('#browseCards .course-card')].some((c) => c.textContent.includes('Commercial Law II') && c.textContent.includes('Request sent')));
    ok(true, 'after asking, the card says "Request sent"');
    await sp.fill('#browseSearch', 'commercial');
    ok((await sp.locator('#browseCards .course-card').count()) === 1, 'searching the course list');
    await sp.fill('#browseSearch', '');
    await sp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/browse.png' : '/dev/null' }).catch(() => {});

    await mp.goto('/master#courses'); await mp.reload();
    await mp.locator('#joinRequests').waitFor();
    ok((await mp.textContent('#bRequests')) === '1', 'the Courses menu shows 1 request');
    ok((await mp.textContent('#joinRequests')).includes('Section B, Saturday class'), "the quiz master sees the student's note");
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/requests.png' : '/dev/null' }).catch(() => {});
    await mp.click('#joinRequests [data-req="approve"]');
    await mp.waitForFunction(() => !document.querySelector('#joinRequests'));
    ok(true, 'approved: the request list is cleared');
    await sp.goto('/student#quizzes'); await sp.reload();
    await sp.locator('#tab-quizzes .panel h2', { hasText: 'Commercial Law II' }).waitFor();
    ok(true, 'the course now shows on the student\'s quizzes page');
    // ── Move questions uploaded into the wrong course ──
    await mp.goto('/master#bank');
    await mp.locator('#bRows tr').first().waitFor();
    await mp.click('#bImport');
    ok(await mp.locator('#csvCourse option').count() >= 2, 'the upload box says which course the questions go into');
    await mp.click('.dialog .x');
    await mp.fill('#bSearch', 'Dropped');
    await mp.click('#bMove');
    await mp.selectOption('#mvTo', { label: 'Commercial Law II' });
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/move.png' : '/dev/null' }).catch(() => {});
    await mp.click('.dialog .ft button:has-text("Move")');
    await mp.waitForFunction(() => !document.querySelector('#bRows').textContent.includes('Dropped question?'));
    await mp.selectOption('#bCourse', { label: 'Commercial Law II' });
    await mp.waitForFunction(() => document.querySelector('#bRows').textContent.includes('Dropped question?'));
    ok(true, 'Move to another course: the question is now in the other course');
    // ── "Added" filter and Download rubrics of the filtered list ──
    await mp.selectOption('#bAdded', '1');
    await mp.fill('#bSearch', 'Dropped');
    const nAll = await mp.evaluate(() => document.querySelectorAll('#bRows tr').length);
    ok(['Download rubrics (1)', 'Download rubrics'].includes((await mp.textContent('#bRubDown')).trim()) && nAll === 1, 'the Added filter and search narrow the list to the new question');
    const [dlFile] = await Promise.all([mp.waitForEvent('download'), mp.click('#bRubDown')]);
    const dlText = require('fs').readFileSync(await dlFile.path(), 'utf8');
    ok(dlText.split(/\r?\n/).filter((l) => l.trim()).length >= 2 && dlText.includes('Dropped question?') && dlFile.suggestedFilename().endsWith('rubrics.csv'),
      'Download rubrics: only the question in the list');
    await mp.selectOption('#bAdded', '');
    await mp.fill('#bSearch', '');
    // ── Rubrics spreadsheet: upload a rubric written in Excel ──
    const dropCode = (await mp.locator('#bRows tr', { hasText: 'Dropped question?' }).locator('td').first().textContent()).trim();
    const rubricCsv = 'QuestionID,Topic,Question,Part,KeyPoint,Weight,Conclusion,Alternatives,Notes,Status\n'
      + dropCode + ',,,Answer,Says yes,30,Yes.,,,\n' + dropCode + ',,,Legal basis,Cites the rule,70,,,,\n';
    await mp.click('#bRubUp');
    await mp.setInputFiles('#rbFile', { name: 'rubrics.csv', mimeType: 'text/csv', buffer: Buffer.from(rubricCsv) });
    await mp.locator('#rbPreview table').waitFor();
    ok((await mp.textContent('#rbSave')) === 'Save 1 rubric' && (await mp.textContent('#rbPreview')).includes('1 rubric will be updated'), 'Upload rubrics: the preview shows the 1 rubric to update');
    await mp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/rubrics-upload.png' : '/dev/null' }).catch(() => {});
    await mp.click('#rbSave');
    await mp.locator('#bRows tr', { hasText: 'Dropped question?' }).locator('.tag', { hasText: 'Approved' }).waitFor();
    ok(true, 'Upload rubrics: the rubric is saved and approved');
    await sp.close();
    await mp.close();

    // ── Buying credits online (PayMongo stood in for by a fake) ──
    {
      const realFetch = global.fetch;
      const pm = { paid: false, id: null };
      global.fetch = async (url, opts) => {
        const u = String(url);
        if (!u.startsWith('https://api.paymongo.com/')) return realFetch(url, opts);
        const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (opts && opts.method === 'POST') {
          pm.returnUrl = JSON.parse(opts.body).data.attributes.success_url;
          return json({ data: { id: 'cs_b1', attributes: { checkout_url: BASE + '/assets/logo.svg?fake-paymongo', livemode: false } } });
        }
        return json({ data: { id: 'cs_b1', attributes: { status: 'active', payments: pm.paid ? [{ id: 'pay_b1', attributes: { status: 'paid', amount: 20000, source: { type: 'gcash' } } }] : [] } } });
      };
      process.env.PAYMONGO_SECRET_KEY = 'sk_test_fake';
      const ap = await adminCtx.newPage();
      ap.on('pageerror', (e) => errors.push(e.message));
      await ap.goto('/master#settings');
      await ap.locator('#sPay').waitFor();
      ok((await ap.textContent('.note.info')).includes('Test mode'), 'Site settings say PayMongo is in test mode');
      await ap.check('#sPay');
      await ap.locator('#pkTable .pk-price').nth(1).fill('200');
      await ap.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/pay-settings.png' : '/dev/null', fullPage: true }).catch(() => {});
      await ap.click('#sSave');
      await ap.waitForFunction(() => /Saved/.test(document.body.textContent));
      ok(true, 'online payment turned on with prices');

      const bp = await ctx.newPage();
      bp.on('pageerror', (e) => errors.push(e.message));
      // With no credits, the quiz page shows 0 credits left and a Buy credits button
      const w0 = await get('/master/users/' + anaId + '/credits');
      if (w0.credits || w0.dayPasses) await call('/master/users/' + anaId + '/credits', { credits: -w0.credits, dayPasses: -w0.dayPasses });
      const payQuiz = await call('/master/quizzes', { courseId: course.id, title: 'Credit quiz', drawCount: 2, published: true });
      await bp.goto('/quiz?id=' + payQuiz.id);
      await bp.locator('#screen-rules').waitFor();
      ok((await bp.textContent('#rCredits')).trim() === '0' && (await bp.textContent('#rCreditsLbl')).includes('Credits left'), 'quiz page shows "0 credits left"');
      ok((await bp.textContent('#rBlocked')).includes('no credits') && await visible(bp, '#rBlocked a[href="/student#quizzes"]'), 'quiz page says why and shows Buy credits');
      await bp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/no-credits.png' : '/dev/null' }).catch(() => {});
      await bp.click('#rBlocked a');
      await bp.waitForURL(/\/student/);
      await bp.locator('#buyBtn').waitFor();
      const before = Number((await bp.locator('#wallet .stat b').first().textContent()).trim());
      await bp.click('#buyBtn');
      await bp.locator('.shop [data-buy]').first().waitFor();
      ok((await bp.textContent('.shop')).includes('₱200'), 'Buy credits shows the choices and prices');
      ok((await bp.textContent('.shop-col:first-child')).includes('5 credits') && !(await bp.textContent('.shop-col:first-child')).includes('day pass') && (await bp.textContent('.shop-col:last-child')).includes('1 day pass'), 'credits on the left, day passes on the right');
      await bp.screenshot({ path: process.env.SHOT_DIR ? process.env.SHOT_DIR + '/shop.png' : '/dev/null' }).catch(() => {});
      await Promise.all([bp.waitForURL(/fake-paymongo/), bp.locator('.shop [data-buy]', { hasText: '5 credits' }).click()]);
      ok(true, 'choosing one goes to PayMongo\'s page');
      pm.paid = true;
      await bp.goto(pm.returnUrl);
      await bp.locator('.dialog h2', { hasText: 'Payment received' }).waitFor({ timeout: 15000 });
      ok((await bp.textContent('.dialog')).includes('5 credits'), 'back from PayMongo: "Payment received, 5 credits added"');
      await bp.click('.dialog .ft button:has-text("OK")');
      ok(Number((await bp.locator('#wallet .stat b').first().textContent()).trim()) === before + 5, 'the credits show right away');
      await bp.close(); await ap.close();
      global.fetch = realFetch;
      delete process.env.PAYMONGO_SECRET_KEY;
    }

    ok(errors.length === 0, 'no script errors on the pages' + (errors.length ? ': ' + errors.join(' | ') : ''));
  } catch (e) {
    console.error(e);
    failures++;
  } finally {
    await browser.close();
    server.close();
    await db.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();

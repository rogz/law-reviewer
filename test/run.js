// Test of the whole site's server side with a throw-away in-memory database and a fake AI.
// Run with: npm test   (TEST_DATABASE_URL=postgres://… to use a real, empty PostgreSQL database)
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'admin-pass-1';
['GEMINI_API_KEY', 'NVIDIA_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FAKE'].forEach((k) => { delete process.env[k]; });
const db = require('../src/db');
const payments = require('../src/payments');
const ai = require('../src/ai');
const grading = require('../src/grading');
const worker = require('../src/worker');
const { createApp, ensureAdmin } = require('../server');

let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failures++; };

// Fake AI: a rubric from the guided answer, and grading that gives "full" when the student's answer
// contains the first word of the key point, "partial" for "maybe", else "none".
let aiCalls = 0;
let aiBroken = false;
const aiCallsMockHolder = {};
ai.setMock(aiCallsMockHolder.fn = async (messages) => {
  aiCalls++;
  if (aiBroken) throw new Error('provider down');
  const sys = messages[0].content;
  const user = messages[1].content;
  if (sys.includes('preparing a grading rubric')) {
    return { conclusion: 'The contract is valid.', key_points: [
      { part: 'answer', point: 'Valid: says the contract is valid', weight: 20 },
      { part: 'basis', point: 'Lex loci celebrationis governs formal validity (Art. 17)', weight: 50 },
      { part: 'conclusion', point: 'Therefore enforceable here', weight: 30 },
    ], alternatives: [] };
  }
  const ans = (/<student_answer>\n([\s\S]*)\n<\/student_answer>/.exec(user) || [])[1] || '';
  const ids = [...user.matchAll(/^(K\d+) \[[^\]]+\]: (\S+)/gm)];
  return {
    key_points: ids.map(([, id, word]) => ({ id, credit: ans.toLowerCase().includes(word.toLowerCase().replace(/:$/, '')) ? 'full' : /maybe/i.test(ans) ? 'partial' : 'none', evidence: ans.slice(0, 40), comment: 'ok' })),
    alac: { answer: 'a', basis: 'b', application: 'c', conclusion: 'd' }, strengths: ['s'], improvements: ['i'], feedback: 'Good effort.',
    alternative_answer: /alternative/i.test(ans), confidence: 0.9,
  };
});

function client(base) {
  const jar = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
  const keep = (res) => (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
    const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1);
  });
  const call = async (path, body, headers) => {
    const res = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie(), ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    keep(res);
    const ct = res.headers.get('content-type') || '';
    return ct.includes('json') ? res.json() : { ok: res.ok, text: await res.text() };
  };
  /** Opens a page (not the API), e.g. as Safe Exam Browser with its headers. */
  call.page = async (path, headers) => { const res = await fetch(base + path, { headers: { Cookie: cookie(), ...(headers || {}) }, redirect: 'manual' }); keep(res); return res; };
  call.jar = jar;
  return call;
}

(async () => {
  await db.connect(process.env.TEST_DATABASE_URL ? { databaseUrl: process.env.TEST_DATABASE_URL } : { databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  try {
    // ── Scoring is worked out from the weights ──
    const rub = grading.normalizeRubric({ key_points: [{ part: 'answer', point: 'a', weight: 20 }, { part: 'basis', point: 'b', weight: 80 }] });
    const s = grading.score(rub, { key_points: [{ id: 'K1', credit: 'full' }, { id: 'K2', credit: 'partial' }] }, 10);
    ok(s.pointsEarned === 6, 'score: full 20 + half of 80 = 60% of 10 points = 6');
    ok(s.grading.alac.find((x) => x.part === 'basis').pct === 50 && s.grading.alac.find((x) => x.part === 'application').pct === null, 'ALAC parts: basis 50%, application not in rubric');
    ok(ai.parseJsonReply('Sure!\n```json\n{"a": 1}\n```') && ai.parseJsonReply('Sure!\n```json\n{"a": 1}\n```').a === 1, 'JSON is read from a fenced reply');

    // ── Sign in, course, bank ──
    const admin = client(BASE);
    ok((await admin('/auth/login', { email: 'admin@test.local', password: 'wrong' })).ok === false, 'wrong password refused');
    ok((await admin('/auth/login', { email: 'admin@test.local', password: 'admin-pass-1' })).ok, 'admin signs in');
    const c = await admin('/master/courses', { name: 'Private International Law' });
    ok(c.ok, 'course created');
    const courses = (await admin('/master/courses')).courses;
    const joinCode = courses[0].joinCode;
    ok(/^[A-Z2-9]{6}$/.test(joinCode), 'course has a join code');

    const csv = 'QuestionID,Topic,Question,GuidedAnswer,Points\n' +
      [1, 2, 3, 4, 5, 6].map((i) => `PIL-00${i},${i <= 3 ? 'Contracts' : 'Marriage'},"Question ${i}, with a comma?","Guided answer ${i}.",${i === 6 ? 20 : 10}`).join('\n') +
      '\nPIL-BAD,Contracts,No answer here,,10\n';
    const prev = await admin(`/master/courses/${c.id}/import`, { csv });
    ok(prev.ok && prev.good === 6 && prev.preview.length === 7 && prev.preview[6].problems.length, 'CSV preview: 6 good, 1 with a problem');
    const imp = await admin(`/master/courses/${c.id}/import`, { csv, save: true });
    ok(imp.added === 6 && imp.skipped === 1, 'CSV import saves the 6 good questions');
    const again = await admin(`/master/courses/${c.id}/import`, { csv, save: true });
    ok(again.updated === 6 && again.added === 0, 'importing again updates by QuestionID');
    let qs = (await admin(`/master/courses/${c.id}/questions`)).questions;
    ok(qs.length === 6 && qs[0].qcode === 'PIL-001' && qs[0].question.includes(','), 'questions listed with their IDs');

    // ── Rubrics ──
    for (const q of qs) {
      const g = await admin(`/master/questions/${q.id}/rubric/generate`, {});
      if (!g.ok) ok(false, 'rubric generate: ' + g.error);
    }
    qs = (await admin(`/master/courses/${c.id}/questions`)).questions;
    ok(qs.every((q) => q.rubricStatus === 'draft' && q.rubric.key_points.length === 3), 'rubrics generated as drafts');
    const tg = await admin(`/master/questions/${qs[0].id}/test-grade`, { answer: 'Valid. Lex loci applies here. Therefore yes.' });
    ok(tg.ok && tg.pointsEarned === 10, 'test grading a sample answer: full marks');
    // one by one: approved and verified
    await admin(`/master/questions/${qs[0].id}/rubric`, { rubric: qs[0].rubric, approve: true, verified: true });
    // bulk: PIL-002..005 approved, not verified; PIL-006 has no rubric, so it is left out
    await db.query(`UPDATE questions SET rubric = NULL, rubric_status = 'none' WHERE id = $1`, [qs[5].id]);
    const bulk = await admin(`/master/courses/${c.id}/rubrics/approve-all`, {});
    ok(bulk.ok && bulk.approved === 4, 'bulk approve: the 4 waiting rubrics approved');
    let qv = (await admin(`/master/courses/${c.id}/questions`)).questions;
    ok(qv[0].rubricVerified && qv.slice(1, 5).every((q) => q.rubricStatus === 'approved' && !q.rubricVerified) && qv[5].rubricStatus === 'none',
      'bulk-approved rubrics are "verify later"; the one approved alone is verified');
    ok((await admin('/master/overview')).counts.unverified === 4, 'dashboard counts rubrics to verify');
    await admin(`/master/questions/${qs[1].id}/rubric`, { rubric: qs[1].rubric, approve: true, verified: true });
    await admin(`/master/questions/${qs[2].id}/rubric`, { rubric: qs[2].rubric, approve: false, verified: true });
    qv = (await admin(`/master/courses/${c.id}/questions`)).questions;
    ok(qv[1].rubricVerified && qv[2].rubricStatus === 'draft' && !qv[2].rubricVerified, 'verify one later; verified without approved is not possible');
    const ed = await admin('/master/questions', { id: qs[1].id, qcode: qs[1].qcode, topic: qs[1].topic, question: qs[1].question + ' (edited)', guidedAnswer: qs[1].guidedAnswer, points: qs[1].points });
    qv = (await admin(`/master/courses/${c.id}/questions`)).questions;
    ok(ed.rubricNeedsCheck && qv[1].rubricStatus === 'draft' && !qv[1].rubricVerified, 'editing the question clears approved and verified');
    for (const q of qs.slice(0, 5)) await admin(`/master/questions/${q.id}/rubric`, { rubric: q.rubric, approve: true });
    await db.query(`UPDATE questions SET question = $2 WHERE id = $1`, [qs[1].id, qs[1].question]);
    const bad = await admin(`/master/questions/${qs[0].id}/rubric`, { rubric: { key_points: [] } });
    ok(!bad.ok, 'an empty rubric is refused');

    // ── All rubrics in one spreadsheet: download, edit, upload ──
    {
      const { parseCsv, toCsv } = require('../src/util');
      const saved = await db.many('SELECT id, rubric, rubric_status, rubric_verified, rubric_model FROM questions WHERE course_id = $1', [c.id]);
      const dl = await admin(`/master/courses/${c.id}/rubrics.csv`);
      const grid = parseCsv(dl.text).filter((r) => r.some((x) => x !== ''));
      const kpCount = qs.slice(0, 5).reduce((n, q) => n + q.rubric.key_points.length, 0);
      ok(grid[0].join() === 'QuestionID,Topic,Question,GuidedAnswer,Part,KeyPoint,Weight,Conclusion,Alternatives,Notes,Status' && grid.length === 1 + kpCount + 1,
        'rubrics CSV: one row per key point, plus an empty row for the question without a rubric');
      ok(grid.some((r) => r[0] === qs[5].qcode && r[5] === '' && r[3] === qs[5].guidedAnswer && r[3]), 'rubrics CSV: the question without a rubric has a row to fill in, with its guided answer');
      const part = await admin(`/master/courses/${c.id}/rubrics.csv`, { ids: [qs[5].id, qs[0].id] });
      const pGrid = parseCsv(part.text).filter((r) => r.some((x) => x !== ''));
      ok(new Set(pGrid.slice(1).map((r) => r[0])).size === 2 && pGrid.slice(1).every((r) => [qs[0].qcode, qs[5].qcode].includes(r[0])), 'rubrics CSV of chosen questions only (the filtered list)');
      const qlist = (await admin(`/master/courses/${c.id}/questions`)).questions;
      ok(qlist.every((q) => q.createdAt), 'questions say when they were added (for the "Added" filter)');
      const same = await admin(`/master/courses/${c.id}/rubrics/import`, { csv: dl.text });
      ok(same.ok && same.changes === 0 && same.preview.filter((i) => i.state === 'same').length === 5 && same.preview.find((i) => i.qcode === qs[5].qcode).state === 'empty',
        'uploading it unchanged: nothing to update');
      // edit: a weight in PIL-001, a new key point in PIL-003, a rubric for PIL-006, a bad Part in PIL-004, an unknown ID
      const rows = grid.map((r) => r.slice());
      const firstOf = (code) => rows.findIndex((r) => r[0] === code);
      rows[firstOf(qs[0].qcode)][6] = '55';
      rows.splice(firstOf(qs[2].qcode) + 1, 0, [qs[2].qcode, '', '', '', 'Application', 'Applies the rule to the spouses', '10', '', '', '', '']);
      const r6 = rows[firstOf(qs[5].qcode)];
      r6[4] = 'Answer'; r6[5] = 'Says the marriage is valid'; r6[6] = '40'; r6[7] = 'Valid.'; r6[8] = 'Void, if the court finds bad faith | Voidable';
      rows.push([qs[5].qcode, '', '', '', 'Legal basis', 'Article 26 of the Family Code', '60', '', '', '', '']);
      rows[firstOf(qs[3].qcode)][4] = 'Something';
      rows.push(['NOPE-9', '', '', '', 'Answer', 'x', '10', '', '', '', '']);
      const csv = toCsv(rows);
      const pv = await admin(`/master/courses/${c.id}/rubrics/import`, { csv });
      const st = (code) => pv.preview.find((i) => i.qcode === code);
      ok(pv.changes === 3 && st(qs[0].qcode).state === 'changed' && st(qs[2].qcode).state === 'changed' && st(qs[5].qcode).state === 'new' && st(qs[1].qcode).state === 'same',
        'preview: 2 changed, 1 new, the rest unchanged');
      ok(st(qs[3].qcode).state === 'problem' && /Part must be/.test(st(qs[3].qcode).problems[0]) && st('NOPE-9').state === 'problem', 'preview: a wrong Part and an unknown ID are problems');
      const sv = await admin(`/master/courses/${c.id}/rubrics/import`, { csv, save: true, approve: true });
      ok(sv.ok && sv.saved === 3 && sv.problems === 2, 'saving updates only the 3 changed rubrics');
      const after = new Map((await admin(`/master/courses/${c.id}/questions`)).questions.map((q) => [q.qcode, q]));
      const q6 = after.get(qs[5].qcode);
      ok(after.get(qs[0].qcode).rubric.key_points[0].weight === 55 && after.get(qs[2].qcode).rubric.key_points.length === qs[2].rubric.key_points.length + 1,
        'the new weight and the new key point are saved');
      ok(q6.rubricStatus === 'approved' && !q6.rubricVerified && q6.rubric.key_points[1].part === 'basis' && q6.rubric.alternatives.length === 2 && q6.rubric.conclusion === 'Valid.',
        'a rubric written in the spreadsheet: approved (verify later), parts, alternatives and conclusion read');
      ok(after.get(qs[3].qcode).rubric.key_points[0].part === qs[3].rubric.key_points[0].part, 'a rubric with a problem is left as it was');
      for (const r of saved) await db.query('UPDATE questions SET rubric = $2, rubric_status = $3, rubric_verified = $4, rubric_model = $5 WHERE id = $1', [r.id, r.rubric && JSON.stringify(r.rubric), r.rubric_status, r.rubric_verified, r.rubric_model]);
    }

    // ── Quiz: draw 3 from the approved pool (5 approved; PIL-006 not approved) ──
    const quiz = await admin('/master/quizzes', { courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, timeLimitMin: 30, focusWarnings: 2, focusAction: 'submit', published: true });
    ok(quiz.ok, 'quiz saved');
    const ql = (await admin('/master/quizzes')).quizzes[0];
    ok(ql.poolSize === 5 && ql.perStudent === 3, 'pool counts only approved questions; 3 per student');

    // ── Student ──
    const stu = client(BASE);
    ok((await stu('/auth/register', { name: 'Ana Santos', email: 'ana@test.local', password: 'student-pass' })).ok, 'student signs up');
    ok(!(await stu('/student/start', { quizId: quiz.id })).ok, 'cannot start before joining the course');
    ok((await stu('/student/join', { code: joinCode.toLowerCase() })).ok, 'joins with the code (any letter case)');
    const home = await stu('/student/home');
    ok(home.quizzes.length === 1 && home.quizzes[0].status === 'open', 'quiz shows on the dashboard');
    // ── Credits and day passes ──
    const noCred = await stu('/student/start', { quizId: quiz.id });
    ok(noCred.code === 'NO_CREDITS', 'no credits: cannot start a quiz');
    ok((await stu('/student/home')).wallet.canStart === false, 'dashboard says there are no credits');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: 'GCash 0917 000 0000' });
    ok((await stu('/student/start', { quizId: quiz.id })).error.includes('GCash 0917'), 'the "how to buy" text is shown');
    const anaId = (await admin('/master/users')).users.find((u) => u.email === 'ana@test.local').id;
    ok((await admin('/master/users/' + anaId + '/credits', { credits: 2, dayPasses: 1, note: 'GCash ref 123' })).ok, 'admin adds 2 credits and 1 day pass');
    ok(!(await admin('/master/users/' + anaId + '/credits', { credits: -5 })).ok, 'cannot take away more than the student has');
    ok((await stu('/master/users/' + anaId + '/credits', { credits: 50 })).code === 'FORBIDDEN', 'students cannot give themselves credits');
    {
      const all = (await admin('/master/users')).users;
      ok(all.every((u) => u.created_at), 'accounts list has the sign-up date (for sorting)');
      const staffId = all.find((u) => u.role !== 'student').id;
      ok((await admin('/master/credits/batch', { ids: [anaId, staffId], credits: 1 })).code === 'NOT_STUDENT', 'batch: staff accounts cannot be ticked');
      ok((await admin('/master/credits/batch', { ids: [anaId], credits: 0 })).code === 'NOTHING', 'batch: nothing to give is refused');
      ok((await admin('/master/credits/batch', { ids: [], credits: 1 })).code === 'NONE', 'batch: no one ticked is refused');
      ok((await stu('/master/credits/batch', { ids: [anaId], credits: 50 })).code === 'FORBIDDEN', 'batch: students cannot use it');
      const before = (await admin('/master/users/' + anaId + '/credits')).credits;
      const bx = await admin('/master/credits/batch', { ids: [anaId, anaId], credits: 3, dayPasses: 1, passDays: 7, note: 'Batch test' });
      const after = await admin('/master/users/' + anaId + '/credits');
      ok(bx.ok && bx.count === 1 && after.credits === before + 3 && after.longPasses.includes(7) && after.log[0].note === 'Batch test', 'batch: credits and a 7-day pass given once each, with a history line');
      await admin('/master/users/' + anaId + '/credits', { credits: -3, dayPasses: -1, passDays: 7, note: 'undo batch test' });
      ok((await admin('/master/users/' + anaId + '/credits')).credits === before, 'batch test undone');
      await db.query(`DELETE FROM credit_log WHERE user_id = $1 AND note IN ('Batch test', 'undo batch test')`, [anaId]);
    }
    const st = await stu('/student/start', { quizId: quiz.id });
    ok(st.ok, 'quiz started');
    let w = (await stu('/student/home')).wallet;
    ok(w.credits === 1 && w.dayPasses === 1 && !w.passUntil, 'starting used 1 credit (1 left, day pass kept)');
    const st2 = await stu('/student/start', { quizId: quiz.id });
    ok(st2.attemptId === st.attemptId && st2.resumed, 'starting again resumes the same attempt');
    ok((await stu('/student/home')).wallet.credits === 1, 'resuming does not use another credit');
    let at = (await stu('/student/attempt/' + st.attemptId)).attempt;
    ok(at.questions.length === 3 && !JSON.stringify(at).includes('Guided answer'), '3 questions drawn; guided answers never sent while taking it');
    ok((await stu('/student/attempt/' + st.attemptId + '/save', { answers: { 1: 'draft text' } })).ok, 'draft saved');
    at = (await stu('/student/attempt/' + st.attemptId)).attempt;
    ok(at.questions[0].answer === 'draft text', 'draft comes back after reload');

    // ── Alt-tab warnings: 2 warnings, the 3rd time hands it in ──
    const l1 = await stu('/student/attempt/' + st.attemptId + '/leave', { event: 'TAB_SWITCH' });
    ok(l1.status === 'IN_PROGRESS' && l1.warningsUsed === 1, 'first time away: warning 1 of 2');
    const l2 = await stu('/student/attempt/' + st.attemptId + '/leave', { event: 'LEFT_WINDOW', answers: { 1: 'Valid. Lex loci governs. Therefore enforceable.', 2: 'maybe it is so', 3: '' } });
    ok(l2.warningsUsed === 2, 'second time away: warning 2 of 2');
    const l3 = await stu('/student/attempt/' + st.attemptId + '/leave', { event: 'TAB_SWITCH' });
    ok(l3.status === 'SUBMITTED', 'third time away: quiz handed in');
    ok((await stu('/student/attempt/' + st.attemptId + '/save', { answers: { 1: 'changed' } })).status === 'SUBMITTED', 'no more changes after hand-in');

    // ── Grading ──
    await worker.drain();
    let r = (await stu('/student/result/' + st.attemptId)).result;
    const byPos = Object.fromEntries(r.answers.map((a) => [a.position, a]));
    ok(byPos[1].pointsEarned === byPos[1].pointsMax, 'answer 1 full marks');
    ok(byPos[2].pointsEarned === byPos[2].pointsMax / 2, 'answer 2 ("maybe") half marks');
    ok(byPos[3].pointsEarned === 0 && byPos[3].grading.blank, 'blank answer: 0, without asking the AI');
    const total = r.answers.reduce((s2, a) => s2 + a.pointsMax, 0);
    ok(r.scorePct === Math.round(((byPos[1].pointsMax + byPos[2].pointsMax / 2) * 100 / total) * 100) / 100, 'score is a percentage of total points: ' + r.scorePct + '%');
    ok(r.answers.every((a) => a.guidedAnswer && a.guidedAnswer.startsWith('Guided')), 'guided answers shown after grading');
    ok(r.answers[0].grading.alac.length === 4, 'ALAC breakdown present');

    // ── Flag, review, override ──
    ok((await stu('/student/result/' + st.attemptId + '/flag', { position: 2, note: 'I cited the right article.' })).ok, 'student flags an answer');
    let rv = (await admin('/master/review')).items;
    ok(rv.length === 1 && rv[0].why.includes('I cited'), 'flagged answer in the review queue');
    ok((await admin('/master/answers/' + rv[0].id + '/override', { points: byPos[2].pointsMax, comment: 'Agreed.' })).ok, 'quiz master overrides the points');
    r = (await stu('/student/result/' + st.attemptId)).result;
    ok(r.answers.find((a) => a.position === 2).pointsEarned === byPos[2].pointsMax && r.answers.find((a) => a.position === 2).masterComment === 'Agreed.', 'override and comment shown to the student');
    ok((await admin('/master/review')).items.length === 0, 'review queue empty again');

    // ── AI down: retries, then the quiz master can see it ──
    const st3 = await stu('/student/start', { quizId: quiz.id });
    ok(st3.ok && st3.attemptId !== st.attemptId, 'second try started');
    ok((await stu('/student/home')).wallet.credits === 0, 'second try used the last credit');
    aiBroken = true;
    await stu('/student/attempt/' + st3.attemptId + '/submit', { answers: { 1: 'Valid. Lex loci.', 2: 'Valid lex loci', 3: 'Valid three words' } });
    await worker.tick(); await new Promise((res) => setTimeout(res, 200));
    const pend = await db.one(`SELECT count(*)::int AS n FROM answers WHERE attempt_id = $1 AND grade_status = 'pending' AND tries = 1 AND next_try_at > now()`, [st3.attemptId]);
    ok(pend.n === 3, 'AI down: answers wait for a retry');
    r = (await stu('/student/result/' + st3.attemptId)).result;
    ok(r.pending === 3, 'result page says answers are still being graded');
    aiBroken = false;
    await db.query(`UPDATE answers SET next_try_at = now() WHERE attempt_id = $1`, [st3.attemptId]);
    await worker.drain();
    r = (await stu('/student/result/' + st3.attemptId)).result;
    ok(r.pending === 0 && r.answers.every((a) => a.gradeStatus === 'done'), 'graded once the AI is back');

    // ── Void mode and time limit ──
    await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, focusWarnings: 0, focusAction: 'void', published: true });
    const st4 = await stu('/student/start', { quizId: quiz.id });
    w = (await stu('/student/home')).wallet;
    ok(st4.ok && w.dayPasses === 0 && w.passUntil && new Date(w.passUntil) - Date.now() > 23.9 * 3600e3, 'no credits left: the day pass starts (24 hours)');
    const lv = await stu('/student/attempt/' + st4.attemptId + '/leave', { event: 'TAB_SWITCH' });
    ok(lv.status === 'VOIDED', 'void mode with 0 warnings: leaving voids the quiz');

    // ── Letting a voided student continue ──
    {
      const aid = st4.attemptId;
      await db.query(`UPDATE answers SET body = 'My saved answer' WHERE attempt_id = $1`, [aid]);
      // pretend it had a 30-minute limit and was voided with 12 minutes left
      await db.query(`UPDATE attempts SET deadline = submitted_at + interval '12 minutes', focus_warnings = 3 WHERE id = $1`, [aid]);
      const row = (await admin('/master/quizzes/' + quiz.id + '/attempts')).attempts.find((x) => x.id === aid);
      ok(row.minutesLeft === 12, 'Results show the minutes left when it was voided');
      const walletBefore = (await stu('/student/home')).wallet;
      ok((await admin('/master/attempts/' + aid + '/reopen', {})).ok, 'quiz master lets the student continue');
      let a = await db.one('SELECT * FROM attempts WHERE id = $1', [aid]);
      const mins = (new Date(a.deadline) - Date.now()) / 60000;
      ok(a.status === 'IN_PROGRESS' && a.focus_warnings === 0 && !a.end_reason && !a.submitted_at && mins > 11.5 && mins <= 12, 'reopened: warnings back to 0 and the 12 minutes they had left');
      const view = (await stu('/student/attempt/' + aid)).attempt;
      ok(view && view.status === 'IN_PROGRESS' && view.questions.length > 0 && view.questions.every((x) => x.answer === 'My saved answer'), 'the student continues with the same questions and saved answers');
      ok((await stu('/student/start', { quizId: quiz.id })).attemptId === aid, 'opening the quiz again resumes it');
      const walletAfter = (await stu('/student/home')).wallet;
      ok(walletAfter.credits === walletBefore.credits && walletAfter.dayPasses === walletBefore.dayPasses, 'continuing uses no credit');
      ok((await db.one(`SELECT detail FROM events WHERE attempt_id = $1 AND event = 'REOPENED'`, [aid])).detail.includes('12 min'), 'the log says who let them continue');
      ok((await admin('/master/attempts/' + aid + '/reopen', {})).code === 'NOT_VOIDED', 'only a voided quiz can be reopened');
      // reset warnings while taking it
      await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, focusWarnings: 2, focusAction: 'void', published: true });
      ok((await stu('/student/attempt/' + aid + '/leave', { event: 'TAB_SWITCH' })).warningsUsed === 1, 'one warning used');
      ok((await admin('/master/attempts/' + aid + '/reset-warnings', {})).ok && (await db.one('SELECT focus_warnings FROM attempts WHERE id = $1', [aid])).focus_warnings === 0, 'Reset warnings sets them back to 0');
      // voided again, then everyone voided at once, with a number of minutes picked by the quiz master
      await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, focusWarnings: 0, focusAction: 'void', published: true });
      ok((await stu('/student/attempt/' + aid + '/leave', { event: 'TAB_SWITCH' })).status === 'VOIDED', 'voided again');
      const all = await admin('/master/quizzes/' + quiz.id + '/reopen-voided', {});
      ok(all.reopened === 1 && all.skipped === 0, 'Let all voided continue');
      await stu('/student/attempt/' + aid + '/leave', { event: 'TAB_SWITCH' });
      await admin('/master/attempts/' + aid + '/reopen', { minutes: 20 });
      a = await db.one('SELECT * FROM attempts WHERE id = $1', [aid]);
      ok(Math.round((new Date(a.deadline) - Date.now()) / 60000) === 20, 'the quiz master can give a different number of minutes');
      ok((await stu('/master/attempts/' + aid + '/reopen', {})).code === 'FORBIDDEN', 'students cannot reopen quizzes');
      await stu('/student/attempt/' + aid + '/leave', { event: 'TAB_SWITCH' });
      ok((await db.one('SELECT status FROM attempts WHERE id = $1', [aid])).status === 'VOIDED', '(left voided for the next tests)');
    }
    await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, timeLimitMin: 1, focusAction: 'record', published: true });
    const st5 = await stu('/student/start', { quizId: quiz.id });
    ok(st5.ok && (await db.one('SELECT paid_with FROM attempts WHERE id = $1', [st5.attemptId])).paid_with === 'pass', 'while the pass is on, quizzes are free');
    const rec = await stu('/student/attempt/' + st5.attemptId + '/leave', { event: 'TAB_SWITCH' });
    ok(rec.recorded && rec.status === 'IN_PROGRESS', 'record mode: leaving is only noted');
    await db.query(`UPDATE attempts SET deadline = now() - interval '5 minutes' WHERE id = $1`, [st5.attemptId]);
    await worker.tick();
    ok((await db.one('SELECT status, end_reason FROM attempts WHERE id = $1', [st5.attemptId])).end_reason === 'Time ran out', 'time up: handed in automatically');

    // ── Limits and permissions ──
    await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, maxAttempts: 1, published: true });
    ok((await stu('/student/start', { quizId: quiz.id })).code === 'NO_TRIES', 'max tries enforced');
    ok((await stu('/master/courses')).code === 'FORBIDDEN', 'students cannot open quiz-master pages');
    const other = client(BASE);
    await other('/auth/register', { name: 'Ben', email: 'ben@test.local', password: 'student-pass' });
    ok((await other('/student/result/' + st.attemptId)).code === 'NOT_FOUND', "a student cannot see another student's result");
    const csrf = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    ok(csrf.status === 403, 'posts from other sites are blocked');

    // ── Manual release ──
    await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, releaseMode: 'manual', published: true });
    r = (await stu('/student/result/' + st.attemptId)).result;
    ok(!r.visible && r.scorePct === null && r.answers[0].grading === null && r.answers[0].guidedAnswer === null, 'manual release: scores hidden until released');
    await admin('/master/quizzes/' + quiz.id + '/flags', { released: true });
    ok((await stu('/student/result/' + st.attemptId)).result.visible, 'released: scores shown');

    // ── Refund, staff, credits off ──
    await db.query(`UPDATE users SET pass_until = now() - interval '1 minute' WHERE id = $1`, [anaId]);
    ok((await admin('/master/attempts/' + st3.attemptId + '/delete', {})).ok && (await stu('/student/home')).wallet.credits === 1, 'deleting a try gives its credit back');
    const log = (await admin('/master/users/' + anaId + '/credits')).log;
    ok(log.length === 5 && log.some((l) => l.note === 'GCash ref 123' && l.byName), 'credit history kept, with notes');
    await admin('/master/quizzes', { id: quiz.id, courseId: c.id, title: 'PIL Quiz 1', drawCount: 3, maxAttempts: 0, published: true });
    const adminTry = await admin('/student/start', { quizId: quiz.id });
    ok(adminTry.ok && (await db.one('SELECT paid_with FROM attempts WHERE id = $1', [adminTry.attemptId])).paid_with === 'free', 'staff take quizzes for free');
    // ── Bigger quizzes cost more credits (1 per 5 questions or per hour, whichever is more) ──
    const cc = (n, min, s = { creditQuestions: 5, creditMinutes: 60 }) => require('../src/quiz').creditCost({ time_limit_min: min }, n, s);
    ok(cc(5, 60) === 1 && cc(3, 0) === 1 && cc(10, 60) === 2 && cc(5, 120) === 2 && cc(6, 30) === 2 && cc(10, 180) === 3 && cc(20, 0) === 4,
      'credit price: 5 questions / 1 hour = 1, 10 questions or 2 hours = 2, and so on');
    ok(cc(20, 0, { creditQuestions: 0, creditMinutes: 60 }) === 1 && cc(5, 150, { creditQuestions: 5, creditMinutes: 0 }) === 1, 'a 0 in Site settings leaves that out');
    const big = await admin('/master/quizzes', { courseId: c.id, title: 'Two-hour quiz', drawCount: 3, timeLimitMin: 120, published: true });
    await db.query('UPDATE users SET credits = 1, day_passes = 0, pass_until = NULL WHERE id = $1', [anaId]);
    ok((await stu('/student/home')).quizzes.find((q) => q.id === big.id).cost === 2, 'the dashboard shows the 2-hour quiz costs 2 credits');
    const bigInfo = await stu('/student/quiz/' + big.id);
    ok(bigInfo.quiz.cost === 2 && bigInfo.wallet.canStart === false, 'with 1 credit, the quiz page says it cannot start');
    const bigNo = await stu('/student/start', { quizId: big.id });
    ok(bigNo.code === 'NO_CREDITS' && bigNo.error.includes('needs 2 credits'), 'starting is refused: "This quiz needs 2 credits and you have 1"');
    await db.query('UPDATE users SET credits = 3 WHERE id = $1', [anaId]);
    const bigTry = await stu('/student/start', { quizId: big.id });
    ok(bigTry.ok && (await stu('/student/home')).wallet.credits === 1, 'starting it uses 2 credits');
    ok((await admin('/master/attempts/' + bigTry.attemptId + '/delete', {})).ok && (await stu('/student/home')).wallet.credits === 3, 'deleting that try gives both credits back');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', creditQuestions: 0, creditMinutes: 0 });
    ok((await stu('/student/quiz/' + big.id)).quiz.cost === 1, 'Site settings can change the rule (0 and 0 = always 1 credit)');

    // ── Policy pages for PayMongo: Pricing, Terms, Privacy, Refunds ──
    {
      await db.query(`INSERT INTO settings (key, value) VALUES ('bizEmail', '"owner-private@demo.test"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
      await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', bizName: 'Demo Review Center', bizPhone: '0917 000 0000', bizAddress: 'Manila' });
      const html = {};
      for (const p of ['pricing', 'terms', 'privacy', 'refunds', 'contact']) {
        const r = await fetch(BASE + '/' + p);
        html[p] = r.status === 200 ? await r.text() : '';
      }
      ok(Object.values(html).every((h) => h.includes('Demo Review Center') && h.includes('href="/contact"') && h.includes('href="/refunds"')), 'policy pages: open to everyone, with the business details and links to each other');
      ok(Object.values(html).every((h) => !h.includes('mailto:') && !h.includes('@demo.test')), 'policy pages: no email address is shown');
      ok(html.contact.includes('id="contactForm"') && html.contact.includes('Subject') && html.refunds.includes('<a href="/contact">Contact us</a>'), 'Contact us: a form with a subject and message; the policies point to it');
      const send = (body) => fetch(BASE + '/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) }).then((r) => r.json());
      ok((await send({ name: 'Visitor', email: 'not-an-email', subject: 'Hi', message: 'Hello' })).code === 'EMAIL', 'Contact us: a wrong email is refused');
      ok((await send({ name: 'Visitor', email: 'v@x.test', subject: '', message: 'Hello' })).code === 'MISSING', 'Contact us: the subject is needed');
      ok((await send({ name: 'Visitor', email: 'v@x.test', subject: 'Refund', message: 'Please refund my 5 credits.' })).ok, 'Contact us: anyone can send a message');
      await send({ name: 'Robot', email: 'r@x.test', subject: 'Buy', message: 'spam', website: 'http://spam.test' });
      const msgs = await admin('/master/messages');
      ok(msgs.messages.length === 1 && msgs.messages[0].subject === 'Refund' && !msgs.messages[0].done, 'Messages: the admin sees it (the robot one is dropped)');
      ok((await admin('/master/overview')).counts.messages === 1, 'Messages: counted as new on the dashboard');
      ok(!(await stu('/master/messages')).ok, 'Messages: students cannot read them');
      await admin('/master/messages/' + msgs.messages[0].id, { done: true });
      ok((await admin('/master/overview')).counts.messages === 0, 'Messages: marked as done');
      await admin('/master/messages/' + msgs.messages[0].id + '/delete', {});
      ok((await admin('/master/messages')).messages.length === 0, 'Messages: deleted');
      let lim; for (let i = 0; i < 5; i++) lim = await send({ name: 'V', email: 'v@x.test', subject: 'S' + i, message: 'M' });
      ok(lim.code === 'TOO_MANY', 'Contact us: at most 5 messages an hour from one place');
      await db.query('DELETE FROM contact_messages');
      ok(html.pricing.includes('Philippine pesos (PHP)') && /₱\d/.test(html.pricing) && html.pricing.includes('What we offer'), 'Pricing: prices in PHP and what the business offers');
      ok(/no recurring/i.test(html.terms) && /no subscriptions/i.test(html.refunds), 'Terms and Refunds: no recurring payments');
      ok(html.refunds.includes('within <b>7 days</b>') && html.privacy.includes('Data Privacy Act of 2012'), 'Refunds: 7 days for unused purchases; Privacy: Data Privacy Act');
      ok((await (await fetch(BASE + '/')).text()).includes('href="/privacy"'), 'home page links to the policy pages');
    }

    // ── Email verification for new accounts ──
    {
      const mailer = require('../src/mailer');
      const base = { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '' };
      ok((await admin('/master/settings')).mail.configured === false, 'Site settings: emails not set up yet');
      ok((await admin('/master/settings', { ...base, verifyEmail: true })).code === 'NO_MAIL', 'verification cannot be turned on before emails are set up');
      process.env.MAIL_FAKE = '1';
      ok((await admin('/master/mail-test', {})).to === 'admin@test.local' && mailer.outbox.pop().to === 'admin@test.local', 'Send me a test email goes to the admin');
      ok((await admin('/master/mail-test', { to: 'Owner@Personal.test' })).to === 'owner@personal.test' && mailer.outbox.pop().to === 'owner@personal.test', 'the test email can go to any address typed in');
      ok((await admin('/master/mail-test', { to: 'not an email' })).code === 'EMAIL', 'a wrong test address is refused');
      ok((await admin('/master/settings', { ...base, verifyEmail: true })).ok && (await admin('/master/settings')).settings.verifyEmail, 'verification turned on');
      const fay = client(BASE);
      const reg = await fay('/auth/register', { name: 'Fay Verify', email: 'Fay@Test.local', password: 'fay-pass-123', joinCode });
      ok(reg.ok && reg.verify && reg.email === 'fay@test.local' && !(await fay('/auth/me')).user, 'sign-up: "check your email", not signed in yet');
      const mail1 = mailer.outbox.pop();
      const link = /https?:\/\/[^\s]+\/verify\?t=[\w-]+/.exec(mail1.text)[0];
      ok(mail1.to === 'fay@test.local' && mail1.subject.includes('Verify your email') && mail1.html.includes('Verify my email'), 'the email has a Verify my email button');
      const lg = await fay('/auth/login', { email: 'fay@test.local', password: 'fay-pass-123' });
      ok(lg.code === 'NOT_VERIFIED' && lg.error.includes('fay@test.local'), 'signing in before verifying is refused, with a plain message');
      ok((await fay('/auth/login', { email: 'fay@test.local', password: 'wrong-pass' })).code === 'WRONG', 'a wrong password still says wrong password');
      ok((await fay('/auth/resend-verify', { email: 'fay@test.local' })).ok && mailer.outbox.length === 1, 'Send the email again');
      ok((await fay('/auth/resend-verify', { email: 'nobody@test.local' })).ok && mailer.outbox.length === 1, 'resending for an unknown email says ok and sends nothing');
      const mail2 = mailer.outbox.pop();
      await fay('/auth/resend-verify', { email: 'fay@test.local' });
      ok((await fay('/auth/resend-verify', { email: 'fay@test.local' })).code === 'TOO_MANY', 'at most 3 emails an hour per account');
      mailer.outbox.length = 0;
      const bad = await fetch(BASE + '/verify?t=nonsense', { redirect: 'manual' });
      ok(bad.status === 400 && (await bad.text()).includes('does not work any more'), 'a wrong link shows a plain page');
      const path = new URL(link).pathname + new URL(link).search;
      const good = await fetch(BASE + path, { redirect: 'manual' });
      ok(good.status === 302 && good.headers.get('location') === '/student?verified=1' && (good.headers.getSetCookie() || []).length > 0, 'the link verifies the email and signs the student in');
      ok((await fetch(BASE + path, { redirect: 'manual' })).status === 400, 'a link works only once');
      ok(!(await fetch(BASE + new URL(/https?:\/\/[^\s]+\/verify\?t=[\w-]+/.exec(mail2.text)[0]).search.replace(/^/, '/verify'), { redirect: 'manual' })).headers.get('location'), 'the other links stop working once verified');
      const lg2 = await fay('/auth/login', { email: 'fay@test.local', password: 'fay-pass-123' });
      ok(lg2.ok && lg2.user.email === 'fay@test.local', 'after verifying, signing in works');
      ok((await fay('/student/home')).courses.length === 1, 'the join code typed at sign-up was kept');
      ok((await client(BASE)('/auth/register', { name: 'Fay Again', email: 'fay@test.local', password: 'another-pass-1' })).code === 'EXISTS', 'a verified email cannot sign up again');
      // signing up twice before verifying, and the admin marking it verified
      const gus = client(BASE);
      await gus('/auth/register', { name: 'Gus', email: 'gus@test.local', password: 'gus-pass-123' });
      const again = await gus('/auth/register', { name: 'Gus Two', email: 'gus@test.local', password: 'gus-pass-456' });
      ok(again.ok && again.verify && mailer.outbox.length === 2, 'signing up again before verifying sends a new email');
      mailer.outbox.length = 0;
      const gu = (await admin('/master/users')).users.find((u) => u.email === 'gus@test.local');
      ok(gu.emailVerified === false && gu.name === 'Gus Two', 'Accounts shows "Email not verified"');
      ok((await admin('/master/users/' + gu.id, { action: 'verify' })).ok && (await gus('/auth/login', { email: 'gus@test.local', password: 'gus-pass-456' })).ok, 'the admin marks it verified, then the student can sign in');
      ok((await admin('/master/users')).users.filter((u) => u.emailVerified === false).length === 0, 'older and admin-made accounts count as verified');
      // Forgot your password?
      ok((await client(BASE)('/auth/me')).site.canResetByEmail === true, 'the sign-in page offers Forgot your password? when emails work');
      const anon = client(BASE);
      ok((await anon('/auth/forgot', { email: 'nobody@test.local' })).ok && mailer.outbox.length === 0, 'Forgot password: an unknown email says ok and sends nothing');
      ok((await anon('/auth/forgot', { email: 'FAY@test.local' })).ok && mailer.outbox.length === 1, 'Forgot password: a reset email is sent');
      const rm = mailer.outbox.pop();
      const rlink = /https?:\/\/[^\s]+\/reset\?t=[\w-]+/.exec(rm.text)[0];
      const rtok = new URL(rlink).searchParams.get('t');
      ok(rm.subject.includes('Reset your') && rm.html.includes('Reset my password') && rm.text.includes('1 hour'), 'the email has a Reset my password button (1 hour)');
      const pageOk = await fetch(BASE + '/reset?t=' + rtok);
      ok(pageOk.status === 200 && (await pageOk.text()).includes('Choose a new password'), 'the link opens the Choose a new password page');
      ok((await fetch(BASE + '/reset?t=%3C%2Fscript%3E')).status === 400, 'a wrong link shows "does not work any more"');
      ok((await fetch(BASE + '/verify?t=' + rtok, { redirect: 'manual' })).status === 400, 'a reset link cannot be used to verify');
      ok((await anon('/auth/reset', { token: rtok, password: 'short' })).code === 'PASSWORD', 'a too-short new password is refused (link still good)');
      const done = await anon('/auth/reset', { token: rtok, password: 'fay-new-pass-9' });
      ok(done.ok && done.user.email === 'fay@test.local' && (await anon('/auth/me')).user, 'new password saved and signed in');
      ok(!(await fay('/auth/me')).user, 'other devices are signed out');
      ok((await anon('/auth/reset', { token: rtok, password: 'again-pass-123' })).code === 'LINK', 'a reset link works only once');
      ok((await client(BASE)('/auth/login', { email: 'fay@test.local', password: 'fay-pass-123' })).code === 'WRONG'
        && (await fay('/auth/login', { email: 'fay@test.local', password: 'fay-new-pass-9' })).ok, 'the old password stops working; the new one works');
      await db.query(`UPDATE email_tokens SET created_at = now() - interval '2 hours'`);
      for (let i = 0; i < 4; i++) await anon('/auth/forgot', { email: 'fay@test.local' });
      ok(mailer.outbox.length === 3, 'at most 3 reset emails an hour, without telling the asker');
      const old = new URL(/https?:\/\/[^\s]+\/reset\?t=[\w-]+/.exec(mailer.outbox[0].text)[0]).searchParams.get('t');
      await db.query(`UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE purpose = 'reset'`);
      ok((await anon('/auth/reset', { token: old, password: 'late-pass-123' })).code === 'LINK', 'a reset link stops working after 1 hour');
      mailer.outbox.length = 0;

      // turned off: sign-up signs in right away again
      await admin('/master/settings', { ...base, verifyEmail: false });
      const hal = client(BASE);
      const r3 = await hal('/auth/register', { name: 'Hal', email: 'hal@test.local', password: 'hal-pass-123' });
      ok(r3.ok && r3.user && !r3.verify && mailer.outbox.length === 0, 'verification off: sign-up works as before, no email');
      delete process.env.MAIL_FAKE;
      ok((await client(BASE)('/auth/me')).site.canResetByEmail === false && (await client(BASE)('/auth/forgot', { email: 'fay@test.local' })).code === 'NO_MAIL', 'no emails set up: no Forgot password link');
    }

    // ── Multi-day passes ──
    {
      const acc = await admin('/master/users', { name: 'Eli Passes', email: 'eli@test.local', role: 'student' });
      const eli = client(BASE);
      await eli('/auth/login', { email: 'eli@test.local', password: acc.tempPassword });
      await eli('/auth/password', { current: acc.tempPassword, password: 'student-pass' });
      const eliId = acc.id || (await admin('/master/users')).users.find((u) => u.email === 'eli@test.local').id;
      await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '' });
      ok((await admin('/master/users/' + eliId + '/credits', { credits: 2, dayPasses: 1, passDays: 7, note: 'GCash' })).ok, 'admin adds 2 credits and a 7-day pass');
      await admin('/master/users/' + eliId + '/credits', { dayPasses: 2, passDays: 3 });
      let ew = (await eli('/student/home')).wallet;
      ok(ew.dayPasses === 0 && ew.longPasses.join() === '3,3,7' && ew.canStart && ew.nextPassDays === 3, 'wallet lists the multi-day passes (3, 3 and 7 days)');
      ok(!(await admin('/master/users/' + eliId + '/credits', { dayPasses: -1, passDays: 5 })).ok, 'cannot take away a 5-day pass the student does not have');
      await admin('/master/users/' + eliId + '/credits', { dayPasses: -1, passDays: 3 });
      ok((await eli('/student/home')).wallet.longPasses.join() === '3,7', 'admin takes one 3-day pass away');
      ok((await admin('/master/users/' + eliId + '/credits')).log.some((l) => l.dayPasses === 1 && l.passDays === 7), 'the history shows the 7-day pass');
      ok((await eli('/student/start-pass', { days: 5 })).code === 'NO_PASS', 'cannot start a pass the student does not have');
      const sp = await eli('/student/start-pass', { days: 7 });
      const hrs = (new Date(sp.passUntil) - Date.now()) / 3600e3;
      ok(sp.ok && hrs > 167.9 && hrs <= 168 && sp.wallet.longPasses.join() === '3' && sp.wallet.credits === 2, 'Start my pass now: the 7-day pass runs 7 days in a row; credits are kept');
      ok((await eli('/student/start-pass', { days: 3 })).code === 'PASS_ON', 'a second pass cannot start while one is on');
      // with no credits and no pass on, starting a quiz starts the shortest pass
      await db.query(`UPDATE users SET pass_until = now() - interval '1 minute', credits = 0 WHERE id = $1`, [eliId]);
      const { charge } = require('../src/credits');
      await db.tx(async (t) => { await charge(t, { id: eliId, role: 'student' }, null, 'Test quiz', 1); });
      ew = (await eli('/student/home')).wallet;
      const h3 = (new Date(ew.passUntil) - Date.now()) / 3600e3;
      ok(ew.longPasses.length === 0 && h3 > 71.9 && h3 <= 72, 'no credits: starting a quiz starts the 3-day pass (72 hours)');
      ok(!(await eli('/student/home')).wallet.canStart === false, 'a running pass lets the student start quizzes');
      ok((await stu('/student/start-pass', { days: 1 })).code !== undefined, 'a student with no pass cannot start one');
      // buying a multi-day pass online, and the Pricing page
      await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '',
        packages: [{ name: '1 day pass', credits: 0, dayPasses: 1, price: 100 }, { name: '7-day pass', credits: 0, dayPasses: 1, passDays: 7, price: 500 }] });
      const pk = (await admin('/master/settings')).settings.packages;
      ok(pk[1].passDays === 7 && pk[0].passDays === 1, 'Site settings keep how many days each pass lasts');
      const pricing = await (await fetch(BASE + '/pricing')).text();
      ok(pricing.includes('a 7-day pass') && pricing.includes('1 day pass') && pricing.includes('7 days (168 hours)'), 'Pricing: the 7-day pass and how passes work');
      const payments = require('../src/payments');
      ok(payments.describe({ credits: 0, dayPasses: 2, passDays: 3 }) === '2 × 3-day passes', 'a package of 2 three-day passes is described in words');
      // the owner's packages from before multi-day passes ("2-Day Pass" = 2 day passes) become passes of N days in a row, once
      await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '',
        packages: [{ name: '1-Day Pass', credits: 0, dayPasses: 1, price: 150 }, { name: '2-Day Pass', credits: 0, dayPasses: 2, price: 290 },
          { name: '7-Day Pass + 2 Free Credits', credits: 2, dayPasses: 7, price: 800 }, { name: '3 day passes bundle', credits: 0, dayPasses: 5, price: 400 }] });
      ok(await payments.upgradeDayPassPackages() === 2, 'old "N-Day Pass" choices are found (2 of them)');
      let up = (await admin('/master/settings')).settings.packages;
      ok(up[1].dayPasses === 1 && up[1].passDays === 2 && up[2].dayPasses === 1 && up[2].passDays === 7 && up[2].credits === 2 && up[0].passDays === 1 && up[3].dayPasses === 5,
        '"2-Day Pass" is now 1 pass of 2 days; free credits kept; other choices untouched');
      await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', packages: [{ name: '2-Day Pass', credits: 0, dayPasses: 2, price: 290 }] });
      ok(await payments.upgradeDayPassPackages() === 0, 'it runs only once');
      await db.query(`DELETE FROM settings WHERE key IN ('packages', 'passesUpgraded')`); require('../src/settings').clearCache();
    }

    // ── Storage monitor ──
    const su = await admin('/master/storage');
    ok(su.ok && su.database.used > 0 && su.database.limit === 512 * 1024 * 1024 && su.database.parts.some((p) => p.label === "Students' answers and grades"),
      'storage: database size, its 512 MB limit and its biggest parts');
    ok(su.disk && su.disk.total > 0 && su.disk.free >= 0, 'storage: the server disk is shown');
    ok((await db.one('SELECT count(*)::int AS n FROM storage_log')).n === 1, 'storage: today\'s size is kept (one row a day)');
    await db.query(`INSERT INTO storage_log (day, db_bytes) VALUES (current_date - 30, $1)`, [su.database.used - 3 * 1024 * 1024]);
    const su2 = await admin('/master/storage');
    ok(Math.round(su2.database.perMonth / (1024 * 1024)) === 3 && su2.database.monthsLeft > 100, 'storage: growth per month and months left');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', storageLimitMb: 5 });
    const su3 = await admin('/master/storage');
    ok(su3.database.warn && su3.database.pct >= 80, 'storage: a small limit turns on the warning');
    ok(!(await stu('/master/storage')).database, 'storage: students cannot see it');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', storageLimitMb: 512 });

    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: false, buyInfo: '', creditQuestions: 5, creditMinutes: 60 });
    await db.query('UPDATE users SET credits = 0 WHERE id = $1', [anaId]);
    const freeTry = await other('/student/join', { code: joinCode }) && await other('/student/start', { quizId: quiz.id });
    ok(freeTry.ok, 'credits turned off: students start for free');

    // ── Safe Exam Browser ──
    const seb = require('../src/seb');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: false, buyInfo: '', sebStrict: false });
    const sq = await admin('/master/quizzes', { courseId: c.id, title: 'SEB quiz', drawCount: 2, focusWarnings: 0, focusAction: 'void', requireSeb: true, published: true });
    const sebStu = client(BASE);
    await sebStu('/auth/register', { name: 'Seb Student', email: 'seb@test.local', password: 'student-pass' });
    await sebStu('/student/join', { code: joinCode });
    let info = await sebStu('/student/quiz/' + sq.id);
    ok(info.seb.required && !info.seb.ok && info.seb.launchUrl === BASE.replace(/^http/, 'seb') + '/seb/' + sq.id + '.seb', 'quiz page: SEB needed, with a seb:// link');
    ok((await sebStu('/student/start', { quizId: sq.id })).code === 'SEB_REQUIRED', 'cannot start outside Safe Exam Browser');
    const file = await (await fetch(BASE + '/seb/' + sq.id + '.seb')).text();
    ok(file.includes('<key>startURL</key>\n  <string>' + BASE + '/quiz?id=' + sq.id + '</string>') && file.includes('<key>browserWindowWebView</key>\n  <integer>3</integer>'),
      'settings file: starts on the quiz, forces the modern engine on Mac');
    ok(/<key>allowPrint<\/key>\s*<true\/>/.test(file), 'settings file: printing allowed (to print the result after handing in)');
    const SEB_UA = 'Mozilla/5.0 (Windows NT 10.0) SEB/3.7';
    const pageUrl = BASE + '/quiz?id=' + sq.id;
    const goodHash = seb.sha256(pageUrl + seb.configKey(seb.settings(BASE, sq.id)));
    // wrong key: "detected"; refused when the site accepts only exact settings
    const badSeb = client(BASE);
    await badSeb('/auth/login', { email: 'seb@test.local', password: 'student-pass' });
    await badSeb.page('/quiz?id=' + sq.id, { 'User-Agent': SEB_UA, 'X-SafeExamBrowser-ConfigKeyHash': 'f'.repeat(64) });
    ok((await badSeb('/student/quiz/' + sq.id)).seb.level === 'detected', 'SEB with other settings: detected');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: false, buyInfo: '', sebStrict: true });
    ok((await badSeb('/student/start', { quizId: sq.id })).code === 'SEB_REQUIRED', 'exact settings required: other SEB settings refused');
    // the right key in the header (SEB for Windows)
    await sebStu.page('/quiz?id=' + sq.id, { 'User-Agent': SEB_UA, 'X-SafeExamBrowser-ConfigKeyHash': goodHash });
    info = await sebStu('/student/quiz/' + sq.id);
    ok(info.seb.level === 'verified' && info.seb.ok, 'SEB with this site\'s settings: verified');
    const sebStart = await sebStu('/student/start', { quizId: sq.id });
    ok(sebStart.ok, 'quiz starts inside Safe Exam Browser');
    ok((await db.one(`SELECT detail FROM events WHERE attempt_id = $1 AND event = 'SEB'`, [sebStart.attemptId])).detail.includes('verified'), 'SEB noted in the quiz log');
    ok((await sebStu('/student/attempt/' + sebStart.attemptId)).attempt.inSeb, 'the quiz page knows it is inside SEB');
    const sebLeave = await sebStu('/student/attempt/' + sebStart.attemptId + '/leave', { event: 'LEFT_WINDOW' });
    ok(sebLeave.recorded && sebLeave.status === 'IN_PROGRESS', 'inside SEB, leaving the window is only recorded (no warning, no void) even in void mode');
    // the JavaScript API (SEB for Mac/iPad, which may not send the header)
    const macSeb = client(BASE);
    await macSeb('/auth/login', { email: 'seb@test.local', password: 'student-pass' });
    const js = await macSeb('/seb-key', { quizId: sq.id, url: pageUrl, configKey: goodHash }, { 'User-Agent': SEB_UA });
    ok(js.level === 'verified' && (await macSeb('/student/quiz/' + sq.id)).seb.ok, "SEB's JavaScript API key: verified (Mac)");
    ok((await macSeb('/seb-key', { quizId: sq.id, url: BASE + '/other', configKey: goodHash })).level === null, 'JavaScript key for another page is refused');
    ok((await admin('/student/start', { quizId: sq.id })).ok, 'staff can test without Safe Exam Browser');
    const forged = client(BASE);
    await forged('/auth/login', { email: 'seb@test.local', password: 'student-pass' });
    forged.jar[Object.keys(sebStu.jar).find((k) => k.startsWith('lrseb_'))] = 'verified.' + (Date.now() + 3600e3) + '.0000';
    ok(!(await forged('/student/quiz/' + sq.id)).seb.ok, 'a made-up SEB cookie is not accepted');
    await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: false, buyInfo: '', sebStrict: false });

    // ── Admins and quiz masters ──
    const nu = await admin('/master/users', { name: 'Second Admin', email: 'second@test.local', role: 'admin' });
    ok(nu.ok && nu.tempPassword, 'admin adds another admin');
    const second = client(BASE);
    await second('/auth/login', { email: 'second@test.local', password: nu.tempPassword });
    await second('/auth/password', { current: nu.tempPassword, password: 'second-pass-1' });
    const seen = await second('/master/users');
    ok(seen.ok, 'the new admin can open Accounts');
    const mainId = seen.users.find((u) => u.email === 'admin@test.local').id;
    ok((await second('/master/users/' + mainId, { action: 'disable' })).code === 'OWNER', 'the main admin cannot be turned off by another admin');
    ok((await second('/master/users/' + mainId, { action: 'role', role: 'student' })).code === 'OWNER', "the main admin's role cannot be changed");
    ok((await admin('/master/users/' + anaId, { action: 'role', role: 'master' })).ok, 'a student is made quiz master');
    ok((await stu('/master/courses')).ok && (await stu('/master/users')).code === 'FORBIDDEN', 'quiz masters see courses but not Accounts');

    // ── Browse courses and ask to join ──
    {
      const ben = client(BASE);
      const benAcc = await admin('/master/users', { name: 'Carla Reyes', email: 'carla@test.local', role: 'student' });
      await ben('/auth/login', { email: 'carla@test.local', password: benAcc.tempPassword });
      await ben('/auth/password', { current: benAcc.tempPassword, password: 'student-pass' });
      const course2 = await admin('/master/courses', { name: 'Commercial Law II', description: 'Finals review' });
      const hidden = await admin('/master/courses', { name: 'Secret Section', listed: false });
      const openC = await admin('/master/courses', { name: 'Open Lectures', joinMode: 'open' });
      let cat = (await ben('/student/catalog')).courses;
      const find = (id) => cat.find((x) => x.id === id);
      ok(find(course2.id) && find(course2.id).status === 'none' && find(course2.id).description === 'Finals review', 'students see the course list with descriptions');
      ok(!find(hidden.id), 'a course set to "code only" is not listed');
      ok(!(await fetch(BASE + '/api/auth/courses').then((r) => r.json())).courses.includes('Secret Section'), 'and not on the home page either');
      ok((await ben(`/student/courses/${hidden.id}/request`, {})).code === 'NO_COURSE', 'cannot ask to join a course that is not listed');
      ok((await ben(`/student/courses/${openC.id}/request`, {})).status === 'joined', 'an "open to all" course is joined right away');
      const rq = await ben(`/student/courses/${course2.id}/request`, { message: 'Section B' });
      ok(rq.status === 'pending', 'asking to join: the request waits');
      ok(!(await ben('/student/home')).courses.some((x) => x.id === course2.id), 'not in the course until approved');
      const ov = await admin('/master/overview');
      const list = (await admin('/master/join-requests')).requests;
      const mine = list.find((x) => x.courseId === course2.id && x.email === 'carla@test.local');
      ok(ov.counts.requests === 1 && mine && mine.message === 'Section B' && mine.status === 'pending', 'the quiz master sees the request with its note');
      ok((await admin('/master/courses')).courses.find((x) => x.id === course2.id).requests === 1, 'the course shows 1 asking');
      ok((await admin('/master/join-requests', { action: 'decline', items: [{ courseId: course2.id, userId: mine.userId }] })).done === 1, 'request declined');
      cat = (await ben('/student/catalog')).courses;
      ok(find(course2.id).status === 'declined', 'the student sees it was not approved');
      await ben(`/student/courses/${course2.id}/request`, {});
      ok((await admin('/master/join-requests', { action: 'approve', items: [{ courseId: course2.id, userId: mine.userId }] })).done === 1, 'asked again and approved');
      ok((await ben('/student/home')).courses.some((x) => x.id === course2.id), 'approved: the course and its quizzes show for the student');
      ok((await admin('/master/join-requests', { action: 'approve', items: [{ courseId: course2.id, userId: mine.userId }] })).done === 0, 'approving twice does nothing');
      await admin(`/master/courses/${course2.id}/remove-student`, { userId: mine.userId });
      cat = (await ben('/student/catalog')).courses;
      ok(find(course2.id).status === 'none', 'removed from the course: can ask again');
      await ben(`/student/courses/${course2.id}/request`, {});
      await ben(`/student/courses/${course2.id}/cancel-request`, {});
      ok((await admin('/master/overview')).counts.requests === 0, 'a student can cancel a request');
      ok((await ben('/master/join-requests')).code === 'FORBIDDEN', 'students cannot see or approve requests');
      // ── Course picture ──
      const pic = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300, 1)]);
      const ci = await admin(`/master/courses/${course2.id}/image`, { image: 'data:image/png;base64,' + pic.toString('base64') });
      ok(ci.ok && /^\/api\/auth\/course-image\//.test(ci.imageUrl), 'course picture saved');
      cat = (await ben('/student/catalog')).courses;
      ok(find(course2.id).imageUrl === ci.imageUrl, 'students see the picture on Browse courses');
      const got = await ben.page(ci.imageUrl);
      ok(got.status === 200 && got.headers.get('content-type') === 'image/png' && Buffer.from(await got.arrayBuffer()).equals(pic), 'the picture loads for a student');
      ok((await admin(`/master/courses/${course2.id}/image`, { image: 'data:image/png;base64,' + Buffer.from('hello').toString('base64') })).code === 'IMAGE', 'a file that is not a picture is refused');
      ok((await ben(`/master/courses/${course2.id}/image`, { remove: true })).code === 'FORBIDDEN', 'students cannot change a course picture');
      ok((await admin('/master/courses')).courses.find((x) => x.id === course2.id).imageUrl === ci.imageUrl, 'the Courses list has the picture');
      await admin(`/master/courses/${course2.id}/image`, { remove: true });
      ok(!(await admin('/master/courses')).courses.find((x) => x.id === course2.id).imageUrl && (await ben.page(ci.imageUrl)).status === 404, 'picture removed');

      // ── Questions uploaded into the wrong course can be moved ──
      const up = await admin(`/master/courses/${course2.id}/import`, { csv: 'QuestionID,Topic,Question,GuidedAnswer,Points\nPIL-901,Torts,Q one?,A one.,10\nPIL-902,Torts,Q two?,A two.,10\nCOM-1,Sales,Q three?,A three.,10\n', save: true });
      ok(up.added === 3, 'questions uploaded into the wrong course');
      const wrong = (await admin(`/master/courses/${course2.id}/questions`)).questions.filter((q) => q.qcode.startsWith('PIL-'));
      await admin('/master/questions', { courseId: c.id, qcode: 'PIL-902', topic: 'x', question: 'Already here?', guidedAnswer: 'Yes.', points: 10 });
      const mv = await admin('/master/questions/move', { ids: [...wrong.map((q) => q.id), qs[0].id], courseId: openC.id });
      ok(mv.moved === 2 && mv.used === 1, 'moved to another course; a question already used in a quiz stays');
      const mv2 = await admin('/master/questions/move', { ids: (await admin(`/master/courses/${openC.id}/questions`)).questions.map((q) => q.id), courseId: c.id });
      ok(mv2.moved === 1 && mv2.clash === 1, 'a question whose ID the other course already has stays');
      ok((await admin(`/master/courses/${course2.id}/questions`)).questions.map((q) => q.qcode).join() === 'COM-1', 'the rest stay in their course');
      ok((await ben('/master/questions/move', { ids: [], courseId: c.id })).code === 'FORBIDDEN', 'students cannot move questions');
      for (const id of [course2.id, hidden.id, openC.id]) await admin('/master/courses', { id, name: 'x', archived: true });
    }

    // ── Buying credits online (PayMongo, stood in for by a fake) ──
    {
      const realFetch = global.fetch;
      const pm = { sessions: {}, calls: [] };
      global.fetch = async (url, opts) => {
        const u = String(url);
        if (!u.startsWith('https://api.paymongo.com/')) return realFetch(url, opts);
        pm.calls.push({ url: u, method: (opts && opts.method) || 'GET', auth: opts.headers.Authorization, body: opts.body ? JSON.parse(opts.body) : null });
        const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
        if (pm.down) return json(401, { errors: [{ code: 'unauthorized', detail: 'API key is invalid' }] });
        if (u.endsWith('/v1/checkout_sessions') && opts.method === 'POST') {
          const id = 'cs_' + (Object.keys(pm.sessions).length + 1);
          pm.sessions[id] = { paid: false, inactive: false, amount: JSON.parse(opts.body).data.attributes.line_items[0].amount };
          return json(200, { data: { id, type: 'checkout_session', attributes: { checkout_url: 'https://checkout.paymongo.com/' + id, livemode: false, status: 'active' } } });
        }
        const m = /\/v1\/checkout_sessions\/(cs_\d+)$/.exec(u);
        if (m) {
          const ss = pm.sessions[m[1]];
          return json(200, { data: { id: m[1], attributes: { status: ss.inactive ? 'inactive' : 'active',
            payments: ss.paid ? [{ id: 'pay_' + m[1], type: 'payment', attributes: { status: 'paid', amount: ss.amount, source: { type: 'gcash' } } }] : [] } } });
        }
        return json(404, { errors: [{ detail: 'not found' }] });
      };
      try {
        const buyer = client(BASE);
        const acc = await admin('/master/users', { name: 'Dina Buyer', email: 'dina@test.local', role: 'student' });
        await buyer('/auth/login', { email: 'dina@test.local', password: acc.tempPassword });
        await buyer('/auth/password', { current: acc.tempPassword, password: 'student-pass' });
        delete process.env.PAYMONGO_SECRET_KEY;
        await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: true, buyInfo: '', payOnline: true,
          packages: [{ name: '5 credits', credits: 5, dayPasses: 0, price: 200 }, { name: 'Too cheap', credits: 1, price: 5 }], payMethods: ['gcash', 'qrph', 'bogus'] });
        ok(!(await buyer('/student/shop')).enabled, 'no PayMongo key on the server: no Buy button');
        process.env.PAYMONGO_SECRET_KEY = 'sk_test_fake';
        let sh = await buyer('/student/shop');
        ok(sh.enabled && sh.testMode && sh.packages.length === 1 && sh.packages[0].price === 200, 'shop on (test mode); a price under ₱20 is dropped');
        const set = (await admin('/master/settings')).settings;
        ok(set.payMethods.join() === 'gcash,qrph', 'only known ways to pay are kept');
        ok((await buyer('/student/buy', { packageId: 'nope' })).code === 'NO_PACKAGE', 'an unknown choice is refused');
        const before = (await db.one(`SELECT credits FROM users WHERE email = 'dina@test.local'`)).credits;
        const b1 = await buyer('/student/buy', { packageId: sh.packages[0].id });
        const sent = pm.calls.find((x) => x.method === 'POST');
        ok(b1.ok && b1.checkoutUrl === 'https://checkout.paymongo.com/cs_1', 'Buy: the student is sent to PayMongo\'s page');
        ok(sent.auth === 'Basic ' + Buffer.from('sk_test_fake:').toString('base64') && sent.body.data.attributes.line_items[0].amount === 20000
          && sent.body.data.attributes.payment_method_types.join() === 'gcash,qrph' && sent.body.data.attributes.success_url.endsWith('/student?paid=' + b1.paymentId + '#credits'),
          'PayMongo gets the key, ₱200.00 in centavos, the chosen ways to pay and the page to come back to');
        let chk = await buyer('/student/payments/' + b1.paymentId);
        ok(chk.payment.status === 'pending' && (await db.one(`SELECT credits FROM users WHERE email = 'dina@test.local'`)).credits === before, 'not paid yet: no credits');
        pm.sessions.cs_1.paid = true;
        const [x1, x2] = await Promise.all([buyer('/student/payments/' + b1.paymentId), buyer('/student/payments/' + b1.paymentId)]);
        ok(x1.payment.status === 'paid' && x2.payment.status === 'paid', 'paid: both checks see it');
        ok((await db.one(`SELECT credits FROM users WHERE email = 'dina@test.local'`)).credits === before + 5, 'credits added exactly once (5)');
        await payments.checkPending();
        ok((await db.one(`SELECT credits FROM users WHERE email = 'dina@test.local'`)).credits === before + 5, 'checking again adds nothing more');
        ok((await db.one(`SELECT note FROM credit_log WHERE note LIKE 'Bought online%' ORDER BY at DESC LIMIT 1`)).note.includes('₱200.00'), 'the purchase is in the credits history');
        // the student closes the page before coming back: the background check adds them
        const b2 = await buyer('/student/buy', { packageId: sh.packages[0].id });
        pm.sessions.cs_2.paid = true;
        await payments.checkPending();
        ok((await db.one('SELECT status FROM payments WHERE id = $1', [b2.paymentId])).status === 'paid' && (await db.one(`SELECT credits FROM users WHERE email = 'dina@test.local'`)).credits === before + 10, 'paid without coming back: added by the background check');
        const b3 = await buyer('/student/buy', { packageId: sh.packages[0].id });
        pm.sessions.cs_3.inactive = true;
        ok((await buyer('/student/payments/' + b3.paymentId)).payment.status === 'expired', 'a checkout that ended unpaid shows as not paid');
        ok((await client(BASE)('/student/payments/' + b1.paymentId)).code === 'SIGNED_OUT' && (await stu('/student/payments/' + b1.paymentId)).code === 'NOT_FOUND', "nobody else can see someone's payment");
        const list = await admin('/master/payments');
        ok(list.mode === 'test' && list.paidCount === 2 && list.payments.length === 3 && list.totalPaid === 400, 'admin sees the payments and the total');
        ok((await buyer('/master/payments')).code === 'FORBIDDEN', 'students cannot see the payments list');
        pm.down = true;
        const bad = await buyer('/student/buy', { packageId: sh.packages[0].id });
        ok(bad.code === 'PAYMONGO' && bad.error.includes('PAYMONGO_SECRET_KEY'), 'a wrong key gives a clear message');
        pm.down = false;
        await admin('/master/settings', { siteName: 'Law Reviewer', studentSignup: true, requireCredits: false, buyInfo: '', payOnline: false });
        ok(!(await buyer('/student/shop')).enabled, 'turned off in Site settings: no Buy button');
      } catch (e) { ok(false, 'online payment: ' + e.stack); }
      global.fetch = realFetch;
      delete process.env.PAYMONGO_SECRET_KEY;
    }

    // ── Retakes get new questions first ──
    {
      const quizCore = require('../src/quiz');
      const rows = [1, 2, 3, 4, 5, 6].map((i) => ({ id: 'q' + i, topic: i <= 3 ? 'A' : 'B' }));
      const seen = new Map([['q1', { n: 2, last: 1 }], ['q2', { n: 1, last: 5 }], ['q3', { n: 1, last: 2 }], ['q4', { n: 1, last: 1 }]]);
      let okAll = true;
      for (let i = 0; i < 30; i++) {
        const ids = quizCore.draw({ draw_count: 3 }, rows, seen).map((r) => r.id).sort().join();
        if (ids !== 'q4,q5,q6') okAll = false; // q5, q6 never seen; then q4 (seen once, longest ago)
      }
      ok(okAll, 'draw: never-seen questions first, then the one seen once longest ago');
      const byTopic = quizCore.draw({ topic_counts: { A: 1, B: 1 } }, rows, seen).map((r) => r.id).sort().join();
      ok(/^q3,q[56]$/.test(byTopic), 'per-topic draws also prefer questions not seen (or seen least, longest ago)');

      const rc = await admin('/master/courses', { name: 'Retake course' });
      const csv = 'QuestionID,Topic,Question,GuidedAnswer,Points\n' + [1, 2, 3, 4, 5, 6].map((i) => `R-${i},T,Question ${i}?,Answer ${i}.,10`).join('\n') + '\n';
      await admin(`/master/courses/${rc.id}/import`, { csv, save: true });
      for (const q of (await admin(`/master/courses/${rc.id}/questions`)).questions) {
        const g = await admin(`/master/questions/${q.id}/rubric/generate`, {});
        await admin(`/master/questions/${q.id}/rubric`, { rubric: g.rubric, approve: true });
      }
      const rq = await admin('/master/quizzes', { courseId: rc.id, title: 'Retake quiz', drawCount: 2, maxAttempts: 0, published: true });
      const got = [];
      for (let i = 0; i < 4; i++) {
        const st = await admin('/student/start', { quizId: rq.id });
        const a = (await admin('/student/attempt/' + st.attemptId)).attempt;
        got.push(a.questions.map((x) => x.question).sort());
        await admin('/master/attempts/' + st.attemptId + '/hand-in', {});
      }
      const first3 = got.slice(0, 3).flat();
      ok(new Set(first3).size === 6, 'three tries of 2 questions from a bank of 6: all 6 different');
      ok(got[3].every((x) => got[0].includes(x)), 'the 4th try starts over with the ones seen longest ago');
      // "Same questions as my last try"
      const info = (await admin('/student/quiz/' + rq.id)).quiz;
      ok(info.sameSet && info.sameSet.count === 2 && info.sameSet.cost === 1, 'retake offers "same questions as my last try" (2 questions, 1 credit)');
      const lastQs = async (id) => (await admin('/student/attempt/' + id)).attempt.questions.map((x) => x.question);
      const s1 = await admin('/student/start', { quizId: rq.id });
      const prev = await lastQs(s1.attemptId);
      await admin('/master/attempts/' + s1.attemptId + '/hand-in', {});
      const s2 = await admin('/student/start', { quizId: rq.id, sameSet: true });
      ok(JSON.stringify(await lastQs(s2.attemptId)) === JSON.stringify(prev), 'choosing "same questions" gives the last try\'s questions, in the same order');
      const log = await db.many(`SELECT event FROM events WHERE attempt_id = $1`, [s2.attemptId]);
      ok(log.some((e) => e.event === 'SAME_SET'), 'the quiz log notes that the same questions were chosen');
      await admin('/master/attempts/' + s2.attemptId + '/hand-in', {});
      const s3 = await admin('/student/start', { quizId: rq.id });
      ok(!(await lastQs(s3.attemptId)).some((x) => prev.includes(x)), 'without it, the next try gets other questions again');
      await admin('/master/attempts/' + s3.attemptId + '/hand-in', {});
      const fresh = await admin('/master/quizzes', { courseId: rc.id, title: 'Retake quiz 2', drawCount: 2, maxAttempts: 0, published: true });
      ok(!(await admin('/student/quiz/' + fresh.id)).quiz.sameSet, 'a first try has no "same questions" choice');
      const r0 = await admin('/student/start', { quizId: fresh.id, sameSet: true });
      ok(r0.ok && r0.attemptId, 'asking for "same questions" on a first try just draws new ones');
      await admin('/master/attempts/' + r0.attemptId + '/hand-in', {});
      await admin('/master/courses', { id: rc.id, name: 'Retake course', archived: true });
    }

    // ── Profile: nickname and photo ──
    const pr = await stu('/auth/profile', { name: 'Ana Santos', nickname: 'Ana' });
    ok(pr.ok && pr.user.nickname === 'Ana' && pr.user.name === 'Ana Santos', 'nickname saved; the full name stays');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
    const up = await stu('/auth/avatar', { image: 'data:image/jpeg;base64,' + jpeg.toString('base64') });
    ok(up.ok && /^\/api\/auth\/avatar\/[0-9a-f-]+\?v=\d+$/.test(up.avatarUrl), 'photo uploaded');
    ok((await stu('/auth/me')).user.avatarUrl === up.avatarUrl, 'the photo address comes with the profile');
    const img = await stu.page(up.avatarUrl);
    ok(img.status === 200 && img.headers.get('content-type') === 'image/jpeg' && Buffer.from(await img.arrayBuffer()).equals(jpeg), 'others who are signed in can see the photo');
    ok([401, 403].includes((await fetch(BASE + up.avatarUrl)).status), 'photos need sign-in');
    ok((await stu('/auth/avatar', { image: 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64') })).code === 'IMAGE', 'a file that is not a photo is refused');
    ok((await stu('/auth/avatar', { image: 'data:image/svg+xml;base64,PHN2Zz4=' })).code === 'IMAGE', 'SVG is refused');
    ok((await stu('/auth/avatar', { image: 'data:image/jpeg;base64,' + Buffer.concat([jpeg, Buffer.alloc(310 * 1024)]).toString('base64') })).code === 'TOO_BIG', 'a photo over 300 KB is refused');
    const listed = (await admin('/master/users')).users.find((u) => u.id === anaId);
    ok(listed.nickname === 'Ana' && listed.avatarUrl === up.avatarUrl, 'Accounts shows the photo and nickname');
    ok((await admin('/master/users/' + anaId, { action: 'removePhoto' })).ok && !(await stu('/auth/me')).user.avatarUrl, 'an admin can remove a photo');
    ok((await stu.page(up.avatarUrl)).status === 404, 'a removed photo is gone');

    const exp = await fetch(BASE + '/api/master/quizzes/' + quiz.id + '/results.csv');
    ok(exp.status === 401 || exp.status === 403, 'results CSV needs sign-in');
    const allR = await admin('/master/results/attempts');
    const quizNames = new Set(allR.attempts.map((x) => x.quizTitle));
    ok(allR.ok && quizNames.size >= 2 && allR.attempts.every((x) => x.quizTitle && x.courseName)
      && allR.attempts.every((x, i, arr) => !i || new Date(arr[i - 1].startedAt) >= new Date(x.startedAt)), 'Results "All quizzes": tries of every quiz, newest first, with quiz and course');
    const allCsv = await admin('/master/results.csv');
    ok(allCsv.text.split(/\r?\n/)[0].replace(/^\uFEFF/, '').startsWith('Course,Quiz,Name') && allCsv.text.split(/\r?\n/).filter((l) => l.trim()).length === allR.attempts.length + 1, 'All results CSV: one row per try, with course and quiz');
    ok(!(await other('/master/results/attempts')).attempts, 'students cannot see all results');
    ok(aiCalls > 0, 'fake AI was used ' + aiCalls + ' times');

    // ── A provider retires its model: the site finds a current free one by itself ──
    {
      const realFetch = global.fetch, savedMock = aiCallsMockHolder.fn;
      ai.setMock(null);
      process.env.GEMINI_API_KEY = 'test-key'; process.env.GROQ_API_KEY = 'test-key';
      await require('../src/settings').saveSettings({ aiOrder: ['gemini', 'groq'], aiModels: { gemini: 'gemini-2.5-flash' } });
      const calls = [];
      global.fetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        calls.push([String(url), body && body.model]);
        const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
        if (String(url).endsWith('/openai/models')) return json(200, { data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/gemini-3.5-flash-lite' }, { id: 'models/text-embedding-004' }] });
        if (String(url).includes('generativelanguage') && body.model === 'gemini-2.5-flash') {
          return json(404, [{ error: { code: 404, message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features.' } }]);
        }
        if (String(url).includes('generativelanguage')) return json(200, { choices: [{ message: { content: '{"ok": true}' } }] });
        if (String(url).endsWith('/v1/models')) return json(200, { data: [{ id: 'openai/gpt-oss-120b' }, { id: 'whisper-large-v3' }] });
        if (body.response_format) return json(400, { error: { message: 'response_format json_object is not supported for this model' } });
        return json(200, { choices: [{ message: { content: '```json\n{"ok": true}\n```' } }] });
      };
      try {
        const g = await ai.chatJson([{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], { only: 'gemini' });
        ok(g.model === 'gemini-3.5-flash-lite', 'retired Gemini model: switched to the one Google suggests (' + g.model + ')');
        ok((await require('../src/settings').getSettings()).aiModels.gemini === 'gemini-3.5-flash-lite', 'the new model is saved for next time');
        ok(ai.status().find((x) => x.id === 'gemini').switched.from === 'gemini-2.5-flash', 'the AI grading page shows the switch');
        const q2 = await ai.chatJson([{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], { only: 'groq' });
        ok(q2.model === 'openai/gpt-oss-120b' && q2.data.ok, 'Groq: works with its current model, even without JSON mode');
      } catch (e) { ok(false, 'model switching: ' + e.message); }
      global.fetch = realFetch; ai.setMock(savedMock);
      delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY;
    }
    // ── Every AI service at its limit: the error says until when, so "Make rubrics" can wait ──
    {
      const realFetch = global.fetch, savedMock = aiCallsMockHolder.fn;
      ai.setMock(null);
      process.env.GROQ_API_KEY = 'test-key';
      await require('../src/settings').saveSettings({ aiOrder: ['groq'] });
      global.fetch = async () => new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } });
      let err = null;
      try { await ai.chatJson([{ role: 'user', content: 'u' }]); } catch (e) { err = e; }
      const secs = err && err.restingUntil ? (new Date(err.restingUntil) - Date.now()) / 1000 : 0;
      ok(secs > 20 && secs <= 31, 'all services at their limit: the error says when to try again (' + Math.round(secs) + ' s)');
      err = null;
      try { await ai.chatJson([{ role: 'user', content: 'u' }]); } catch (e) { err = e; }
      ok(err && err.restingUntil, 'still resting on the next call (no new request needed)');
      global.fetch = async () => new Response('{"error":{"message":"bad key"}}', { status: 401 });
      err = null;
      try { await ai.chatJson([{ role: 'user', content: 'u' }], { only: 'groq' }); } catch (e) { err = e; }
      ok(err && !err.restingUntil, 'other errors are not treated as "wait"');
      global.fetch = realFetch; ai.setMock(savedMock);
      delete process.env.GROQ_API_KEY;
    }

    // ── The database can sleep: with nothing due, the worker waits hours; a quiz deadline brings the check forward ──
    {
      await db.query(`UPDATE answers SET grade_status = 'done' WHERE grade_status IN ('pending', 'grading')`);
      await db.query(`UPDATE attempts SET status = 'SUBMITTED' WHERE status = 'IN_PROGRESS'`);
      await worker.tick();
      ok(worker.nextCheckIn() > 5 * 3600 * 1000, 'nothing due: the next database check is hours away (' + Math.round(worker.nextCheckIn() / 60000) + ' min)');
      const one = await db.one('SELECT id FROM answers LIMIT 1');
      await db.query(`UPDATE answers SET grade_status = 'pending', next_try_at = now() + interval '10 minutes' WHERE id = $1`, [one.id]);
      await worker.tick();
      const m = worker.nextCheckIn() / 60000;
      ok(m > 9 && m < 11, 'an answer to retry in 10 minutes: checked then (' + Math.round(m) + ' min)');
      await db.query(`UPDATE answers SET grade_status = 'done' WHERE id = $1`, [one.id]);
    }

    // ── Pages load ──
    for (const p of ['/', '/student', '/master', '/quiz', '/result', '/assets/theme.css', '/assets/common.js']) {
      const res = await fetch(BASE + p, { redirect: 'manual' });
      ok(res.status === 200, 'page ' + p + ' loads');
    }
  } catch (e) {
    console.error(e);
    failures++;
  } finally {
    server.close();
    await db.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();

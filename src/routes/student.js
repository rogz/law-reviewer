// Student dashboard, taking a quiz, and results.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const quizCore = require('../quiz');
const worker = require('../worker');
const credits = require('../credits');
const seb = require('../seb');
const payments = require('../payments');
const { getSettings } = require('../settings');
const { fail, str, isUuid, cleanCode } = require('../util');

const router = express.Router();
router.use(auth.requireUser);

// ───────── Dashboard ─────────

router.get('/home', async (req, res) => {
  const uid = req.user.id;
  const courses = await db.many(
    `SELECT c.id, c.name, c.description, c.image_at FROM courses c JOIN enrollments e ON e.course_id = c.id
      WHERE e.user_id = $1 AND NOT c.archived ORDER BY c.name`, [uid]);
  const quizzes = await db.many(
    `SELECT q.*, c.name AS course_name,
            (SELECT count(*)::int FROM attempts a WHERE a.quiz_id = q.id AND a.user_id = $1) AS used,
            (SELECT a.id FROM attempts a WHERE a.quiz_id = q.id AND a.user_id = $1 AND a.status = 'IN_PROGRESS' LIMIT 1) AS open_attempt,
            (SELECT max(a.score_pct) FROM attempts a WHERE a.quiz_id = q.id AND a.user_id = $1 AND a.status = 'SUBMITTED' AND a.pending = 0) AS best
       FROM quizzes q JOIN courses c ON c.id = q.course_id JOIN enrollments e ON e.course_id = c.id AND e.user_id = $1
      WHERE q.published AND NOT q.archived AND NOT c.archived
      ORDER BY c.name, q.created_at DESC`, [uid]);
  const attempts = await db.many(
    `SELECT a.id, a.status, a.started_at, a.submitted_at, a.score_pct, a.points_earned, a.points_total, a.pending, a.end_reason,
            q.title, q.release_mode, q.released, c.name AS course_name
       FROM attempts a JOIN quizzes q ON q.id = a.quiz_id JOIN courses c ON c.id = q.course_id
      WHERE a.user_id = $1 ORDER BY a.started_at DESC LIMIT 200`, [uid]);
  const s = await getSettings();
  // credits each quiz costs (questions it gives: its per-student number, or the whole approved bank when that is "all")
  const counts = {};
  for (const q of quizzes) {
    const tc = Object.values(q.topic_counts || {}).reduce((a, n) => a + (Number(n) > 0 ? Number(n) : 0), 0);
    counts[q.id] = tc || (Number(q.draw_count) > 0 ? Number(q.draw_count) : quizCore.plannedCount(q, await quizCore.pool(q)));
  }
  res.json({
    ok: true,
    wallet: await credits.wallet(req.user),
    courses: courses.map(({ image_at, ...c }) => ({ ...c, imageUrl: auth.courseImageUrl({ id: c.id, image_at }) })),
    quizzes: quizzes.map((q) => ({
      ...quizCore.publicQuiz(q), used: q.used, openAttempt: q.open_attempt, cost: quizCore.creditCost(q, counts[q.id], s),
      best: quizCore.resultsVisible(q) && q.best !== null ? Number(q.best) : null,
    })),
    attempts: attempts.map((a) => {
      const visible = quizCore.resultsVisible(a);
      return {
        id: a.id, title: a.title, courseName: a.course_name, status: a.status, startedAt: a.started_at, submittedAt: a.submitted_at,
        endReason: a.end_reason, pending: a.pending, visible,
        scorePct: visible && a.score_pct !== null ? Number(a.score_pct) : null,
      };
    }),
  });
});

router.post('/join', async (req, res) => {
  const code = cleanCode(req.body && req.body.code, 20);
  const c = await db.one('SELECT id, name FROM courses WHERE join_code = $1 AND NOT archived', [code]);
  if (!c) throw fail(404, 'NO_COURSE', 'No course has that join code. Check it with your quiz master.');
  await db.query('INSERT INTO enrollments (course_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.id, req.user.id]);
  await db.query('DELETE FROM join_requests WHERE course_id = $1 AND user_id = $2', [c.id, req.user.id]);
  res.json({ ok: true, course: c });
});

// ───────── Buying credits online (PayMongo) ─────────

router.get('/shop', async (req, res) => {
  const sh = await payments.shop();
  const mine = await db.many(`SELECT * FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`, [req.user.id]);
  res.json({ ok: true, enabled: sh.enabled, testMode: sh.testMode, packages: sh.enabled ? sh.packages : [], payments: mine.map(payments.publicPayment) });
});

// Start one of my passes now (a multi-day pass can start before the credits run out)
router.post('/start-pass', async (req, res) => {
  const w = await credits.wallet(req.user);
  if (!w.required) throw fail(400, 'FREE', 'Quizzes are free for you, so there is no need to start a pass.');
  const days = Math.floor(Number((req.body || {}).days) || 0);
  if (days < 1 || days > credits.MAX_PASS_DAYS) throw fail(400, 'NO_PASS', 'Choose which pass to start.');
  const until = await credits.startNow(req.user, days);
  res.json({ ok: true, passUntil: until, wallet: await credits.wallet(req.user) });
});

router.post('/buy', async (req, res) => {
  const r = await payments.startCheckout(req.user, String((req.body && req.body.packageId) || ''), seb.baseUrl(req));
  res.json({ ok: true, ...r });
});

// After PayMongo sends the student back: has it been paid? (adds the credits the first time it is)
router.get('/payments/:id', async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Not found.');
  const p = await db.one('SELECT * FROM payments WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
  if (!p) throw fail(404, 'NOT_FOUND', 'Payment not found.');
  let now = p;
  try { now = await payments.settle(p.id); } catch (e) { /* PayMongo busy: the page asks again */ }
  res.json({ ok: true, payment: payments.publicPayment(now), wallet: await credits.wallet(req.user) });
});

// ───────── Browse courses (like an online course catalog) ─────────

router.get('/catalog', async (req, res) => {
  const rows = await db.many(`SELECT c.id, c.name, c.description, c.join_mode, c.image_at,
      (SELECT count(*)::int FROM quizzes z WHERE z.course_id = c.id AND z.published AND NOT z.archived) AS quizzes,
      (SELECT count(*)::int FROM questions q WHERE q.course_id = c.id AND NOT q.archived AND q.rubric_status = 'approved') AS questions,
      (SELECT count(*)::int FROM enrollments e WHERE e.course_id = c.id) AS students,
      EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id = c.id AND e.user_id = $1) AS joined,
      (SELECT r.status FROM join_requests r WHERE r.course_id = c.id AND r.user_id = $1) AS request
    FROM courses c WHERE NOT c.archived AND c.listed ORDER BY c.name`, [req.user.id]);
  res.json({ ok: true, courses: rows.map((c) => ({ id: c.id, name: c.name, description: c.description, imageUrl: auth.courseImageUrl(c), joinMode: c.join_mode,
    quizzes: c.quizzes, questions: c.questions, students: c.students, status: c.joined ? 'joined' : (c.request === 'pending' || c.request === 'declined') ? c.request : 'none' })) });
});

async function listedCourse(id) {
  const c = isUuid(id) ? await db.one('SELECT id, name, join_mode FROM courses WHERE id = $1 AND NOT archived AND listed', [id]) : null;
  if (!c) throw fail(404, 'NO_COURSE', 'That course is not open for joining.');
  return c;
}

// Ask to join (or join right away when the course is open to everyone)
router.post('/courses/:id/request', async (req, res) => {
  const c = await listedCourse(req.params.id);
  if (await db.one('SELECT 1 FROM enrollments WHERE course_id = $1 AND user_id = $2', [c.id, req.user.id])) return res.json({ ok: true, status: 'joined', course: c });
  if (c.join_mode === 'open') {
    await db.query('INSERT INTO enrollments (course_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.id, req.user.id]);
    return res.json({ ok: true, status: 'joined', course: c });
  }
  const msg = str(req.body && req.body.message, 500);
  await db.query(`INSERT INTO join_requests (course_id, user_id, message) VALUES ($1, $2, $3)
    ON CONFLICT (course_id, user_id) DO UPDATE SET status = 'pending', message = EXCLUDED.message, created_at = now(), decided_at = NULL, decided_by = NULL`,
    [c.id, req.user.id, msg]);
  res.json({ ok: true, status: 'pending', course: c });
});

router.post('/courses/:id/cancel-request', async (req, res) => {
  if (isUuid(req.params.id)) await db.query(`DELETE FROM join_requests WHERE course_id = $1 AND user_id = $2 AND status = 'pending'`, [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// ───────── Taking a quiz ─────────

async function myAttempt(req, id) {
  if (!isUuid(id)) throw fail(404, 'NOT_FOUND', 'Quiz attempt not found.');
  const a = await db.one(
    `SELECT a.*, u.name AS student_name, q.title, q.instructions, q.focus_warnings AS allowed_warnings, q.focus_action, q.block_copy_paste, q.time_limit_min,
            q.show_guided, q.release_mode, q.released, q.course_id, c.name AS course_name
       FROM attempts a JOIN users u ON u.id = a.user_id JOIN quizzes q ON q.id = a.quiz_id JOIN courses c ON c.id = q.course_id
      WHERE a.id = $1`, [id]);
  if (!a || (a.user_id !== req.user.id && !auth.isStaff(req.user))) throw fail(404, 'NOT_FOUND', 'Quiz attempt not found.');
  return a;
}

/** Ends the attempt if its time is up. Returns the fresh row. */
async function checkDeadline(a) {
  if (a.status === 'IN_PROGRESS' && a.deadline && new Date(a.deadline).getTime() + 60000 < Date.now()) {
    await worker.finishAttempt(a.id, 'SUBMITTED', 'Time ran out');
    a.status = 'SUBMITTED';
  }
  return a;
}

// Information for the rules screen before starting
router.get('/quiz/:id', async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Quiz not found.');
  const q = await db.one(`SELECT q.*, c.name AS course_name FROM quizzes q JOIN courses c ON c.id = q.course_id WHERE q.id = $1`, [req.params.id]);
  if (!q || (!auth.isStaff(req.user) && !q.published)) throw fail(404, 'NOT_FOUND', 'Quiz not found.');
  const enrolled = await db.one('SELECT 1 FROM enrollments WHERE course_id = $1 AND user_id = $2', [q.course_id, req.user.id]);
  if (!enrolled && !auth.isStaff(req.user)) throw fail(403, 'NOT_ENROLLED', 'Join the course ' + q.course_name + ' first (ask your quiz master for the join code).');
  const pool = await quizCore.pool(q);
  const used = (await db.one('SELECT count(*)::int AS n FROM attempts WHERE quiz_id = $1 AND user_id = $2', [q.id, req.user.id])).n;
  const open = await db.one(`SELECT id FROM attempts WHERE quiz_id = $1 AND user_id = $2 AND status = 'IN_PROGRESS'`, [q.id, req.user.id]);
  const s = await getSettings();
  const count = quizCore.plannedCount(q, pool), cost = quizCore.creditCost(q, count, s);
  const same = used && !open ? await quizCore.lastSet(req.user.id, q.id, pool) : [];
  const sameSet = same.length ? { count: same.length, cost: quizCore.creditCost(q, same.length, s) } : null;
  res.json({ ok: true, quiz: { ...quizCore.publicQuiz(q), questionCount: count, cost, used, sameSet, openAttempt: open ? open.id : null }, wallet: await credits.wallet(req.user, cost), canBuy: (await payments.shop()).enabled, seb: await sebInfo(req, q) });
});

/** Safe Exam Browser for this quiz: needed?, what this browser is, and the link that opens the quiz in SEB. Staff are exempt. */
async function sebInfo(req, q) {
  const s = await getSettings();
  const level = seb.fromCookie(req, q.id);
  return { required: !!q.require_seb && !auth.isStaff(req.user), level, ok: seb.accepted(level, s.sebStrict), strict: !!s.sebStrict,
    inSeb: !!level || seb.isSebAgent(req.get('user-agent')), launchUrl: seb.launchUrl(req, q.id), checkUrl: seb.launchUrl(req, 'check') };
}

router.post('/start', async (req, res) => {
  const quizId = req.body && req.body.quizId;
  if (!isUuid(quizId)) throw fail(404, 'NOT_FOUND', 'Quiz not found.');
  const q = await db.one('SELECT * FROM quizzes WHERE id = $1', [quizId]);
  if (!q || q.archived || (!q.published && !auth.isStaff(req.user))) throw fail(404, 'NOT_FOUND', 'Quiz not found.');
  if (!auth.isStaff(req.user) && !(await db.one('SELECT 1 FROM enrollments WHERE course_id = $1 AND user_id = $2', [q.course_id, req.user.id]))) {
    throw fail(403, 'NOT_ENROLLED', 'Join the course first.');
  }
  const open = await db.one(`SELECT id FROM attempts WHERE quiz_id = $1 AND user_id = $2 AND status = 'IN_PROGRESS'`, [q.id, req.user.id]);
  if (open) return res.json({ ok: true, attemptId: open.id, resumed: true });
  const ws = quizCore.windowStatus(q);
  if (ws === 'upcoming') throw fail(400, 'NOT_OPEN', 'This quiz is not open yet.');
  if (ws === 'closed') throw fail(400, 'CLOSED', 'This quiz is closed.');
  const used = (await db.one('SELECT count(*)::int AS n FROM attempts WHERE quiz_id = $1 AND user_id = $2', [q.id, req.user.id])).n;
  if (q.max_attempts > 0 && used >= q.max_attempts) throw fail(400, 'NO_TRIES', 'You have used all your tries for this quiz.');
  const sb = await sebInfo(req, q);
  if (sb.required && !sb.ok) throw fail(403, 'SEB_REQUIRED', 'This quiz must be taken in Safe Exam Browser. Click "Open in Safe Exam Browser" on the quiz page.');
  const pool = await quizCore.pool(q);
  // "Same questions as my last try" (retakes only); otherwise a new draw that prefers questions not seen yet
  const sameSet = !!(req.body && req.body.sameSet) && used > 0;
  const picked = sameSet ? await quizCore.lastSet(req.user.id, q.id, pool) : quizCore.draw(q, pool, await quizCore.seenBy(req.user.id, q.course_id));
  if (sameSet && !picked.length) throw fail(400, 'NO_SAME_SET', 'The questions of your last try are no longer in this quiz. Choose "New questions".');
  if (!picked.length) throw fail(400, 'EMPTY', 'This quiz has no questions ready yet. Tell your quiz master.');
  let deadline = q.time_limit_min > 0 ? new Date(Date.now() + q.time_limit_min * 60000) : null;
  if (q.closes_at && (!deadline || new Date(q.closes_at) < deadline)) deadline = new Date(q.closes_at);
  const cost = quizCore.creditCost(q, picked.length, await getSettings()); // settings read before the transaction
  const id = await db.tx(async (t) => {
    const a = (await t.query('INSERT INTO attempts (quiz_id, user_id, deadline) VALUES ($1, $2, $3) RETURNING id', [q.id, req.user.id, deadline])).rows[0];
    const paidWith = await credits.charge(t, req.user, a.id, q.title, cost);
    await t.query('UPDATE attempts SET paid_with = $2 WHERE id = $1', [a.id, paidWith]);
    for (let i = 0; i < picked.length; i++) {
      await t.query('INSERT INTO answers (attempt_id, question_id, position, points_max) VALUES ($1, $2, $3, $4)', [a.id, picked[i].id, i + 1, picked[i].points]);
    }
    await t.query(`INSERT INTO events (attempt_id, event, detail) VALUES ($1, 'START', $2)`, [a.id, str(req.get('user-agent'), 200)]);
    if (sameSet) await t.query(`INSERT INTO events (attempt_id, event, detail) VALUES ($1, 'SAME_SET', 'Same questions as the last try')`, [a.id]);
    if (sb.level) await t.query(`INSERT INTO events (attempt_id, event, detail) VALUES ($1, 'SEB', $2)`, [a.id, sb.level === 'verified' ? 'Safe Exam Browser: verified (settings match)' : 'Safe Exam Browser: detected (settings not verified)']);
    return a.id;
  });
  res.json({ ok: true, attemptId: id });
});

router.get('/attempt/:id', async (req, res) => {
  const a = await checkDeadline(await myAttempt(req, req.params.id));
  const qs = await db.many(
    `SELECT an.position, an.body, an.points_max, q.question, q.topic FROM answers an JOIN questions q ON q.id = an.question_id
      WHERE an.attempt_id = $1 ORDER BY an.position`, [a.id]);
  res.json({
    ok: true,
    attempt: {
      id: a.id, quizId: a.quiz_id, title: a.title, courseName: a.course_name, instructions: a.instructions, status: a.status,
      deadline: a.deadline, serverNow: new Date(), focusWarnings: a.focus_warnings, allowedWarnings: a.allowed_warnings,
      focusAction: a.focus_action, blockCopyPaste: a.block_copy_paste, endReason: a.end_reason, inSeb: !!seb.fromCookie(req, a.quiz_id),
      questions: a.status === 'IN_PROGRESS' ? qs.map((r) => ({ position: r.position, question: r.question, topic: r.topic, points: Number(r.points_max), answer: r.body })) : [],
    },
  });
});

/** Saves the answers typed so far. { answers: { position: text } } */
async function saveAnswers(a, answers) {
  if (!answers || typeof answers !== 'object') return;
  for (const [pos, text] of Object.entries(answers)) {
    const p = Number(pos);
    if (!Number.isInteger(p) || p < 1) continue;
    await db.query(`UPDATE answers SET body = $3 WHERE attempt_id = $1 AND position = $2 AND grade_status = 'waiting'`, [a.id, p, str(text, 20000)]);
  }
}

router.post('/attempt/:id/save', async (req, res) => {
  const a = await checkDeadline(await myAttempt(req, req.params.id));
  if (a.user_id !== req.user.id) throw fail(403, 'FORBIDDEN', 'Only the student can change these answers.');
  if (a.status !== 'IN_PROGRESS') return res.json({ ok: true, status: a.status });
  await saveAnswers(a, req.body && req.body.answers);
  await db.query('UPDATE attempts SET last_seen = now() WHERE id = $1', [a.id]);
  res.json({ ok: true, status: 'IN_PROGRESS', serverNow: new Date() });
});

/**
 * The student left the quiz page (another tab, Alt+Tab, another window). The server keeps the count:
 * each time away is one warning; after the allowed warnings the quiz is handed in, voided, or (record) just noted.
 */
router.post('/attempt/:id/leave', async (req, res) => {
  const a = await checkDeadline(await myAttempt(req, req.params.id));
  if (a.user_id !== req.user.id) throw fail(403, 'FORBIDDEN', 'Not your quiz.');
  if (a.status !== 'IN_PROGRESS') return res.json({ ok: true, status: a.status });
  const b = req.body || {};
  const event = ['TAB_SWITCH', 'LEFT_WINDOW', 'AWAY_TOO_LONG'].includes(b.event) ? b.event : 'LEFT_WINDOW';
  await saveAnswers(a, b.answers);
  await db.query('UPDATE attempts SET left_count = left_count + 1, last_seen = now() WHERE id = $1', [a.id]);
  // Inside Safe Exam Browser (its cookie for this quiz), SEB itself blocks other apps and Alt+Tab, so a focus loss there is
  // SEB's own pop-up or a system message (in Exam Wizard a flickering SEB pop-up voided a student): recorded, never warned or voided.
  const inSeb = !!seb.fromCookie(req, a.quiz_id);
  if (a.focus_action === 'record' || inSeb) {
    await db.query('INSERT INTO events (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, event, inSeb ? 'Recorded (inside Safe Exam Browser, which blocks other apps)' : 'Recorded (allowed in this quiz)']);
    return res.json({ ok: true, status: 'IN_PROGRESS', recorded: true });
  }
  if (a.focus_warnings >= a.allowed_warnings || event === 'AWAY_TOO_LONG') {
    const voided = a.focus_action === 'void';
    const reason = event === 'AWAY_TOO_LONG' ? 'Away from the quiz for too long' : 'Left the quiz page after ' + a.allowed_warnings + ' warning' + (a.allowed_warnings === 1 ? '' : 's');
    await db.query('INSERT INTO events (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, event, voided ? 'Voided: ' + reason : 'Handed in: ' + reason]);
    await worker.finishAttempt(a.id, voided ? 'VOIDED' : 'SUBMITTED', reason);
    return res.json({ ok: true, status: voided ? 'VOIDED' : 'SUBMITTED', reason });
  }
  const used = a.focus_warnings + 1;
  await db.query('UPDATE attempts SET focus_warnings = $2 WHERE id = $1', [a.id, used]);
  await db.query('INSERT INTO events (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, event, 'Warning ' + used + ' of ' + a.allowed_warnings]);
  res.json({ ok: true, status: 'IN_PROGRESS', warningsUsed: used, allowed: a.allowed_warnings });
});

router.post('/attempt/:id/submit', async (req, res) => {
  const a = await myAttempt(req, req.params.id);
  if (a.user_id !== req.user.id) throw fail(403, 'FORBIDDEN', 'Not your quiz.');
  if (a.status === 'IN_PROGRESS') {
    const late = a.deadline && new Date(a.deadline).getTime() + 60000 < Date.now();
    if (!late) await saveAnswers(a, req.body && req.body.answers);
    await worker.finishAttempt(a.id, 'SUBMITTED', late ? 'Time ran out' : req.body && req.body.auto ? 'Time ran out' : null);
    worker.tick();
  }
  res.json({ ok: true });
});

// ───────── Results ─────────

router.get('/result/:id', async (req, res) => {
  const a = await checkDeadline(await myAttempt(req, req.params.id));
  const staff = auth.isStaff(req.user);
  const visible = staff || quizCore.resultsVisible(a);
  const rows = await db.many(
    `SELECT an.*, q.question, q.guided_answer, q.topic, q.qcode FROM answers an JOIN questions q ON q.id = an.question_id
      WHERE an.attempt_id = $1 ORDER BY an.position`, [a.id]);
  res.json({
    ok: true,
    result: {
      id: a.id, title: a.title, courseName: a.course_name, studentName: a.student_name, status: a.status, endReason: a.end_reason, startedAt: a.started_at,
      submittedAt: a.submitted_at, focusWarnings: a.focus_warnings, leftCount: a.left_count, visible, pending: a.pending,
      scorePct: visible && a.score_pct !== null ? Number(a.score_pct) : null,
      pointsEarned: visible && a.points_earned !== null ? Number(a.points_earned) : null,
      pointsTotal: a.points_total !== null ? Number(a.points_total) : rows.reduce((s, r) => s + Number(r.points_max), 0),
      answers: rows.map((r) => ({
        id: r.id, position: r.position, question: r.question, topic: r.topic, answer: r.body, pointsMax: Number(r.points_max),
        gradeStatus: r.grade_status,
        pointsEarned: visible && r.points_earned !== null ? Number(r.points_earned) : null,
        grading: visible ? r.grading : null,
        masterComment: visible ? r.master_comment : null,
        overridden: r.overridden, flagged: r.flagged, flagNote: r.flag_note,
        guidedAnswer: visible && (a.show_guided || staff) && a.status !== 'IN_PROGRESS' ? r.guided_answer : null,
      })),
    },
  });
});

router.post('/result/:id/flag', async (req, res) => {
  const a = await myAttempt(req, req.params.id);
  if (a.user_id !== req.user.id) throw fail(403, 'FORBIDDEN', 'Not your quiz.');
  const b = req.body || {};
  const note = str(b.note, 1000);
  if (!note) throw fail(400, 'NOTE', 'Tell your quiz master why the grade should be checked.');
  const r = await db.query(`UPDATE answers SET flagged = true, flag_note = $3, review_done = false WHERE attempt_id = $1 AND position = $2 AND grade_status = 'done' RETURNING id`,
    [a.id, Number(b.position), note]);
  if (!r.rows.length) throw fail(400, 'NOT_GRADED', 'This answer has not been graded yet.');
  res.json({ ok: true });
});

module.exports = router;

// Quiz master (and admin) pages: courses, question bank, rubrics, quizzes, results, review queue, AI and users.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const ai = require('../ai');
const grading = require('../grading');
const quizCore = require('../quiz');
const worker = require('../worker');
const payments = require('../payments');
const { getSettings, saveSettings } = require('../settings');
const credits = require('../credits');
const storage = require('../storage');
const mailer = require('../mailer');
const { fail, str, int, bool, isUuid, randomCode, parseCsv, toCsv, emailOk, parseImage } = require('../util');

const router = express.Router();
router.use(auth.requireRole('admin', 'master'));
const adminOnly = auth.requireRole('admin');
const ROLES = ['student', 'master', 'admin'];
// The account from the server set-up (ADMIN_EMAIL): other admins cannot change or turn it off
const mainAdminEmail = () => String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();

const need = async (sql, id, what) => {
  if (!isUuid(id)) throw fail(404, 'NOT_FOUND', what + ' not found.');
  const row = await db.one(sql, [id]);
  if (!row) throw fail(404, 'NOT_FOUND', what + ' not found.');
  return row;
};
const getCourse = (id) => need('SELECT * FROM courses WHERE id = $1', id, 'Course');
const getQuestion = (id) => need('SELECT * FROM questions WHERE id = $1', id, 'Question');
const getQuiz = (id) => need('SELECT q.*, c.name AS course_name FROM quizzes q JOIN courses c ON c.id = q.course_id WHERE q.id = $1', id, 'Quiz');

async function uniqueJoinCode() {
  for (;;) { const c = randomCode(6); if (!(await db.one('SELECT 1 FROM courses WHERE join_code = $1', [c]))) return c; }
}

// ───────── Overview ─────────

router.get('/overview', async (req, res) => {
  const n = await db.one(`SELECT
      (SELECT count(*)::int FROM courses WHERE NOT archived) AS courses,
      (SELECT count(*)::int FROM questions WHERE NOT archived) AS questions,
      (SELECT count(*)::int FROM questions WHERE NOT archived AND rubric_status <> 'approved') AS unapproved,
      (SELECT count(*)::int FROM quizzes WHERE published AND NOT archived) AS quizzes,
      (SELECT count(*)::int FROM users WHERE role = 'student') AS students,
      (SELECT count(*)::int FROM answers WHERE grade_status IN ('pending', 'grading')) AS grading,
      (SELECT count(*)::int FROM answers WHERE grade_status = 'failed') AS failed,
      (SELECT count(*)::int FROM answers WHERE (needs_review OR flagged) AND NOT review_done AND grade_status = 'done') AS review,
      (SELECT count(*)::int FROM questions WHERE NOT archived AND rubric_status = 'approved') AS approved,
      (SELECT count(*)::int FROM questions WHERE NOT archived AND rubric_status = 'approved' AND NOT rubric_verified) AS unverified,
      (SELECT count(*)::int FROM quizzes WHERE NOT archived) AS "quizzesAll",
      (SELECT count(*)::int FROM enrollments) AS enrolled,
      (SELECT count(*)::int FROM attempts WHERE status = 'SUBMITTED' AND submitted_at > now() - interval '7 days') AS "handedInWeek",
      (SELECT round(avg(score_pct), 1) FROM attempts WHERE status = 'SUBMITTED' AND pending = 0 AND score_pct IS NOT NULL AND submitted_at > now() - interval '30 days') AS "avgScore",
      (SELECT count(*)::int FROM join_requests WHERE status = 'pending') AS requests,
      (SELECT count(*)::int FROM attempts WHERE status = 'IN_PROGRESS') AS "takingNow",
      (SELECT count(*)::int FROM contact_messages WHERE NOT done) AS messages`);
  if (req.user.role !== 'admin') n.messages = 0;
  if (n.avgScore !== null) n.avgScore = Number(n.avgScore);
  // Quizzes handed in per day, last 14 days (site time zone)
  const tz = process.env.TIME_ZONE || 'Asia/Manila';
  const days = await db.many(`SELECT to_char(d, 'YYYY-MM-DD') AS day,
      (SELECT count(*)::int FROM attempts a WHERE a.status = 'SUBMITTED' AND (a.submitted_at AT TIME ZONE $1)::date = d) AS n
    FROM generate_series((now() AT TIME ZONE $1)::date - 13, (now() AT TIME ZONE $1)::date, interval '1 day') AS g(d0), LATERAL (SELECT g.d0::date AS d) x
    ORDER BY d`, [tz]);
  const recent = await db.many(`SELECT a.id, a.status, a.score_pct, a.pending, a.submitted_at, u.id AS user_id, u.name, u.nickname, u.avatar_at, q.title
    FROM attempts a JOIN users u ON u.id = a.user_id JOIN quizzes q ON q.id = a.quiz_id
    WHERE a.status <> 'IN_PROGRESS' ORDER BY a.submitted_at DESC NULLS LAST LIMIT 6`);
  res.json({ ok: true, counts: n, role: req.user.role, days,
    recent: recent.map((r) => ({ id: r.id, status: r.status, name: r.name, nickname: r.nickname, avatarUrl: auth.avatarUrl({ id: r.user_id, avatar_at: r.avatar_at }), title: r.title, submittedAt: r.submitted_at, pending: r.pending,
      scorePct: r.score_pct === null ? null : Number(r.score_pct) })) });
});

// ───────── Courses ─────────

router.get('/courses', async (req, res) => {
  const rows = await db.many(`SELECT c.*,
      (SELECT count(*)::int FROM questions q WHERE q.course_id = c.id AND NOT q.archived) AS questions,
      (SELECT count(*)::int FROM questions q WHERE q.course_id = c.id AND NOT q.archived AND q.rubric_status = 'approved') AS ready,
      (SELECT count(*)::int FROM enrollments e WHERE e.course_id = c.id) AS students,
      (SELECT count(*)::int FROM quizzes z WHERE z.course_id = c.id AND NOT z.archived) AS quizzes,
      (SELECT count(*)::int FROM join_requests r WHERE r.course_id = c.id AND r.status = 'pending') AS requests
    FROM courses c ORDER BY c.archived, c.name`);
  res.json({ ok: true, courses: rows.map((c) => ({ id: c.id, name: c.name, description: c.description, imageUrl: auth.courseImageUrl(c), joinCode: c.join_code, archived: c.archived,
    questions: c.questions, ready: c.ready, students: c.students, quizzes: c.quizzes, listed: c.listed, joinMode: c.join_mode, requests: c.requests })) });
});

router.post('/courses', async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 160);
  if (!name) throw fail(400, 'NAME', 'Give the course a name.');
  const joinMode = b.joinMode === 'open' ? 'open' : 'request';
  if (b.id) {
    await getCourse(b.id);
    await db.query('UPDATE courses SET name = $2, description = $3, archived = $4, listed = $5, join_mode = $6 WHERE id = $1',
      [b.id, name, str(b.description, 2000), bool(b.archived, false), bool(b.listed, true), joinMode]);
    return res.json({ ok: true, id: b.id });
  }
  const c = await db.one('INSERT INTO courses (name, description, join_code, listed, join_mode) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [name, str(b.description, 2000), await uniqueJoinCode(), bool(b.listed, true), joinMode]);
  res.json({ ok: true, id: c.id });
});

// Course picture: { image: data URL } or { remove: true }. The page makes it a 960 × 540 JPEG first.
router.post('/courses/:id/image', async (req, res) => {
  const c = await getCourse(req.params.id);
  if (req.body && req.body.remove) {
    await db.query('DELETE FROM course_images WHERE course_id = $1', [c.id]);
    await db.query('UPDATE courses SET image_at = NULL WHERE id = $1', [c.id]);
    return res.json({ ok: true, imageUrl: '' });
  }
  const img = parseImage(req.body && req.body.image, 600);
  await db.query(`INSERT INTO course_images (course_id, mime, image) VALUES ($1, $2, $3)
    ON CONFLICT (course_id) DO UPDATE SET mime = EXCLUDED.mime, image = EXCLUDED.image`, [c.id, img.mime, img.base64]);
  const r = await db.one('UPDATE courses SET image_at = now() WHERE id = $1 RETURNING id, image_at', [c.id]);
  res.json({ ok: true, imageUrl: auth.courseImageUrl(r) });
});

router.post('/courses/:id/new-code', async (req, res) => {
  await getCourse(req.params.id);
  const code = await uniqueJoinCode();
  await db.query('UPDATE courses SET join_code = $2 WHERE id = $1', [req.params.id, code]);
  res.json({ ok: true, joinCode: code });
});

router.get('/courses/:id/students', async (req, res) => {
  await getCourse(req.params.id);
  const rows = await db.many(`SELECT u.id, u.name, u.email, u.student_no, u.school, e.created_at FROM enrollments e JOIN users u ON u.id = e.user_id
    WHERE e.course_id = $1 ORDER BY u.name`, [req.params.id]);
  res.json({ ok: true, students: rows });
});

// Students asking to join (waiting ones first, then the last 30 decided)
router.get('/join-requests', async (req, res) => {
  const rows = await db.many(`SELECT r.course_id, r.user_id, r.status, r.message, r.created_at, r.decided_at, c.name AS course,
      u.name, u.nickname, u.email, u.student_no, u.school, u.avatar_at, d.name AS decided_by
    FROM join_requests r JOIN courses c ON c.id = r.course_id JOIN users u ON u.id = r.user_id LEFT JOIN users d ON d.id = r.decided_by
    ORDER BY (r.status = 'pending') DESC, coalesce(r.decided_at, r.created_at) DESC LIMIT 200`);
  const pending = rows.filter((r) => r.status === 'pending');
  const decided = rows.filter((r) => r.status !== 'pending').slice(0, 30);
  res.json({ ok: true, requests: [...pending, ...decided].map((r) => ({ courseId: r.course_id, userId: r.user_id, status: r.status, message: r.message,
    createdAt: r.created_at, decidedAt: r.decided_at, decidedBy: r.decided_by, course: r.course, name: r.name, nickname: r.nickname, email: r.email,
    studentNo: r.student_no, school: r.school, avatarUrl: auth.avatarUrl({ id: r.user_id, avatar_at: r.avatar_at }) })) });
});

router.post('/join-requests', async (req, res) => {
  const b = req.body || {};
  const approve = b.action === 'approve';
  if (!approve && b.action !== 'decline') throw fail(400, 'ACTION', 'Unknown action.');
  const list = Array.isArray(b.items) ? b.items.slice(0, 500) : [];
  let n = 0;
  for (const it of list) {
    if (!isUuid(it.courseId) || !isUuid(it.userId)) continue;
    const r = await db.one(`UPDATE join_requests SET status = $3, decided_at = now(), decided_by = $4
      WHERE course_id = $1 AND user_id = $2 AND status = 'pending' RETURNING course_id`, [it.courseId, it.userId, approve ? 'approved' : 'declined', req.user.id]);
    if (!r) continue;
    if (approve) await db.query('INSERT INTO enrollments (course_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [it.courseId, it.userId]);
    n++;
  }
  res.json({ ok: true, done: n });
});

router.post('/courses/:id/remove-student', async (req, res) => {
  await db.query('DELETE FROM enrollments WHERE course_id = $1 AND user_id = $2', [req.params.id, req.body && req.body.userId]);
  res.json({ ok: true });
});

// ───────── Question bank ─────────

const publicQuestion = (q) => ({
  id: q.id, courseId: q.course_id, qcode: q.qcode, topic: q.topic, question: q.question, guidedAnswer: q.guided_answer, points: Number(q.points),
  rubric: q.rubric, rubricStatus: q.rubric_status, rubricVerified: q.rubric_status === 'approved' && q.rubric_verified, rubricModel: q.rubric_model, archived: q.archived, createdAt: q.created_at, updatedAt: q.updated_at,
});

router.get('/courses/:id/questions', async (req, res) => {
  await getCourse(req.params.id);
  const rows = await db.many('SELECT * FROM questions WHERE course_id = $1 ORDER BY archived, qcode', [req.params.id]);
  res.json({ ok: true, questions: rows.map(publicQuestion) });
});

function cleanQuestion(b) {
  const q = {
    qcode: str(b.qcode, 60), topic: str(b.topic, 120), question: str(b.question, 20000), guided_answer: str(b.guidedAnswer, 30000),
    points: Math.round(Math.max(0, Math.min(1000, Number(b.points) || 0)) * 100) / 100,
  };
  if (!q.question) throw fail(400, 'QUESTION', 'Type the question.');
  if (!q.guided_answer) throw fail(400, 'GUIDED', 'Type the guided answer: the AI grades against it.');
  if (!(q.points > 0)) throw fail(400, 'POINTS', 'Points must be more than 0.');
  return q;
}

async function nextCode(courseId) {
  const c = await getCourse(courseId);
  const prefix = (c.name.match(/\b[A-Za-z0-9]/g) || ['Q']).join('').toUpperCase().slice(0, 4);
  const n = (await db.one('SELECT count(*)::int AS n FROM questions WHERE course_id = $1', [courseId])).n;
  for (let i = n + 1; ; i++) { const code = prefix + '-' + String(i).padStart(3, '0'); if (!(await db.one('SELECT 1 FROM questions WHERE course_id = $1 AND qcode = $2', [courseId, code]))) return code; }
}

router.post('/questions', async (req, res) => {
  const b = req.body || {};
  const q = cleanQuestion(b);
  if (b.id) {
    const old = await getQuestion(b.id);
    const qcode = q.qcode || old.qcode;
    if (await db.one('SELECT 1 FROM questions WHERE course_id = $1 AND qcode = $2 AND id <> $3', [old.course_id, qcode, old.id])) throw fail(409, 'CODE', 'Another question already uses the ID ' + qcode + '.');
    // a changed question or guided answer needs its rubric checked again
    const changed = old.question !== q.question || old.guided_answer !== q.guided_answer;
    await db.query(`UPDATE questions SET qcode = $2, topic = $3, question = $4, guided_answer = $5, points = $6, updated_at = now(),
        rubric_status = CASE WHEN $7 AND rubric_status = 'approved' THEN 'draft' ELSE rubric_status END,
        rubric_verified = CASE WHEN $7 THEN false ELSE rubric_verified END WHERE id = $1`,
      [old.id, qcode, q.topic, q.question, q.guided_answer, q.points, changed]);
    return res.json({ ok: true, id: old.id, rubricNeedsCheck: changed && old.rubric_status === 'approved' });
  }
  await getCourse(b.courseId);
  const qcode = q.qcode || await nextCode(b.courseId);
  if (await db.one('SELECT 1 FROM questions WHERE course_id = $1 AND qcode = $2', [b.courseId, qcode])) throw fail(409, 'CODE', 'Another question already uses the ID ' + qcode + '.');
  const row = await db.one(`INSERT INTO questions (course_id, qcode, topic, question, guided_answer, points) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [b.courseId, qcode, q.topic, q.question, q.guided_answer, q.points]);
  res.json({ ok: true, id: row.id });
});

router.post('/questions/:id/archive', async (req, res) => {
  const q = await getQuestion(req.params.id);
  const used = await db.one('SELECT 1 FROM answers WHERE question_id = $1 LIMIT 1', [q.id]);
  if (used || bool(req.body && req.body.archive, true) === false) {
    await db.query('UPDATE questions SET archived = $2 WHERE id = $1', [q.id, bool(req.body && req.body.archive, true)]);
    return res.json({ ok: true, archived: true });
  }
  await db.query('DELETE FROM questions WHERE id = $1', [q.id]);
  res.json({ ok: true, deleted: true });
});

/** CSV columns (first row): QuestionID, Topic, Question, GuidedAnswer, Points. Names are matched loosely. */
function readBankCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw fail(400, 'EMPTY', 'The file has no questions (the first row must be the column names).');
  const head = rows[0].map((h) => String(h).toLowerCase().replace(/[^a-z]/g, ''));
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const ci = { qcode: col('questionid', 'id', 'code', 'qid'), topic: col('topic', 'subtopic'), question: col('question', 'questions'),
    guided: col('guidedanswer', 'answer', 'suggestedanswer', 'modelanswer', 'guided'), points: col('points', 'point', 'score', 'maxpoints') };
  if (ci.question < 0 || ci.guided < 0) throw fail(400, 'COLUMNS', 'The first row needs at least the columns Question and GuidedAnswer.');
  const out = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (k) => (ci[k] >= 0 ? String(r[ci[k]] || '').trim() : '');
    const item = { row: i + 2, qcode: cell('qcode'), topic: cell('topic'), question: cell('question'), guidedAnswer: cell('guided'), points: cell('points') || '10', problems: [] };
    if (!item.question) item.problems.push('no question');
    if (!item.guidedAnswer) item.problems.push('no guided answer');
    if (!(Number(item.points) > 0)) item.problems.push('points must be a number above 0');
    out.push(item);
  });
  return out;
}

router.post('/courses/:id/import', express.json({ limit: '10mb' }), async (req, res) => {
  await getCourse(req.params.id);
  const items = readBankCsv(req.body && req.body.csv);
  const existing = new Set((await db.many('SELECT qcode FROM questions WHERE course_id = $1', [req.params.id])).map((r) => r.qcode));
  const seen = new Set();
  for (const it of items) {
    if (it.qcode && seen.has(it.qcode)) it.problems.push('the ID ' + it.qcode + ' is used twice in the file');
    if (it.qcode) seen.add(it.qcode);
    it.update = !!it.qcode && existing.has(it.qcode);
  }
  const good = items.filter((i) => !i.problems.length);
  if (!bool(req.body.save, false)) return res.json({ ok: true, preview: items, good: good.length });
  let added = 0, updated = 0;
  for (const it of good) {
    const q = cleanQuestion(it);
    if (it.update) {
      await db.query(`UPDATE questions SET topic = $3, question = $4, guided_answer = $5, points = $6, updated_at = now(), archived = false,
          rubric_status = CASE WHEN (question <> $4 OR guided_answer <> $5) AND rubric_status = 'approved' THEN 'draft' ELSE rubric_status END,
          rubric_verified = CASE WHEN question <> $4 OR guided_answer <> $5 THEN false ELSE rubric_verified END
        WHERE course_id = $1 AND qcode = $2`, [req.params.id, it.qcode, q.topic, q.question, q.guided_answer, q.points]);
      updated++;
    } else {
      await db.query(`INSERT INTO questions (course_id, qcode, topic, question, guided_answer, points) VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.params.id, it.qcode || await nextCode(req.params.id), q.topic, q.question, q.guided_answer, q.points]);
      added++;
    }
  }
  res.json({ ok: true, added, updated, skipped: items.length - good.length });
});

// Move questions to another course (e.g. a CSV uploaded into the wrong course). Questions someone already answered in a quiz
// stay, so old results keep their course; so does a question whose ID the other course already uses.
router.post('/questions/move', async (req, res) => {
  const b = req.body || {};
  const to = await getCourse(b.courseId);
  const ids = (Array.isArray(b.ids) ? b.ids : []).filter(isUuid).slice(0, 2000);
  let moved = 0, used = 0, clash = 0;
  for (const id of ids) {
    const q = await db.one('SELECT id, course_id, qcode FROM questions WHERE id = $1', [id]);
    if (!q || q.course_id === to.id) continue;
    if (await db.one('SELECT 1 FROM answers WHERE question_id = $1 LIMIT 1', [id])) { used++; continue; }
    if (await db.one('SELECT 1 FROM questions WHERE course_id = $1 AND qcode = $2', [to.id, q.qcode])) { clash++; continue; }
    await db.query('UPDATE questions SET course_id = $2, updated_at = now() WHERE id = $1', [id, to.id]);
    moved++;
  }
  res.json({ ok: true, moved, used, clash });
});

router.get('/courses/:id/questions.csv', async (req, res) => {
  const c = await getCourse(req.params.id);
  const rows = await db.many('SELECT * FROM questions WHERE course_id = $1 AND NOT archived ORDER BY qcode', [c.id]);
  res.set('Content-Disposition', `attachment; filename="${c.name.replace(/[^\w -]/g, '')} questions.csv"`).type('text/csv')
    .send(toCsv([['QuestionID', 'Topic', 'Question', 'GuidedAnswer', 'Points'], ...rows.map((q) => [q.qcode, q.topic, q.question, q.guided_answer, Number(q.points)])]));
});

// ───────── Rubrics ─────────

// All the rubrics of a course in one spreadsheet, one row per key point, to edit in Excel and upload again.
// Conclusion, Alternatives (separated by " | ") and Notes are on the first row of each question.
const RUBRIC_COLS = ['QuestionID', 'Topic', 'Question', 'GuidedAnswer', 'Part', 'KeyPoint', 'Weight', 'Conclusion', 'Alternatives', 'Notes', 'Status'];
const statusLabel = (q) => (q.rubric_status === 'approved' ? (q.rubric_verified ? 'Verified' : 'Approved') : q.rubric_status === 'draft' ? 'Check rubric' : 'No rubric');

// GET: every question of the course. POST { ids }: only those questions (the list on the bank page after its filters).
async function rubricsCsv(req, res) {
  const c = await getCourse(req.params.id);
  const ids = req.method === 'POST' && Array.isArray(req.body && req.body.ids) ? req.body.ids.filter(isUuid).slice(0, 5000) : null;
  const qs = ids ? await db.many('SELECT * FROM questions WHERE course_id = $1 AND NOT archived AND id = ANY($2::uuid[]) ORDER BY qcode', [c.id, ids])
    : await db.many('SELECT * FROM questions WHERE course_id = $1 AND NOT archived ORDER BY qcode', [c.id]);
  const rows = [RUBRIC_COLS];
  for (const q of qs) {
    const r = q.rubric || { key_points: [] };
    const kps = r.key_points && r.key_points.length ? r.key_points : [{ part: '', point: '', weight: '' }];
    kps.forEach((k, i) => rows.push([q.qcode, i ? '' : q.topic, i ? '' : q.question, i ? '' : q.guided_answer, k.part ? grading.PART_NAMES[k.part] : '', k.point, k.weight,
      i ? '' : r.conclusion || '', i ? '' : (r.alternatives || []).join(' | '), i ? '' : r.notes || '', i ? '' : statusLabel(q)]));
  }
  res.set('Content-Disposition', `attachment; filename="${c.name.replace(/[^\w -]/g, '')} rubrics.csv"`).type('text/csv').send(toCsv(rows));
}
router.get('/courses/:id/rubrics.csv', rubricsCsv);
router.post('/courses/:id/rubrics.csv', express.json({ limit: '1mb' }), rubricsCsv);

/** Reads a rubrics CSV into one entry per question: { qcode, rows, rubric | problems }. */
function readRubricCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw fail(400, 'EMPTY', 'The file has no rubrics (the first row must be the column names).');
  const head = rows[0].map((h) => String(h).toLowerCase().replace(/[^a-z]/g, ''));
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const ci = { qcode: col('questionid', 'id', 'code', 'qid'), part: col('part', 'alac'), point: col('keypoint', 'point', 'keypoints'), weight: col('weight', 'weights'),
    conclusion: col('conclusion'), alts: col('alternatives', 'alternative', 'acceptedalternatives'), notes: col('notes', 'note') };
  if (ci.qcode < 0 || ci.point < 0) throw fail(400, 'COLUMNS', 'This is not a rubrics file: it needs the columns QuestionID and KeyPoint. Use "Download rubrics" to get one.');
  const items = [];
  let cur = null;
  rows.slice(1).forEach((r, i) => {
    const cell = (k) => (ci[k] >= 0 ? String(r[ci[k]] === undefined ? '' : r[ci[k]]).trim() : '');
    if (!r.some((x) => String(x).trim())) return;
    const qcode = cell('qcode');
    if (qcode && (!cur || cur.qcode !== qcode)) {
      if (items.some((x) => x.qcode === qcode)) { cur = items.find((x) => x.qcode === qcode); cur.problems.push('its rows are not together in the file'); }
      else { cur = { qcode, firstRow: i + 2, points: [], conclusion: '', alts: '', notes: '', problems: [] }; items.push(cur); }
    }
    if (!cur) return; // rows before the first question ID
    ['conclusion', 'alts', 'notes'].forEach((k) => { if (!cur[k] && cell(k)) cur[k] = cell(k); });
    const point = cell('point');
    if (!point) return;
    const partText = cell('part').toLowerCase();
    const part = /^ans/.test(partText) ? 'answer' : /basis|legal|law|rule/.test(partText) ? 'basis' : /appl/.test(partText) ? 'application' : /concl/.test(partText) ? 'conclusion' : null;
    if (!part) cur.problems.push(`row ${i + 2}: Part must be Answer, Legal basis, Application or Conclusion`);
    const w = cell('weight');
    if (w === '' || !(Number(w) >= 0) || Number(w) > 100) cur.problems.push(`row ${i + 2}: Weight must be a number from 0 to 100`);
    cur.points.push({ part: part || 'basis', point, weight: Number(w) || 0 });
  });
  for (const it of items) {
    if (!it.points.length) { it.empty = true; continue; }
    if (it.points.length > 15) it.problems.push('at most 15 key points');
    if (!it.problems.length) {
      it.rubric = grading.normalizeRubric({ key_points: it.points, conclusion: it.conclusion, notes: it.notes, alternatives: it.alts.split('|').map((x) => x.trim()).filter(Boolean) });
      it.total = it.rubric.key_points.reduce((a, k) => a + k.weight, 0);
    }
  }
  return items;
}

const sameRubric = (a, b) => {
  if (!a || !b) return false;
  try { return JSON.stringify(grading.normalizeRubric(a)) === JSON.stringify(grading.normalizeRubric(b)); } catch (e) { return false; }
};

// Preview (save false) or save the uploaded rubrics. Only changed rubrics are saved; approve = used in quizzes right away
// ("Approved", to verify later), otherwise they wait as "Check rubric".
router.post('/courses/:id/rubrics/import', express.json({ limit: '10mb' }), async (req, res) => {
  const c = await getCourse(req.params.id);
  const items = readRubricCsv(req.body && req.body.csv);
  const qs = new Map((await db.many('SELECT id, qcode, question, rubric, rubric_status, archived FROM questions WHERE course_id = $1', [c.id])).map((q) => [q.qcode, q]));
  for (const it of items) {
    const q = qs.get(it.qcode);
    if (!q) it.problems.push('no question with this ID in ' + c.name);
    else if (q.archived) it.problems.push('this question is archived');
    it.question = q ? q.question : '';
    it.state = it.problems.length ? 'problem' : it.empty ? 'empty' : sameRubric(q.rubric, it.rubric) ? 'same' : q.rubric ? 'changed' : 'new';
  }
  const toSave = items.filter((i) => i.state === 'changed' || i.state === 'new');
  const preview = items.map((i) => ({ qcode: i.qcode, row: i.firstRow, question: i.question, points: i.rubric ? i.rubric.key_points.length : i.points.length, total: i.total, state: i.state, problems: i.problems }));
  if (!bool(req.body.save, false)) return res.json({ ok: true, preview, changes: toSave.length });
  const approve = bool(req.body.approve, true);
  for (const it of toSave) {
    await db.query(`UPDATE questions SET rubric = $3, rubric_status = $4, rubric_verified = false, rubric_model = 'Uploaded rubric', updated_at = now()
      WHERE course_id = $1 AND qcode = $2`, [c.id, it.qcode, JSON.stringify(it.rubric), approve ? 'approved' : 'draft']);
  }
  res.json({ ok: true, saved: toSave.length, same: items.filter((i) => i.state === 'same').length, problems: items.filter((i) => i.state === 'problem').length });
});

router.post('/questions/:id/rubric/generate', async (req, res) => {
  const q = await getQuestion(req.params.id);
  try {
    const r = await grading.makeRubric(q);
    const model = r.provider === 'mock' ? 'test' : ai.PROVIDERS[r.provider].label + ' (' + r.model + ')';
    await db.query(`UPDATE questions SET rubric = $2, rubric_status = 'draft', rubric_verified = false, rubric_model = $3, updated_at = now() WHERE id = $1`, [q.id, JSON.stringify(r.rubric), model]);
    res.json({ ok: true, rubric: r.rubric, model });
  } catch (e) {
    if (e.restingUntil) { // every AI service is at its limit for now: the page waits and tries again
      const waitSeconds = Math.max(5, Math.ceil((new Date(e.restingUntil) - Date.now()) / 1000));
      throw fail(503, 'AI_RESTING', 'All the AI services are at their limit for now.', { waitSeconds });
    }
    throw fail(502, 'AI', 'The AI could not make a rubric: ' + e.message);
  }
});

router.post('/questions/:id/rubric', async (req, res) => {
  const q = await getQuestion(req.params.id);
  let rubric;
  try { rubric = grading.normalizeRubric(req.body && req.body.rubric); } catch (e) { throw fail(400, 'RUBRIC', e.message); }
  const status = bool(req.body.approve, false) ? 'approved' : 'draft';
  const verified = status === 'approved' && bool(req.body.verified, false);
  await db.query('UPDATE questions SET rubric = $2, rubric_status = $3, rubric_verified = $4, updated_at = now() WHERE id = $1', [q.id, JSON.stringify(rubric), status, verified]);
  res.json({ ok: true, rubric, status, verified });
});

// Approve every rubric still waiting in a course at once. They are used in quizzes right away but stay "not verified"
// until the quiz master opens each one and ticks "verified".
router.post('/courses/:id/rubrics/approve-all', async (req, res) => {
  const c = await getCourse(req.params.id);
  const rows = await db.many(`UPDATE questions SET rubric_status = 'approved', rubric_verified = false, updated_at = now()
    WHERE course_id = $1 AND NOT archived AND rubric_status = 'draft' AND rubric IS NOT NULL RETURNING id`, [c.id]);
  res.json({ ok: true, approved: rows.length });
});

// Try the rubric on a sample answer (nothing is saved)
router.post('/questions/:id/test-grade', async (req, res) => {
  const q = await getQuestion(req.params.id);
  const rubric = req.body && req.body.rubric ? req.body.rubric : q.rubric;
  if (!rubric) throw fail(400, 'NO_RUBRIC', 'Make the rubric first.');
  try {
    const r = await grading.gradeAnswer(q, rubric, str(req.body.answer, 20000), Number(q.points));
    res.json({ ok: true, pointsEarned: r.pointsEarned, pointsMax: Number(q.points), grading: r.grading, gradedBy: r.gradedBy, needsReview: r.needsReview });
  } catch (e) {
    throw fail(502, 'AI', 'The AI could not grade it: ' + e.message);
  }
});

// ───────── Quizzes ─────────

router.get('/quizzes', async (req, res) => {
  const rows = await db.many(`SELECT q.*, c.name AS course_name,
      (SELECT count(*)::int FROM attempts a WHERE a.quiz_id = q.id) AS attempts,
      (SELECT count(*)::int FROM attempts a WHERE a.quiz_id = q.id AND a.status = 'IN_PROGRESS') AS in_progress,
      (SELECT round(avg(a.score_pct), 1) FROM attempts a WHERE a.quiz_id = q.id AND a.status = 'SUBMITTED' AND a.pending = 0) AS average
    FROM quizzes q JOIN courses c ON c.id = q.course_id ORDER BY q.archived, c.name, q.created_at DESC`);
  const out = [];
  for (const q of rows) {
    const pool = await quizCore.pool(q);
    out.push({ ...quizCore.publicQuiz(q), attempts: q.attempts, inProgress: q.in_progress, average: q.average === null ? null : Number(q.average),
      poolSize: pool.length, perStudent: quizCore.plannedCount(q, pool) });
  }
  res.json({ ok: true, quizzes: out });
});

router.post('/quizzes', async (req, res) => {
  const b = req.body || {};
  const v = quizCore.cleanQuiz(b);
  if (!v.title) throw fail(400, 'TITLE', 'Give the quiz a title.');
  if (v.opens_at && v.closes_at && v.closes_at <= v.opens_at) throw fail(400, 'WINDOW', 'The closing time must be after the opening time.');
  const cols = Object.keys(v);
  const vals = cols.map((k) => (k === 'topics' || k === 'topic_counts' ? JSON.stringify(v[k]) : v[k]));
  if (b.id) {
    await getQuiz(b.id);
    await db.query(`UPDATE quizzes SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [b.id, ...vals]);
    return res.json({ ok: true, id: b.id });
  }
  await getCourse(b.courseId);
  const row = await db.one(`INSERT INTO quizzes (course_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((k, i) => '$' + (i + 2)).join(', ')}) RETURNING id`, [b.courseId, ...vals]);
  res.json({ ok: true, id: row.id });
});

router.post('/quizzes/:id/flags', async (req, res) => {
  const q = await getQuiz(req.params.id);
  const b = req.body || {};
  if (b.published !== undefined) await db.query('UPDATE quizzes SET published = $2 WHERE id = $1', [q.id, bool(b.published, false)]);
  if (b.archived !== undefined) await db.query('UPDATE quizzes SET archived = $2 WHERE id = $1', [q.id, bool(b.archived, false)]);
  if (b.released !== undefined) await db.query('UPDATE quizzes SET released = $2 WHERE id = $1', [q.id, bool(b.released, false)]);
  res.json({ ok: true });
});

router.post('/quizzes/:id/delete', async (req, res) => {
  const q = await getQuiz(req.params.id);
  const n = (await db.one('SELECT count(*)::int AS n FROM attempts WHERE quiz_id = $1', [q.id])).n;
  if (n) throw fail(400, 'HAS_ATTEMPTS', 'Students have taken this quiz. Archive it instead, so their results are kept.');
  await db.query('DELETE FROM quizzes WHERE id = $1', [q.id]);
  res.json({ ok: true });
});

// ───────── Results ─────────

/** Minutes the student still had when the quiz ended (null = no time limit). */
const minutesLeftAtEnd = (a) => (a.deadline ? Math.max(0, Math.ceil((new Date(a.deadline) - new Date(a.submitted_at || Date.now())) / 60000)) : null);

const attemptRow = (a) => ({
  minutesLeft: a.status === 'VOIDED' ? minutesLeftAtEnd(a) : null,
  id: a.id, userId: a.user_id, name: a.name, email: a.email, studentNo: a.student_no, status: a.status, startedAt: a.started_at,
  submittedAt: a.submitted_at, endReason: a.end_reason, focusWarnings: a.focus_warnings, leftCount: a.left_count,
  scorePct: a.score_pct === null ? null : Number(a.score_pct), pointsEarned: a.points_earned === null ? null : Number(a.points_earned),
  pointsTotal: a.points_total === null ? null : Number(a.points_total), pending: a.pending, review: a.review || 0, failed: a.failed || 0,
  quizId: a.quiz_id, quizTitle: a.quiz_title, courseName: a.course_name,
});

// All quizzes at once (Results -> "All quizzes"): newest first, with the quiz and course of each try
const ALL_LIMIT = 3000;
router.get('/results/attempts', async (req, res) => {
  const rows = await db.many(`SELECT a.*, u.name, u.email, u.student_no, q.title AS quiz_title, c.name AS course_name,
      (SELECT count(*)::int FROM answers an WHERE an.attempt_id = a.id AND (an.needs_review OR an.flagged) AND NOT an.review_done AND an.grade_status = 'done') AS review,
      (SELECT count(*)::int FROM answers an WHERE an.attempt_id = a.id AND an.grade_status = 'failed') AS failed
    FROM attempts a JOIN users u ON u.id = a.user_id JOIN quizzes q ON q.id = a.quiz_id JOIN courses c ON c.id = q.course_id
    ORDER BY a.started_at DESC LIMIT ${ALL_LIMIT}`);
  res.json({ ok: true, attempts: rows.map(attemptRow), limited: rows.length === ALL_LIMIT });
});

router.get('/results.csv', async (req, res) => {
  const rows = await db.many(`SELECT a.*, u.name, u.email, u.student_no, q.title AS quiz_title, c.name AS course_name
    FROM attempts a JOIN users u ON u.id = a.user_id JOIN quizzes q ON q.id = a.quiz_id JOIN courses c ON c.id = q.course_id ORDER BY a.started_at DESC`);
  res.set('Content-Disposition', 'attachment; filename="All results.csv"').type('text/csv').send(toCsv([
    ['Course', 'Quiz', 'Name', 'Email', 'Student no.', 'Status', 'Started', 'Handed in', 'Points', 'Out of', 'Score %', 'Still grading', 'Warnings', 'Left the page', 'Note'],
    ...rows.map((a) => [a.course_name, a.quiz_title, a.name, a.email, a.student_no || '', a.status, a.started_at, a.submitted_at || '', a.points_earned === null ? '' : Number(a.points_earned),
      a.points_total === null ? '' : Number(a.points_total), a.score_pct === null ? '' : Number(a.score_pct), a.pending, a.focus_warnings, a.left_count, a.end_reason || '']),
  ]));
});

router.get('/quizzes/:id/attempts', async (req, res) => {
  const q = await getQuiz(req.params.id);
  const rows = await db.many(`SELECT a.*, u.name, u.email, u.student_no,
      (SELECT count(*)::int FROM answers an WHERE an.attempt_id = a.id AND (an.needs_review OR an.flagged) AND NOT an.review_done AND an.grade_status = 'done') AS review,
      (SELECT count(*)::int FROM answers an WHERE an.attempt_id = a.id AND an.grade_status = 'failed') AS failed
    FROM attempts a JOIN users u ON u.id = a.user_id WHERE a.quiz_id = $1 ORDER BY u.name, a.started_at`, [q.id]);
  res.json({ ok: true, quiz: quizCore.publicQuiz(q), attempts: rows.map(attemptRow) });
});

router.get('/quizzes/:id/results.csv', async (req, res) => {
  const q = await getQuiz(req.params.id);
  const rows = await db.many(`SELECT a.*, u.name, u.email, u.student_no FROM attempts a JOIN users u ON u.id = a.user_id WHERE a.quiz_id = $1 ORDER BY u.name, a.started_at`, [q.id]);
  res.set('Content-Disposition', `attachment; filename="${q.title.replace(/[^\w -]/g, '')} results.csv"`).type('text/csv').send(toCsv([
    ['Name', 'Email', 'Student no.', 'Status', 'Started', 'Handed in', 'Points', 'Out of', 'Score %', 'Still grading', 'Warnings', 'Left the page', 'Note'],
    ...rows.map((a) => [a.name, a.email, a.student_no || '', a.status, a.started_at, a.submitted_at || '', a.points_earned === null ? '' : Number(a.points_earned),
      a.points_total === null ? '' : Number(a.points_total), a.score_pct === null ? '' : Number(a.score_pct), a.pending, a.focus_warnings, a.left_count, a.end_reason || '']),
  ]));
});

router.get('/attempts/:id/events', async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Not found.');
  const rows = await db.many('SELECT event, detail, at FROM events WHERE attempt_id = $1 ORDER BY at', [req.params.id]);
  res.json({ ok: true, events: rows });
});

router.post('/attempts/:id/delete', async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Not found.');
  await db.tx(async (t) => {
    const a = (await t.query('DELETE FROM attempts WHERE id = $1 RETURNING user_id, paid_with, credits_used', [req.params.id])).rows[0];
    if (a) await credits.refund(t, a);
  });
  res.json({ ok: true });
});

/**
 * Lets a student continue a voided quiz: the same questions and saved answers, warnings back to 0, no new credit.
 * Time: the minutes they had left when it was voided (at least 5), or `minutes` when the quiz master gives a number.
 * Returns false when it can't be reopened (not voided, or the student already started another try of this quiz).
 */
async function reopenAttempt(a, minutes, by) {
  if (a.status !== 'VOIDED') return false;
  if (await db.one(`SELECT 1 FROM attempts WHERE quiz_id = $1 AND user_id = $2 AND status = 'IN_PROGRESS'`, [a.quiz_id, a.user_id])) return false;
  const left = minutesLeftAtEnd(a);
  const give = left === null ? null : (minutes > 0 ? minutes : Math.max(5, left));
  const deadline = give === null ? null : new Date(Date.now() + give * 60000);
  const r = await db.one(`UPDATE attempts SET status = 'IN_PROGRESS', submitted_at = NULL, end_reason = NULL, focus_warnings = 0, last_seen = now(), deadline = $2
    WHERE id = $1 AND status = 'VOIDED' RETURNING id`, [a.id, deadline]);
  if (!r) return false;
  await db.query('INSERT INTO events (attempt_id, event, detail) VALUES ($1, $2, $3)',
    [a.id, 'REOPENED', `Allowed to continue by ${by}; warnings reset to 0${give === null ? '' : '; ' + give + ' min to finish'}`]);
  await worker.recalcAttempt(a.id);
  return true;
}

router.post('/attempts/:id/reopen', async (req, res) => {
  const a = await need('SELECT * FROM attempts WHERE id = $1', req.params.id, 'Attempt');
  if (a.status !== 'VOIDED') throw fail(400, 'NOT_VOIDED', 'Only a voided quiz can be continued.');
  const minutes = int(req.body && req.body.minutes, 0, 0, 600);
  if (!(await reopenAttempt(a, minutes, req.user.name))) throw fail(409, 'OTHER_OPEN', 'This student is taking another try of this quiz right now. Hand that one in or delete it first.');
  res.json({ ok: true });
});

// Every voided try of a quiz, each with the time it had left
router.post('/quizzes/:id/reopen-voided', async (req, res) => {
  const q = await getQuiz(req.params.id);
  const rows = await db.many(`SELECT * FROM attempts WHERE quiz_id = $1 AND status = 'VOIDED' ORDER BY started_at`, [q.id]);
  let done = 0;
  for (const a of rows) if (await reopenAttempt(a, 0, req.user.name)) done++;
  res.json({ ok: true, reopened: done, skipped: rows.length - done });
});

// Sets the warnings of a quiz being taken back to 0 (e.g. the student's internet dropped)
router.post('/attempts/:id/reset-warnings', async (req, res) => {
  const a = await need('SELECT * FROM attempts WHERE id = $1', req.params.id, 'Attempt');
  if (a.status !== 'IN_PROGRESS') throw fail(400, 'NOT_OPEN', 'This quiz is not being taken right now.');
  await db.query('UPDATE attempts SET focus_warnings = 0 WHERE id = $1', [a.id]);
  await db.query('INSERT INTO events (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'WARNINGS_RESET', 'Warnings reset to 0 by ' + req.user.name]);
  res.json({ ok: true });
});

// Hands in a quiz a student left open (it is graded as it is)
router.post('/attempts/:id/hand-in', async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Not found.');
  await worker.finishAttempt(req.params.id, 'SUBMITTED', 'Handed in by the quiz master');
  worker.tick();
  res.json({ ok: true });
});

const getAnswer = (id) => need('SELECT * FROM answers WHERE id = $1', id, 'Answer');

router.post('/answers/:id/override', async (req, res) => {
  const a = await getAnswer(req.params.id);
  const b = req.body || {};
  const pts = Number(b.points);
  if (!Number.isFinite(pts) || pts < 0 || pts > Number(a.points_max)) throw fail(400, 'POINTS', 'Points must be from 0 to ' + Number(a.points_max) + '.');
  await db.query(`UPDATE answers SET points_earned = $2, master_comment = $3, overridden = true, grade_status = 'done', review_done = true,
      graded_at = coalesce(graded_at, now()), graded_by = coalesce(graded_by, 'quiz master') WHERE id = $1`, [a.id, Math.round(pts * 100) / 100, str(b.comment, 3000) || null]);
  await worker.recalcAttempt(a.attempt_id);
  res.json({ ok: true });
});

router.post('/answers/:id/accept', async (req, res) => {
  const a = await getAnswer(req.params.id);
  await db.query('UPDATE answers SET review_done = true, master_comment = coalesce($2, master_comment) WHERE id = $1', [a.id, str(req.body && req.body.comment, 3000) || null]);
  res.json({ ok: true });
});

router.post('/answers/:id/regrade', async (req, res) => {
  const a = await getAnswer(req.params.id);
  const at = await db.one('SELECT status FROM attempts WHERE id = $1', [a.attempt_id]);
  if (at.status !== 'SUBMITTED') throw fail(400, 'NOT_SUBMITTED', 'Only handed-in answers are graded.');
  await db.query(`UPDATE answers SET grade_status = 'pending', next_try_at = now(), tries = 0, overridden = false, review_done = false, last_error = NULL WHERE id = $1`, [a.id]);
  await worker.recalcAttempt(a.attempt_id);
  worker.tick();
  res.json({ ok: true });
});

router.get('/review', async (req, res) => {
  const rows = await db.many(`SELECT an.id, an.position, an.points_earned, an.points_max, an.needs_review, an.flagged, an.flag_note, an.grading, an.grade_status, an.last_error,
      a.id AS attempt_id, u.name, q.title, c.name AS course_name, qu.qcode
    FROM answers an JOIN attempts a ON a.id = an.attempt_id JOIN users u ON u.id = a.user_id JOIN quizzes q ON q.id = a.quiz_id
    JOIN courses c ON c.id = q.course_id JOIN questions qu ON qu.id = an.question_id
    WHERE ((an.needs_review OR an.flagged) AND NOT an.review_done AND an.grade_status = 'done') OR an.grade_status = 'failed'
    ORDER BY an.flagged DESC, a.submitted_at LIMIT 300`);
  res.json({ ok: true, items: rows.map((r) => ({
    id: r.id, attemptId: r.attempt_id, position: r.position, name: r.name, quiz: r.title, course: r.course_name, qcode: r.qcode,
    pointsEarned: r.points_earned === null ? null : Number(r.points_earned), pointsMax: Number(r.points_max), status: r.grade_status,
    why: r.grade_status === 'failed' ? 'The AI could not grade it: ' + (r.last_error || '') : r.flagged ? 'Student asked: ' + (r.flag_note || '')
      : r.grading && r.grading.alternativeAnswer ? 'Possible alternative answer' : 'The AI was not sure',
  })) });
});

// ───────── AI ─────────

router.get('/ai', async (req, res) => {
  const list = await ai.providerList();
  const st = new Map(ai.status().map((s) => [s.id, s]));
  const q = await db.one(`SELECT count(*) FILTER (WHERE grade_status = 'pending')::int AS waiting, count(*) FILTER (WHERE grade_status = 'grading')::int AS grading,
      count(*) FILTER (WHERE grade_status = 'failed')::int AS failed,
      count(*) FILTER (WHERE grade_status = 'done' AND graded_at > now() - interval '1 day')::int AS today FROM answers`);
  const s = await getSettings();
  res.json({ ok: true, queue: q, concurrency: s.aiConcurrency, providers: list.map((p) => ({ id: p.id, label: p.label, model: p.model, defaultModel: p.defaultModel,
    configured: p.configured, keyEnv: p.keyEnv, getKey: p.getKey, coolingUntil: st.get(p.id).coolingUntil, lastError: st.get(p.id).lastError, switched: st.get(p.id).switched })) });
});

router.post('/ai/settings', adminOnly, async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (Array.isArray(b.order)) patch.aiOrder = b.order.filter((p) => ai.PROVIDERS[p]);
  if (b.models && typeof b.models === 'object') {
    patch.aiModels = {};
    // an empty box or the built-in default saves nothing, so the default (and automatic switching) applies
    for (const p of Object.keys(ai.PROVIDERS)) {
      const m = str(b.models[p], 120);
      if (m && m !== ai.PROVIDERS[p].defaultModel) patch.aiModels[p] = m;
    }
  }
  if (b.concurrency !== undefined) patch.aiConcurrency = int(b.concurrency, 2, 1, 5);
  await saveSettings(patch);
  res.json({ ok: true });
});

router.post('/ai/test', async (req, res) => {
  const p = String(req.body && req.body.provider);
  if (!ai.PROVIDERS[p]) throw fail(400, 'PROVIDER', 'Unknown provider.');
  const t = Date.now();
  try {
    const r = await ai.chatJson([{ role: 'system', content: 'Reply with JSON only.' }, { role: 'user', content: 'Reply with {"ok": true, "answer": "the capital of the Philippines"}' }],
      { only: p, maxTokens: 100 });
    res.json({ ok: true, works: true, seconds: Math.round((Date.now() - t) / 100) / 10, reply: r.data });
  } catch (e) {
    res.json({ ok: true, works: false, error: e.message });
  }
});

router.post('/ai/retry-failed', async (req, res) => {
  const r = await db.query(`UPDATE answers SET grade_status = 'pending', next_try_at = now(), tries = 0 WHERE grade_status = 'failed' RETURNING attempt_id`);
  for (const id of new Set(r.rows.map((x) => x.attempt_id))) await worker.recalcAttempt(id);
  worker.tick();
  res.json({ ok: true, count: r.rows.length });
});

// ───────── Users (admin) ─────────

router.get('/users', adminOnly, async (req, res) => {
  const rows = await db.many(`SELECT u.id, u.name, u.nickname, u.avatar_at, u.email, u.role, u.student_no, u.school, u.disabled, u.created_at, u.email_verified AS "emailVerified",
      u.credits, u.day_passes AS "dayPasses", u.long_passes AS "longPasses", CASE WHEN u.pass_until > now() THEN u.pass_until END AS "passUntil",
      (SELECT count(*)::int FROM attempts a WHERE a.user_id = u.id) AS attempts FROM users u ORDER BY u.role, u.name`);
  const s = await getSettings();
  res.json({ ok: true, users: rows.map(({ avatar_at, ...u }) => ({ ...u, avatarUrl: auth.avatarUrl({ id: u.id, avatar_at }), owner: u.email === mainAdminEmail() })),
    me: req.user.id, requireCredits: s.requireCredits });
});

router.post('/users', adminOnly, async (req, res) => {
  const b = req.body || {};
  const email = str(b.email, 200).toLowerCase();
  if (!emailOk(email)) throw fail(400, 'EMAIL', 'Enter a valid email address.');
  if (await db.one('SELECT 1 FROM users WHERE email = $1', [email])) throw fail(409, 'EXISTS', 'That email already has an account.');
  const role = ROLES.includes(b.role) ? b.role : 'student';
  const temp = randomCode(8);
  await db.query(`INSERT INTO users (email, password_hash, name, role, must_change_password) VALUES ($1, $2, $3, $4, true)`,
    [email, await auth.hashPassword(temp), str(b.name, 120) || email, role]);
  res.json({ ok: true, tempPassword: temp });
});

router.post('/users/:id', adminOnly, async (req, res) => {
  const u = await need('SELECT * FROM users WHERE id = $1', req.params.id, 'Account');
  const b = req.body || {};
  if (u.id === req.user.id) throw fail(400, 'SELF', 'You cannot change your own account here.');
  if (u.email === mainAdminEmail()) throw fail(400, 'OWNER', 'The main admin account (the one from the server set-up) cannot be changed here.');
  if (b.action === 'removePhoto') { // e.g. an unsuitable photo
    await db.query('DELETE FROM avatars WHERE user_id = $1', [u.id]);
    await db.query('UPDATE users SET avatar_at = NULL WHERE id = $1', [u.id]);
    return res.json({ ok: true });
  }
  if (b.action === 'reset') {
    const temp = randomCode(8);
    await db.query('UPDATE users SET password_hash = $2, must_change_password = true WHERE id = $1', [u.id, await auth.hashPassword(temp)]);
    await db.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    return res.json({ ok: true, tempPassword: temp });
  }
  if (b.action === 'disable' || b.action === 'enable') {
    await db.query('UPDATE users SET disabled = $2 WHERE id = $1', [u.id, b.action === 'disable']);
    if (b.action === 'disable') await db.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    return res.json({ ok: true });
  }
  if (b.action === 'verify') { // the email never arrived: the admin vouches for it
    await db.query('UPDATE users SET email_verified = true WHERE id = $1', [u.id]);
    await db.query('DELETE FROM email_tokens WHERE user_id = $1', [u.id]);
    return res.json({ ok: true });
  }
  if (b.action === 'role' && ROLES.includes(b.role)) {
    await db.query('UPDATE users SET role = $2 WHERE id = $1', [u.id, b.role]);
    return res.json({ ok: true });
  }
  throw fail(400, 'ACTION', 'Unknown action.');
});

// Credits and day passes of one account: what they have, and the history
router.get('/users/:id/credits', adminOnly, async (req, res) => {
  const u = await need('SELECT id, name, credits, day_passes, long_passes, pass_until FROM users WHERE id = $1', req.params.id, 'Account');
  const log = await db.many(`SELECT l.credits, l.day_passes AS "dayPasses", l.pass_days AS "passDays", l.note, l.at, b.name AS "byName"
    FROM credit_log l LEFT JOIN users b ON b.id = l.by_user WHERE l.user_id = $1 ORDER BY l.at DESC LIMIT 100`, [u.id]);
  res.json({ ok: true, name: u.name, credits: u.credits, dayPasses: u.day_passes, longPasses: (u.long_passes || []).map(Number).sort((a, b) => a - b),
    passUntil: u.pass_until && new Date(u.pass_until) > new Date() ? u.pass_until : null, log });
});

router.post('/users/:id/credits', adminOnly, async (req, res) => {
  const u = await need('SELECT id FROM users WHERE id = $1', req.params.id, 'Account');
  const b = req.body || {};
  const c = int(b.credits, 0, -1000, 1000), d = int(b.dayPasses, 0, -1000, 1000), days = int(b.passDays, 1, 1, credits.MAX_PASS_DAYS);
  if (!c && !d) throw fail(400, 'NOTHING', 'Enter how many credits or passes to add.');
  await credits.adjust(u.id, req.user.id, c, d, str(b.note, 200), days);
  res.json({ ok: true });
});

// Batch: the same credits and passes for many students at once (ticked in Accounts). Only adding.
router.post('/credits/batch', adminOnly, async (req, res) => {
  const b = req.body || {};
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String).filter(isUuid))].slice(0, 1000);
  const c = int(b.credits, 0, 0, 1000), d = int(b.dayPasses, 0, 0, 1000), days = int(b.passDays, 1, 1, credits.MAX_PASS_DAYS);
  if (!ids.length) throw fail(400, 'NONE', 'Tick at least one student first.');
  if (!c && !d) throw fail(400, 'NOTHING', 'Enter how many credits or passes to add.');
  const found = await db.many(`SELECT id FROM users WHERE id = ANY($1::uuid[]) AND role = 'student'`, [ids]);
  if (found.length !== ids.length) throw fail(400, 'NOT_STUDENT', 'Some of the ticked accounts are not students (or no longer exist). Reload the page and try again.');
  await credits.adjustMany(ids, req.user.id, c, d, str(b.note, 200), days);
  res.json({ ok: true, count: ids.length });
});

// Storage: database size (and its biggest parts), server disk, growth
// ───────── Messages from the Contact us page (admins) ─────────

router.get('/messages', adminOnly, async (req, res) => {
  const rows = await db.many(`SELECT m.*, u.role AS user_role FROM contact_messages m LEFT JOIN users u ON u.id = m.user_id
    ORDER BY m.done, m.created_at DESC LIMIT 500`);
  res.json({ ok: true, messages: rows.map((m) => ({ id: m.id, name: m.name, email: m.email, subject: m.subject, message: m.message, done: m.done,
    createdAt: m.created_at, hasAccount: !!m.user_id, role: m.user_role || null })) });
});

router.post('/messages/:id', adminOnly, async (req, res) => {
  await need('SELECT id FROM contact_messages WHERE id = $1', req.params.id, 'Message');
  await db.query('UPDATE contact_messages SET done = $2 WHERE id = $1', [req.params.id, bool((req.body || {}).done, true)]);
  res.json({ ok: true });
});

router.post('/messages/:id/delete', adminOnly, async (req, res) => {
  await need('SELECT id FROM contact_messages WHERE id = $1', req.params.id, 'Message');
  await db.query('DELETE FROM contact_messages WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

router.get('/storage', adminOnly, async (req, res) => {
  res.json({ ok: true, ...(await storage.usage()) });
});

router.get('/settings', adminOnly, async (req, res) => {
  const s = await getSettings();
  res.json({ ok: true, settings: { siteName: s.siteName, studentSignup: s.studentSignup, requireCredits: s.requireCredits, buyInfo: s.buyInfo, sebStrict: s.sebStrict,
    creditQuestions: s.creditQuestions, creditMinutes: s.creditMinutes, storageLimitMb: s.storageLimitMb, bizName: s.bizName, bizPhone: s.bizPhone, bizAddress: s.bizAddress, payOnline: !!s.payOnline, packages: payments.cleanPackages(s.packages), payMethods: s.payMethods, verifyEmail: !!s.verifyEmail },
    mail: { configured: mailer.configured(), from: mailer.fromAddress() } });
});

router.post('/settings', adminOnly, async (req, res) => {
  const b = req.body || {};
  const patch = { siteName: str(b.siteName, 80) || 'Law Reviewer', studentSignup: bool(b.studentSignup, true),
    requireCredits: bool(b.requireCredits, true), buyInfo: str(b.buyInfo, 600), sebStrict: bool(b.sebStrict, false) };
  if (b.creditQuestions !== undefined) patch.creditQuestions = int(b.creditQuestions, 5, 0, 500);
  if (b.creditMinutes !== undefined) patch.creditMinutes = int(b.creditMinutes, 60, 0, 1440);
  if (b.storageLimitMb !== undefined) patch.storageLimitMb = int(b.storageLimitMb, 512, 0, 1048576);
  if (b.bizName !== undefined) patch.bizName = str(b.bizName, 120);
  if (b.bizPhone !== undefined) patch.bizPhone = str(b.bizPhone, 60);
  if (b.bizAddress !== undefined) patch.bizAddress = str(b.bizAddress, 400);
  // online payment: only changed when the page sends it
  if (b.payOnline !== undefined) patch.payOnline = bool(b.payOnline, false);
  if (b.verifyEmail !== undefined) {
    patch.verifyEmail = bool(b.verifyEmail, false);
    if (patch.verifyEmail && !mailer.configured()) throw fail(400, 'NO_MAIL', 'Set up the Gmail account on the server first (see "How to set up emails"), then send yourself a test email.');
  }
  if (b.packages !== undefined) patch.packages = payments.cleanPackages(b.packages);
  if (b.payMethods !== undefined) patch.payMethods = (Array.isArray(b.payMethods) ? b.payMethods : []).filter((x) => payments.METHODS[x]);
  if (patch.payMethods && !patch.payMethods.length) throw fail(400, 'METHODS', 'Choose at least one way to pay.');
  await saveSettings(patch);
  res.json({ ok: true });
});

// Emails: send a test email to the admin, to check the Gmail settings on the server
router.post('/mail-test', adminOnly, async (req, res) => {
  if (!mailer.configured()) throw fail(400, 'NO_MAIL', 'Emails are not set up on the server yet.');
  const to = str((req.body || {}).to, 200).toLowerCase() || req.user.email;
  if (!emailOk(to)) throw fail(400, 'EMAIL', 'Type the email address to send the test to.');
  try {
    await mailer.send({ to, subject: 'Test email from ' + ((await getSettings()).siteName || 'Law Reviewer'),
      text: 'It works! Your site can send emails, so you can turn on email verification for new accounts.',
      html: '<p style="font-family:Helvetica,Arial,sans-serif">It works! Your site can send emails, so you can turn on <b>email verification</b> for new accounts.</p>' });
  } catch (e) { throw fail(502, e.code || 'MAIL_FAILED', e.message); }
  res.json({ ok: true, to });
});

// Online payment: the PayMongo key's mode and the latest purchases
router.get('/payments', adminOnly, async (req, res) => {
  const rows = await db.many(`SELECT p.*, u.name, u.email FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 100`);
  const total = await db.one(`SELECT coalesce(sum(amount), 0)::int AS paid, count(*)::int AS n FROM payments WHERE status = 'paid' AND live = $1`, [payments.mode() === 'live']);
  res.json({ ok: true, mode: payments.mode(), methods: payments.METHODS, totalPaid: total.paid / 100, paidCount: total.n,
    payments: rows.map((p) => ({ ...payments.publicPayment(p), name: p.name, email: p.email })) });
});

// Ask PayMongo again about a payment still waiting
router.post('/payments/:id/check', adminOnly, async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Not found.');
  const p = await payments.settle(req.params.id);
  if (!p) throw fail(404, 'NOT_FOUND', 'Not found.');
  res.json({ ok: true, payment: payments.publicPayment(p) });
});

module.exports = router;

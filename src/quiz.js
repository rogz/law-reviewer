// Quiz rules shared by the student and quiz-master routes.
const crypto = require('crypto');
const db = require('./db');
const { str, int, bool } = require('./util');

/** 'upcoming' | 'open' | 'closed' */
function windowStatus(q, now = new Date()) {
  if (q.opens_at && new Date(q.opens_at) > now) return 'upcoming';
  if (q.closes_at && new Date(q.closes_at) <= now) return 'closed';
  return 'open';
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const normTopic = (t) => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** The questions a quiz may draw from: approved rubric, not archived, in the chosen topics. */
async function pool(quiz) {
  const rows = await db.many(
    `SELECT id, topic, points FROM questions WHERE course_id = $1 AND NOT archived AND rubric_status = 'approved' ORDER BY qcode`, [quiz.course_id]);
  const topics = (quiz.topics || []).map(normTopic).filter(Boolean);
  return topics.length ? rows.filter((r) => topics.includes(normTopic(r.topic))) : rows;
}

/**
 * Draws one student's questions: per topic when topic counts are set, else draw_count from the whole pool.
 * seen (optional) = Map question id → { n: times this student already got it (any quiz of the course), last: when }.
 * Questions they never got come first, then the ones they got fewest times, then the ones they got longest ago;
 * the rest is random. So a retake gets new questions as long as the bank has them.
 */
function draw(quiz, rows, seen) {
  const s = seen || new Map();
  const freshest = (list) => shuffle(list.slice()).sort((a, b) => {
    const x = s.get(a.id) || { n: 0, last: 0 }, y = s.get(b.id) || { n: 0, last: 0 };
    return x.n - y.n || x.last - y.last;
  });
  const counts = quiz.topic_counts || {};
  const keys = Object.keys(counts).filter((k) => Number(counts[k]) > 0);
  let picked;
  if (keys.length) {
    picked = [];
    for (const k of keys) picked.push(...freshest(rows.filter((r) => normTopic(r.topic) === normTopic(k))).slice(0, Number(counts[k])));
  } else {
    const n = Number(quiz.draw_count) > 0 ? Number(quiz.draw_count) : rows.length;
    picked = freshest(rows).slice(0, n);
  }
  return shuffle(picked);
}

/** How often (and when last) a student already got each question of a course, for draw(). */
async function seenBy(userId, courseId) {
  const rows = await db.many(`SELECT an.question_id AS id, count(*)::int AS n, max(a.started_at) AS last
    FROM answers an JOIN attempts a ON a.id = an.attempt_id JOIN quizzes q ON q.id = a.quiz_id
    WHERE a.user_id = $1 AND q.course_id = $2 GROUP BY an.question_id`, [userId, courseId]);
  return new Map(rows.map((r) => [r.id, { n: r.n, last: new Date(r.last).getTime() }]));
}

/**
 * The questions of the student's last finished try of this quiz that are still in the pool, in the same order (for "Same
 * questions as my last try"). Empty when there was no earlier try or none of its questions is still available.
 */
async function lastSet(userId, quizId, rows) {
  const last = await db.one(`SELECT id FROM attempts WHERE quiz_id = $1 AND user_id = $2 AND status <> 'IN_PROGRESS'
    ORDER BY started_at DESC LIMIT 1`, [quizId, userId]);
  if (!last) return [];
  const ids = (await db.many('SELECT question_id FROM answers WHERE attempt_id = $1 ORDER BY position', [last.id])).map((r) => r.question_id);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/** Planned questions per student (for the quiz list). */
function plannedCount(quiz, poolRows) {
  const counts = quiz.topic_counts || {};
  const keys = Object.keys(counts).filter((k) => Number(counts[k]) > 0);
  if (keys.length) return keys.reduce((s, k) => s + Math.min(Number(counts[k]), poolRows.filter((r) => normTopic(r.topic) === normTopic(k)).length), 0);
  return Math.min(Number(quiz.draw_count) > 0 ? Number(quiz.draw_count) : poolRows.length, poolRows.length);
}

/**
 * Credits a try costs: 1 per `creditQuestions` questions or per `creditMinutes` minutes of time limit, whichever is more,
 * and at least 1. E.g. with 5 and 60: 5 questions / 1 hour = 1, 10 questions / 2 hours = 2, 6 questions = 2.
 */
function creditCost(quiz, count, s) {
  const perQ = Number(s.creditQuestions) || 0, perMin = Number(s.creditMinutes) || 0;
  let n = 1;
  if (perQ > 0) n = Math.max(n, Math.ceil((Number(count) || 0) / perQ));
  if (perMin > 0 && Number(quiz.time_limit_min) > 0) n = Math.max(n, Math.ceil(Number(quiz.time_limit_min) / perMin));
  return n;
}

/** Cleans quiz settings sent by the editor. */
function cleanQuiz(b) {
  const counts = {};
  if (b.topicCounts && typeof b.topicCounts === 'object') {
    for (const [k, v] of Object.entries(b.topicCounts)) { const n = int(v, 0, 0, 200); if (str(k, 120) && n > 0) counts[str(k, 120)] = n; }
  }
  const date = (v) => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; };
  return {
    title: str(b.title, 200),
    instructions: str(b.instructions, 4000),
    draw_count: int(b.drawCount, 5, 1, 200),
    topics: Array.isArray(b.topics) ? b.topics.map((t) => str(t, 120)).filter(Boolean).slice(0, 100) : [],
    topic_counts: counts,
    time_limit_min: int(b.timeLimitMin, 0, 0, 600),
    opens_at: date(b.opensAt),
    closes_at: date(b.closesAt),
    max_attempts: int(b.maxAttempts, 0, 0, 100),
    focus_warnings: int(b.focusWarnings, 2, 0, 10),
    focus_action: ['submit', 'void', 'record'].includes(b.focusAction) ? b.focusAction : 'submit',
    block_copy_paste: bool(b.blockCopyPaste, true),
    require_seb: bool(b.requireSeb, false),
    show_guided: bool(b.showGuided, true),
    release_mode: b.releaseMode === 'manual' ? 'manual' : 'immediate',
    published: bool(b.published, false),
  };
}

function publicQuiz(q) {
  return {
    id: q.id, courseId: q.course_id, courseName: q.course_name, title: q.title, instructions: q.instructions, drawCount: q.draw_count,
    topics: q.topics || [], topicCounts: q.topic_counts || {}, timeLimitMin: q.time_limit_min, opensAt: q.opens_at, closesAt: q.closes_at,
    maxAttempts: q.max_attempts, focusWarnings: q.focus_warnings, focusAction: q.focus_action, blockCopyPaste: q.block_copy_paste, requireSeb: q.require_seb,
    showGuided: q.show_guided, releaseMode: q.release_mode, released: q.released, published: q.published, archived: q.archived,
    status: windowStatus(q),
  };
}

/** Results can be seen by the student: released, or released at once. */
const resultsVisible = (q) => q.release_mode === 'immediate' || q.released;

module.exports = { creditCost, windowStatus, pool, draw, plannedCount, cleanQuiz, publicQuiz, resultsVisible, normTopic, seenBy, lastSet };

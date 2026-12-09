// Background work: grades submitted answers one by one (a few at a time), retries when the AI providers
// are busy, and hands in quizzes whose time ran out while the student was away.
const db = require('./db');
const { gradeAnswer } = require('./grading');
const { getSettings } = require('./settings');

const RETRY_MINUTES = [1, 3, 10, 30, 60, 180]; // after the last one the answer waits for the quiz master
const GRACE_SECONDS = 60; // a quiz past its deadline is handed in after this

/** Totals of an attempt from its answers. Run after any answer changes. */
async function recalcAttempt(attemptId) {
  await db.query(
    `UPDATE attempts a SET
       points_total = s.total, points_earned = s.earned,
       score_pct = CASE WHEN s.total > 0 THEN round(s.earned * 100 / s.total, 2) ELSE 0 END,
       pending = s.pending
     FROM (SELECT coalesce(sum(points_max), 0) AS total, coalesce(sum(points_earned), 0) AS earned,
                  count(*) FILTER (WHERE grade_status IN ('pending', 'grading'))::int AS pending
             FROM answers WHERE attempt_id = $1) s
     WHERE a.id = $1`, [attemptId]);
}

/** Hands in an attempt: answers go to the grading queue. */
async function finishAttempt(attemptId, status, reason) {
  const r = await db.query(
    `UPDATE attempts SET status = $2, submitted_at = now(), end_reason = $3 WHERE id = $1 AND status = 'IN_PROGRESS' RETURNING id`,
    [attemptId, status, reason || null]);
  if (!r.rows.length) return false;
  if (status === 'SUBMITTED') {
    await db.query(`UPDATE answers SET grade_status = 'pending', next_try_at = now() WHERE attempt_id = $1 AND grade_status = 'waiting'`, [attemptId]);
  }
  await recalcAttempt(attemptId);
  return true;
}

async function gradeOne(row) {
  try {
    const q = { question: row.question, guided_answer: row.guided_answer };
    const r = await gradeAnswer(q, row.rubric, row.body, row.points_max);
    await db.query(
      `UPDATE answers SET grade_status = 'done', points_earned = $2, grading = $3, graded_by = $4, needs_review = $5,
              graded_at = now(), last_error = NULL, tries = tries + 1
        WHERE id = $1 AND NOT overridden`,
      [row.id, r.pointsEarned, JSON.stringify(r.grading), r.gradedBy, r.needsReview]);
  } catch (e) {
    const tries = row.tries + 1;
    const wait = RETRY_MINUTES[tries - 1];
    await db.query(
      `UPDATE answers SET tries = $2, last_error = $3, grade_status = $4, next_try_at = now() + ($5 || ' minutes')::interval WHERE id = $1 AND grade_status = 'grading'`,
      [row.id, tries, String(e.message || e).slice(0, 1000), wait ? 'pending' : 'failed', String(wait || 0)]);
  }
  await recalcAttempt(row.attempt_id);
}

let running = 0;
let busy = false;

/** One round: hand in expired quizzes, then start grading as many answers as allowed. */
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const expired = await db.many(
      `SELECT id FROM attempts WHERE status = 'IN_PROGRESS' AND deadline IS NOT NULL AND deadline < now() - ($1 || ' seconds')::interval`, [String(GRACE_SECONDS)]);
    for (const a of expired) await finishAttempt(a.id, 'SUBMITTED', 'Time ran out');

    const max = Math.max(1, Math.min(5, Number((await getSettings()).aiConcurrency) || 2));
    while (running < max) {
      const row = await db.one(
        `UPDATE answers SET grade_status = 'grading'
          WHERE id = (SELECT id FROM answers WHERE grade_status = 'pending' AND (next_try_at IS NULL OR next_try_at <= now())
                       ORDER BY next_try_at NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id`);
      if (!row) break;
      const full = await db.one(
        `SELECT an.id, an.attempt_id, an.body, an.points_max, an.tries, q.question, q.guided_answer, q.rubric
           FROM answers an JOIN questions q ON q.id = an.question_id WHERE an.id = $1`, [row.id]);
      running++;
      gradeOne(full).catch((e) => console.error('grading', e)).finally(() => { running--; });
    }
  } catch (e) {
    console.error('worker', e);
  } finally {
    busy = false;
  }
}

/** Waits until nothing is being graded and nothing is due (tests). */
async function drain(timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    await tick();
    const due = await db.one(`SELECT count(*)::int AS n FROM answers WHERE grade_status = 'grading' OR (grade_status = 'pending' AND (next_try_at IS NULL OR next_try_at <= now()))`);
    if (!due.n && !running) return;
    if (Date.now() > end) throw new Error('Grading did not finish in time.');
    await new Promise((r) => setTimeout(r, 50));
  }
}

let timer = null;
async function start() {
  // after a restart, answers that were being graded go back in the queue
  await db.query(`UPDATE answers SET grade_status = 'pending' WHERE grade_status = 'grading'`);
  timer = setInterval(tick, 3000);
  tick();
}

module.exports = { start, stop: () => clearInterval(timer), tick, drain, finishAttempt, recalcAttempt };

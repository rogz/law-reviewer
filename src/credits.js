// Credits and day passes. Students pay the site owner (GCash, bank, cash) and the admin adds them by hand.
// 1 credit = 1 quiz try of up to 5 questions / 1 hour; bigger quizzes cost more (quiz.creditCost, site settings). A day pass gives 24 hours of quizzes, starting when the student starts a quiz with it.
// Staff (quiz masters, admin) never pay. Turned off entirely with the site setting requireCredits.
const db = require('./db');
const auth = require('./auth');
const { getSettings } = require('./settings');
const { fail } = require('./util');

const PASS_HOURS = 24;

/** What the student has, for the pages. `cost` = credits the quiz on screen costs (1 on the dashboard). */
async function wallet(user, cost = 1) {
  const s = await getSettings();
  const u = await db.one('SELECT credits, day_passes, pass_until FROM users WHERE id = $1', [user.id]);
  const passUntil = u.pass_until && new Date(u.pass_until) > new Date() ? u.pass_until : null;
  const free = !s.requireCredits || auth.isStaff(user);
  return { required: !free, credits: u.credits, dayPasses: u.day_passes, passUntil, buyInfo: s.buyInfo || '', cost,
    canStart: free || !!passUntil || u.credits >= cost || u.day_passes > 0 };
}

/**
 * Pays for a new quiz try, inside the transaction that creates it. Returns how it was paid: free | pass | credit.
 * Order: a pass already running, then `cost` credits, then a new day pass (a pass covers any size of quiz).
 * Throws NO_CREDITS when there is not enough.
 */
async function charge(t, user, attemptId, quizTitle, cost = 1) {
  const s = await getSettings();
  if (!s.requireCredits || auth.isStaff(user)) return 'free';
  const u = (await t.query('SELECT credits, day_passes, pass_until FROM users WHERE id = $1 FOR UPDATE', [user.id])).rows[0];
  if (u.pass_until && new Date(u.pass_until) > new Date()) return 'pass';
  if (u.credits >= cost) {
    await t.query('UPDATE users SET credits = credits - $2 WHERE id = $1', [user.id, cost]);
    await t.query('UPDATE attempts SET credits_used = $2 WHERE id = $1', [attemptId, cost]);
    await t.query('INSERT INTO credit_log (user_id, credits, note) VALUES ($1, $2, $3)', [user.id, -cost, 'Used for: ' + quizTitle]);
    return 'credit';
  }
  if (u.day_passes > 0) {
    await t.query(`UPDATE users SET day_passes = day_passes - 1, pass_until = now() + interval '${PASS_HOURS} hours' WHERE id = $1`, [user.id]);
    await t.query('INSERT INTO credit_log (user_id, day_passes, note) VALUES ($1, -1, $2)', [user.id, 'Day pass started with: ' + quizTitle]);
    return 'pass';
  }
  const short = u.credits > 0 ? `This quiz needs ${cost} credits and you have ${u.credits}.` : 'You have no credits or day pass left.';
  throw fail(402, 'NO_CREDITS', short + (s.buyInfo ? ' ' + s.buyInfo : ' Ask your quiz master how to get more.'));
}

/** Admin adds (or takes away) credits and day passes. */
async function adjust(userId, byUserId, credits, dayPasses, note) {
  return db.tx(async (t) => {
    const u = (await t.query('SELECT credits, day_passes FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
    if (u.credits + credits < 0 || u.day_passes + dayPasses < 0) throw fail(400, 'NEGATIVE', 'That would take the student below zero.');
    await t.query('UPDATE users SET credits = credits + $2, day_passes = day_passes + $3 WHERE id = $1', [userId, credits, dayPasses]);
    await t.query('INSERT INTO credit_log (user_id, by_user, credits, day_passes, note) VALUES ($1, $2, $3, $4, $5)', [userId, byUserId, credits, dayPasses, note]);
  });
}

/** Gives back the credit of a try the quiz master deleted (passes are time-based, so nothing to give back). */
async function refund(t, attempt) {
  if (attempt.paid_with !== 'credit') return;
  const n = attempt.credits_used || 1;
  await t.query('UPDATE users SET credits = credits + $2 WHERE id = $1', [attempt.user_id, n]);
  await t.query(`INSERT INTO credit_log (user_id, credits, note) VALUES ($1, $2, 'Given back: the quiz master deleted a try')`, [attempt.user_id, n]);
}

module.exports = { wallet, charge, adjust, refund, PASS_HOURS };

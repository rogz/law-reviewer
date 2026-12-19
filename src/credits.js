// Credits and passes. Students pay the site owner (GCash, bank, cash) and the admin adds them by hand, or they buy them online.
// Passes: a day pass (1 day, users.day_passes) or a multi-day pass (users.long_passes, a list of lengths in days) runs that many
// days in a row from when it starts: when the student starts a quiz with no credits left, or presses Start my pass now.
// 1 credit = 1 quiz try of up to 5 questions / 1 hour; bigger quizzes cost more (quiz.creditCost, site settings). A day pass gives 24 hours of quizzes, starting when the student starts a quiz with it.
// Staff (quiz masters, admin) never pay. Turned off entirely with the site setting requireCredits.
const db = require('./db');
const auth = require('./auth');
const { getSettings } = require('./settings');
const { fail } = require('./util');

const PASS_HOURS = 24;
const MAX_PASS_DAYS = 31;

/** Unused multi-day passes, shortest first. */
const longList = (u) => (Array.isArray(u.long_passes) ? u.long_passes : []).map(Number).filter((d) => d >= 2 && d <= MAX_PASS_DAYS).sort((a, b) => a - b);

/** Starts a pass of `days` (taken from the unused ones) inside transaction t; u = the locked users row. Returns the end time. */
async function startPass(t, u, days, note) {
  if (days === 1) {
    if (u.day_passes < 1) throw fail(400, 'NO_PASS', 'You have no day pass left.');
    await t.query('UPDATE users SET day_passes = day_passes - 1 WHERE id = $1', [u.id]);
  } else {
    const list = longList(u), i = list.indexOf(days);
    if (i < 0) throw fail(400, 'NO_PASS', `You have no ${days}-day pass left.`);
    list.splice(i, 1);
    await t.query('UPDATE users SET long_passes = $2 WHERE id = $1', [u.id, JSON.stringify(list)]);
  }
  const r = await t.query(`UPDATE users SET pass_until = now() + make_interval(hours => $2) WHERE id = $1 RETURNING pass_until`, [u.id, days * PASS_HOURS]);
  await t.query('INSERT INTO credit_log (user_id, day_passes, pass_days, note) VALUES ($1, -1, $2, $3)', [u.id, days, note]);
  return r.rows[0].pass_until;
}

/** What the student has, for the pages. `cost` = credits the quiz on screen costs (1 on the dashboard). */
async function wallet(user, cost = 1) {
  const s = await getSettings();
  const u = await db.one('SELECT credits, day_passes, long_passes, pass_until FROM users WHERE id = $1', [user.id]);
  const longPasses = longList(u);
  const passUntil = u.pass_until && new Date(u.pass_until) > new Date() ? u.pass_until : null;
  const free = !s.requireCredits || auth.isStaff(user);
  return { required: !free, credits: u.credits, dayPasses: u.day_passes, longPasses, passUntil, buyInfo: s.buyInfo || '', cost,
    nextPassDays: u.day_passes > 0 ? 1 : longPasses[0] || 0,
    canStart: free || !!passUntil || u.credits >= cost || u.day_passes > 0 || longPasses.length > 0 };
}

/**
 * Pays for a new quiz try, inside the transaction that creates it. Returns how it was paid: free | pass | credit.
 * Order: a pass already running, then `cost` credits, then a new pass: a day pass first, else the shortest multi-day pass
 * (a pass covers any size of quiz). Students who want a multi-day pass to start sooner press Start my pass now.
 * Throws NO_CREDITS when there is not enough.
 */
async function charge(t, user, attemptId, quizTitle, cost = 1) {
  const s = await getSettings();
  if (!s.requireCredits || auth.isStaff(user)) return 'free';
  const u = (await t.query('SELECT id, credits, day_passes, long_passes, pass_until FROM users WHERE id = $1 FOR UPDATE', [user.id])).rows[0];
  if (u.pass_until && new Date(u.pass_until) > new Date()) return 'pass';
  if (u.credits >= cost) {
    await t.query('UPDATE users SET credits = credits - $2 WHERE id = $1', [user.id, cost]);
    await t.query('UPDATE attempts SET credits_used = $2 WHERE id = $1', [attemptId, cost]);
    await t.query('INSERT INTO credit_log (user_id, credits, note) VALUES ($1, $2, $3)', [user.id, -cost, 'Used for: ' + quizTitle]);
    return 'credit';
  }
  const days = u.day_passes > 0 ? 1 : longList(u)[0];
  if (days) {
    await startPass(t, u, days, (days === 1 ? 'Day pass' : days + '-day pass') + ' started with: ' + quizTitle);
    return 'pass';
  }
  const short = u.credits > 0 ? `This quiz needs ${cost} credits and you have ${u.credits}.` : 'You have no credits or pass left.';
  throw fail(402, 'NO_CREDITS', short + (s.buyInfo ? ' ' + s.buyInfo : ' Ask your quiz master how to get more.'));
}

/** Adds (or takes away) credits and passes of `passDays` days each, inside transaction t. */
async function addTo(t, userId, credits, passes, passDays) {
  const u = (await t.query('SELECT credits, day_passes, long_passes FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
  if (u.credits + credits < 0) throw fail(400, 'NEGATIVE', 'That would take the student below zero.');
  let list = longList(u);
  if (passDays === 1) {
    if (u.day_passes + passes < 0) throw fail(400, 'NEGATIVE', 'That would take the student below zero.');
  } else if (passes > 0) {
    list = list.concat(Array(passes).fill(passDays)).sort((a, b) => a - b);
  } else if (passes < 0) {
    for (let k = 0; k < -passes; k++) {
      const i = list.indexOf(passDays);
      if (i < 0) throw fail(400, 'NEGATIVE', `The student does not have that many ${passDays}-day passes.`);
      list.splice(i, 1);
    }
  }
  await t.query('UPDATE users SET credits = credits + $2, day_passes = day_passes + $3, long_passes = $4 WHERE id = $1',
    [userId, credits, passDays === 1 ? passes : 0, JSON.stringify(list)]);
}

/** Admin adds (or takes away) credits and passes (passDays = length of each pass, 1 = day pass). */
async function adjust(userId, byUserId, credits, passes, note, passDays = 1) {
  return db.tx(async (t) => {
    await addTo(t, userId, credits, passes, passDays);
    await t.query('INSERT INTO credit_log (user_id, by_user, credits, day_passes, pass_days, note) VALUES ($1, $2, $3, $4, $5, $6)', [userId, byUserId, credits, passes, passDays, note]);
  });
}

/** The same for many students at once (batch in Accounts): all of them or none. */
async function adjustMany(userIds, byUserId, credits, passes, note, passDays = 1) {
  return db.tx(async (t) => {
    for (const id of userIds) {
      await addTo(t, id, credits, passes, passDays);
      await t.query('INSERT INTO credit_log (user_id, by_user, credits, day_passes, pass_days, note) VALUES ($1, $2, $3, $4, $5, $6)', [id, byUserId, credits, passes, passDays, note]);
    }
  });
}

/** The student starts one of their passes now (Start my pass now), when no pass is running. */
async function startNow(user, days) {
  return db.tx(async (t) => {
    const u = (await t.query('SELECT id, day_passes, long_passes, pass_until FROM users WHERE id = $1 FOR UPDATE', [user.id])).rows[0];
    if (u.pass_until && new Date(u.pass_until) > new Date()) throw fail(400, 'PASS_ON', 'A pass is already on. You can start the next one after it ends.');
    return startPass(t, u, days, (days === 1 ? 'Day pass' : days + '-day pass') + ' started by the student');
  });
}

/** Gives back the credit of a try the quiz master deleted (passes are time-based, so nothing to give back). */
async function refund(t, attempt) {
  if (attempt.paid_with !== 'credit') return;
  const n = attempt.credits_used || 1;
  await t.query('UPDATE users SET credits = credits + $2 WHERE id = $1', [attempt.user_id, n]);
  await t.query(`INSERT INTO credit_log (user_id, credits, note) VALUES ($1, $2, 'Given back: the quiz master deleted a try')`, [attempt.user_id, n]);
}

module.exports = { wallet, charge, adjust, adjustMany, addTo, startNow, refund, PASS_HOURS, MAX_PASS_DAYS };

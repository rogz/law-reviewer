// Buying credits online with PayMongo (https://api.paymongo.com/v1, Checkout Sessions).
//
// 1. The student picks a package; we make a PayMongo checkout session and send them to its page (GCash, Maya, QR Ph, cards…).
// 2. When they come back, and every minute in the background, we ask PayMongo whether it was paid.
// 3. The first time it shows as paid, the credits / day passes are added (once, inside one transaction) and logged.
// No webhook is needed, so no webhook secret either. The only secret is PAYMONGO_SECRET_KEY in the server's .env:
// sk_test_… = test mode (no real money), sk_live_… = real payments.
const crypto = require('crypto');
const db = require('./db');
const credits = require('./credits');
const { getSettings } = require('./settings');
const { fail } = require('./util');

const API = 'https://api.paymongo.com/v1';
const METHODS = { qrph: 'QR Ph (any bank or e-wallet app)', gcash: 'GCash', paymaya: 'Maya', card: 'Credit / debit card', grab_pay: 'GrabPay', dob: 'Online banking' };
const DEFAULT_METHODS = ['qrph', 'gcash', 'paymaya', 'card'];
const EXPIRE_HOURS = 24; // a checkout not paid by then is marked expired

const key = () => process.env.PAYMONGO_SECRET_KEY || '';
const mode = () => (/^sk_live_/.test(key()) ? 'live' : /^sk_test_/.test(key()) ? 'test' : key() ? 'unknown' : 'none');

/** Packages from Site settings, cleaned: { id, name, credits, dayPasses, passDays, price } (price in pesos; passDays = days each pass lasts). */
function cleanPackages(list) {
  return (Array.isArray(list) ? list : []).slice(0, 12).map((p, i) => ({
    id: String(p.id || 'p' + (i + 1)).replace(/[^\w-]/g, '').slice(0, 20) || 'p' + (i + 1),
    name: String(p.name || '').trim().slice(0, 60),
    credits: Math.max(0, Math.min(1000, Math.floor(Number(p.credits) || 0))),
    dayPasses: Math.max(0, Math.min(365, Math.floor(Number(p.dayPasses) || 0))),
    passDays: Math.max(1, Math.min(31, Math.floor(Number(p.passDays) || 1))),
    price: Math.round(Math.max(0, Math.min(100000, Number(p.price) || 0)) * 100) / 100,
  })).filter((p) => p.name && p.price >= 20 && (p.credits || p.dayPasses)); // PayMongo's smallest payment is ₱20
}

/** What students see: on only when an admin turned it on, a key is set and there is at least one package. */
async function shop() {
  const s = await getSettings();
  const packages = cleanPackages(s.packages);
  return { enabled: !!s.payOnline && mode() !== 'none' && packages.length > 0, testMode: mode() === 'test', packages };
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { Authorization: 'Basic ' + Buffer.from(key() + ':').toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw fail(502, 'PAYMONGO', 'Could not reach PayMongo. Try again in a minute.');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = (json.errors || []).map((e) => e.detail).filter(Boolean).join(' ');
    console.error('PayMongo', method, path, res.status, detail);
    throw fail(502, 'PAYMONGO', 'PayMongo said: ' + (detail || 'error ' + res.status) + (res.status === 401 ? ' (check PAYMONGO_SECRET_KEY on the server)' : ''));
  }
  return json.data;
}

/** Starts a purchase: returns the PayMongo page to send the student to. */
async function startCheckout(user, packageId, baseUrl) {
  const sh = await shop();
  if (!sh.enabled) throw fail(400, 'SHOP_OFF', 'Buying online is not available right now.');
  const p = sh.packages.find((x) => x.id === packageId);
  if (!p) throw fail(404, 'NO_PACKAGE', 'That choice is no longer offered. Reload the page.');
  const s = await getSettings();
  const methods = (Array.isArray(s.payMethods) && s.payMethods.length ? s.payMethods : DEFAULT_METHODS).filter((m) => METHODS[m]);
  const id = crypto.randomUUID();
  const ref = 'LR-' + id.slice(0, 8).toUpperCase();
  const session = await call('POST', '/checkout_sessions', { data: { attributes: {
    line_items: [{ name: p.name, description: (s.siteName || 'Law Reviewer') + ': ' + describe(p), amount: Math.round(p.price * 100), currency: 'PHP', quantity: 1 }],
    payment_method_types: methods,
    description: (s.siteName || 'Law Reviewer') + ' — ' + p.name,
    reference_number: ref,
    success_url: baseUrl + '/student?paid=' + id + '#credits',
    cancel_url: baseUrl + '/student?cancelled=' + id + '#credits',
    send_email_receipt: true, show_description: true, show_line_items: true,
    billing: { name: user.name, email: user.email },
    metadata: { payment_id: id, user_id: user.id },
  } } });
  const url = session.attributes && session.attributes.checkout_url;
  if (!session.id || !url) throw fail(502, 'PAYMONGO', 'PayMongo did not return a payment page.');
  await db.query(`INSERT INTO payments (id, user_id, package, amount, reference, checkout_id, live) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, user.id, JSON.stringify(p), Math.round(p.price * 100), ref, session.id, !!session.attributes.livemode || mode() === 'live']);
  lastPaymentAt = Date.now(); havePending = true;
  return { paymentId: id, checkoutUrl: url };
}

/** "3 day passes", "1 7-day pass" → "a 7-day pass", "2 × 3-day passes". */
const passText = (n, days = 1) => (!n ? '' : days > 1 ? (n === 1 ? `a ${days}-day pass` : `${n} × ${days}-day passes`) : n + ' day pass' + (n === 1 ? '' : 'es'));
const describe = (p) => [p.credits ? p.credits + ' credit' + (p.credits === 1 ? '' : 's') : '', passText(p.dayPasses, p.passDays || 1)].filter(Boolean).join(' + ');

/**
 * Asks PayMongo about one pending payment and adds the credits if it was paid. Safe to call any number of times:
 * the credits are added only by the call that changes it from pending to paid.
 */
async function settle(paymentId) {
  const pay = await db.one('SELECT * FROM payments WHERE id = $1', [paymentId]);
  if (!pay || pay.status !== 'pending') return pay;
  await db.query('UPDATE payments SET checked_at = now() WHERE id = $1', [pay.id]);
  const session = await call('GET', '/checkout_sessions/' + encodeURIComponent(pay.checkout_id));
  const a = session.attributes || {};
  const paid = (a.payments || []).find((x) => x.attributes && x.attributes.status === 'paid');
  if (paid) {
    const p = pay.package;
    const amount = paid.attributes.amount;
    await db.tx(async (t) => {
      const r = await t.query(`UPDATE payments SET status = 'paid', paid_at = now(), paymongo_payment_id = $2, method = $3 WHERE id = $1 AND status = 'pending' RETURNING id`,
        [pay.id, paid.id || null, (paid.attributes.source && paid.attributes.source.type) || null]);
      if (!r.rows.length) return; // another check got there first
      if (amount !== undefined && Number(amount) !== Number(pay.amount)) console.warn('PayMongo amount differs', pay.id, amount, pay.amount);
      await credits.addTo(t, pay.user_id, p.credits || 0, p.dayPasses || 0, p.passDays || 1);
      await t.query('INSERT INTO credit_log (user_id, credits, day_passes, pass_days, note) VALUES ($1, $2, $3, $4, $5)',
        [pay.user_id, p.credits, p.dayPasses, p.passDays || 1, `Bought online: ${p.name} (₱${(pay.amount / 100).toFixed(2)}, ${pay.reference})`]);
    });
  } else if (a.status === 'inactive' || Date.now() - new Date(pay.created_at) > EXPIRE_HOURS * 3600e3) {
    await db.query(`UPDATE payments SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [pay.id]);
  }
  return db.one('SELECT * FROM payments WHERE id = $1', [pay.id]);
}

/** Background check of payments still waiting (the student may have closed the page before coming back). */
async function checkPending() {
  if (mode() === 'none') return;
  const rows = await db.many(`SELECT id FROM payments WHERE status = 'pending' AND (checked_at IS NULL OR checked_at < now() - interval '50 seconds')
    ORDER BY created_at DESC LIMIT 20`);
  for (const r of rows) {
    try { await settle(r.id); } catch (e) { /* PayMongo busy or down: tried again next minute */ }
  }
}

// So the database can sleep (see worker.js): every minute only in the hour after someone opened a payment page,
// then every 2 hours while a payment from the last day is still waiting, and not at all when none is.
let timer = null, lastPaymentAt = 0, havePending = true, lastCheck = 0;
async function backgroundCheck() {
  if (mode() === 'none') return;
  const now = Date.now(), recent = now - lastPaymentAt < 3600 * 1000;
  if (!havePending && !recent) return;
  if (!recent && now - lastCheck < 2 * 3600 * 1000) return;
  lastCheck = now;
  await checkPending();
  havePending = !!(await db.one(`SELECT 1 AS x FROM payments WHERE status = 'pending' AND created_at > now() - interval '24 hours' LIMIT 1`));
}
function start() { if (!timer) timer = setInterval(() => { backgroundCheck().catch(() => {}); }, 60000); }
function stop() { clearInterval(timer); timer = null; }

const publicPayment = (p) => ({ id: p.id, status: p.status, name: p.package.name, credits: p.package.credits, dayPasses: p.package.dayPasses, passDays: p.package.passDays || 1,
  amount: p.amount / 100, reference: p.reference, method: p.method, live: p.live, createdAt: p.created_at, paidAt: p.paid_at });

/**
 * One time, when multi-day passes came (Dec 2026): packages the owner had named "2-Day Pass", "7-Day Pass + 2 Free Credits"…
 * were saved as N separate day passes. They meant N days in a row, so they become 1 pass of N days. Runs once (passesUpgraded).
 */
async function upgradeDayPassPackages() {
  const { saveSettings } = require('./settings');
  const s = await getSettings();
  if (s.passesUpgraded) return 0;
  let changed = 0;
  const packages = (Array.isArray(s.packages) ? s.packages : []).map((p) => {
    const m = /(\d+)\s*-?\s*days?\s*pass/i.exec(String(p.name || ''));
    const n = Math.floor(Number(p.dayPasses) || 0);
    if (m && Number(m[1]) === n && n > 1 && n <= 31 && (Math.floor(Number(p.passDays) || 1) === 1)) { changed++; return { ...p, dayPasses: 1, passDays: n }; }
    return p;
  });
  await saveSettings(changed ? { packages, passesUpgraded: true } : { passesUpgraded: true });
  if (changed) console.log(`Packages: ${changed} "N-Day Pass" choice(s) turned into passes of N days in a row.`);
  return changed;
}

module.exports = { upgradeDayPassPackages, passText, describe, shop, startCheckout, settle, checkPending, start, stop, mode, cleanPackages, publicPayment, METHODS, DEFAULT_METHODS };

// Safe Exam Browser (SEB) for quizzes that require it. https://safeexambrowser.org (free, Windows / Mac / iPad).
// Adapted from Exam Wizard's src/seb.js, with the fixes found there (see docs/overview.md, "Safe Exam Browser").
//
// How it works:
// 1. The student clicks "Open in Safe Exam Browser": a sebs:// link to /seb/<quizId>.seb, a settings file this site makes
//    (start page = the quiz, quit link). SEB opens it full screen and locks the computer (no other apps, no Alt+Tab).
// 2. On every page it loads, SEB sends X-SafeExamBrowser-ConfigKeyHash = sha256(page URL + Config Key). The Config Key is
//    a sha256 of the settings (as JSON, keys sorted ignoring case, without "originatorVersion"), so the site can work it
//    out too: a match proves the page was opened in SEB with exactly our settings.
// 3. When the quiz page (/quiz?id=…) is opened that way, the site sets a signed 12-hour cookie for that quiz. Starting a
//    quiz that requires SEB needs that cookie.
// 4. SEB for Mac/iPad: its automatic engine choice can be the deprecated "classic WebView", so the settings force the
//    modern engine (browserWindowWebView: 3). The modern engine may not send the key header, so the page also sends
//    SEB's JavaScript API value (SafeExamBrowser.security.configKey, the same hash) to /api/seb-key (checkJs).
// 5. Inside SEB, leaving the window is only recorded, never warned or voided: SEB blocks other apps itself, so a focus
//    loss there is SEB's own pop-up or a system message (in Exam Wizard a flickering SEB pop-up voided a student).
//
// "verified" = the Config Key matched. "detected" = SEB's name is in the user agent and it sent its headers or API key,
// but the key didn't match (e.g. another SEB version computes it differently). Site settings decide whether "detected"
// is enough (sebStrict; off by default until the key has been confirmed with a real SEB).
const crypto = require('crypto');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const KEY = crypto.createHash('sha256').update('law-reviewer-seb:' + (process.env.SEB_SECRET || process.env.DATABASE_URL || 'local')).digest();
const sign = (s) => crypto.createHmac('sha256', KEY).update(String(s)).digest('hex').slice(0, 32);
const TTL_MS = 12 * 3600 * 1000;
const cookieName = (quizId) => 'lrseb_' + String(quizId).replace(/-/g, '').slice(0, 12);

/** The site's own address as SEB sees it (https://review.example.com). */
const baseUrl = (req) => req.protocol + '://' + req.get('host');
const startPage = (base, quizId) => (quizId === 'check' ? base + '/seb-check' : base + '/quiz?id=' + quizId);

/** The settings file's contents for one quiz (or for the test page when quizId is 'check'). */
function settings(base, quizId) {
  return {
    originatorVersion: 'Law Reviewer',
    startURL: startPage(base, quizId),
    quitURL: base + '/seb-quit',
    quitURLConfirm: false,
    sendBrowserExamKey: true,
    allowQuit: true,
    browserWindowAllowReload: true,
    showReloadButton: true,
    showTaskBar: true,
    browserWindowWebView: 3, // SEB for Mac: always the modern engine (the classic one is deprecated)
    allowSpellCheck: false,
    allowPrint: true, // so students can print their result after handing in (the quiz page itself prints nothing)
    URLFilterEnable: false,
  };
}

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    const out = {};
    Object.keys(v).filter((k) => k !== 'originatorVersion')
      .sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; })
      .forEach((k) => { out[k] = sortDeep(v[k]); });
    return out;
  }
  return v;
}
/** SEB's Config Key: sha256 of the settings as compact JSON with keys sorted (ignoring case), without originatorVersion. */
const configKey = (obj) => sha256(JSON.stringify(sortDeep(obj)));

/** The settings file as XML (a plist, which SEB opens without a password). */
function plist(obj) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const val = (v) => (typeof v === 'boolean' ? (v ? '<true/>' : '<false/>') : Number.isInteger(v) ? '<integer>' + v + '</integer>' : '<string>' + esc(v) + '</string>');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' + Object.keys(obj).map((k) => '  <key>' + esc(k) + '</key>\n  ' + val(obj[k]) + '\n').join('') + '</dict>\n</plist>\n';
}

/** The sebs:// (or seb:// on plain http) link that opens a quiz's settings file in SEB. */
const launchUrl = (req, quizId) => baseUrl(req).replace(/^http/, 'seb') + '/seb/' + quizId + '.seb';

const isSebAgent = (ua) => /\bSEB\//.test(String(ua || ''));

/** What a page request shows about SEB: 'verified', 'detected' or null. */
function check(req, quizId) {
  const hash = String(req.get('x-safeexambrowser-configkeyhash') || '').toLowerCase();
  const rhash = req.get('x-safeexambrowser-requesthash');
  if (hash && hash === sha256(baseUrl(req) + req.originalUrl + configKey(settings(baseUrl(req), quizId)))) return 'verified';
  if (isSebAgent(req.get('user-agent')) && (hash || rhash)) return 'detected';
  return null;
}

/** SEB's JavaScript API: url = the page address (without #…), hash = SafeExamBrowser.security.configKey. */
function checkJs(req, quizId, url, hash) {
  const base = baseUrl(req);
  const page = startPage(base, quizId);
  url = String(url || '').split('#')[0];
  if (!(url === page || url.startsWith(page + '&'))) return null;
  hash = String(hash || '').toLowerCase();
  if (hash && hash === sha256(url + configKey(settings(base, quizId)))) return 'verified';
  if (isSebAgent(req.get('user-agent')) && hash) return 'detected';
  return null;
}

function rememberLevel(req, res, quizId, level) {
  const exp = Date.now() + TTL_MS;
  res.cookie(cookieName(quizId), level + '.' + exp + '.' + sign(quizId + '|' + level + '|' + exp),
    { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: TTL_MS, path: '/' });
}

/** On the quiz page: remember for 12 hours that this browser is SEB (signed, only for this quiz). */
function rememberPage(req, res, quizId) {
  const level = check(req, quizId);
  if (!level) return null;
  if (level === 'detected' && fromCookie(req, quizId) === 'verified') return 'verified'; // already verified by the JavaScript API
  rememberLevel(req, res, quizId, level);
  return level;
}

function parseCookie(h) {
  const out = {};
  String(h || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch (e) { /* bad cookie */ } } });
  return out;
}

/** What the cookie says for this quiz: 'verified', 'detected' or null. */
function fromCookie(req, quizId) {
  const raw = parseCookie(req.get('cookie'))[cookieName(quizId)];
  if (!raw) return null;
  const [level, exp, sig] = String(raw).split('.');
  if (!['verified', 'detected'].includes(level) || !(Number(exp) > Date.now())) return null;
  const want = Buffer.from(sign(quizId + '|' + level + '|' + exp)), got = Buffer.from(String(sig || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? level : null;
}

/** Is SEB good enough for this quiz, given the site setting sebStrict? */
const accepted = (level, strict) => (strict ? level === 'verified' : !!level);

module.exports = { settings, configKey, plist, launchUrl, check, checkJs, rememberLevel, rememberPage, fromCookie, baseUrl, isSebAgent, accepted, sha256, startPage };

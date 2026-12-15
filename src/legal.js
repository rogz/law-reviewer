// Public pages for payments (PayMongo asks for them): Terms and Conditions, Privacy Policy, Refund and Cancellation Policy,
// and Pricing (with what the business offers). Written in plain words; the business details and prices come from Site settings.
// Owner's decisions (Dec 2026): unused credits or passes can be refunded within 7 days of buying; credits never expire;
// when a quiz fails on the site's side the credit is given back; no recurring payments (one-time purchases only).
const { getSettings } = require('./settings');
const payments = require('./payments');

const EFFECTIVE = 'December 14, 2026';
const REFUND_DAYS = 7;

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const peso = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const PAGES = [
  ['/pricing', 'Pricing'],
  ['/terms', 'Terms and Conditions'],
  ['/privacy', 'Privacy Policy'],
  ['/refunds', 'Refund and Cancellation Policy'],
  ['/contact', 'Contact us'],
];

/** The business details from Site settings, with the site name as the fallback business name. */
function biz(s) {
  return {
    name: s.bizName || s.siteName || 'Law Reviewer',
    site: s.siteName || 'Law Reviewer',
    phone: s.bizPhone || '',
    address: s.bizAddress || '',
  };
}

function contactHtml(b) {
  const rows = [
    ['Business', esc(b.name)],
    ['Message', '<a href="/contact">Send us a message</a> (we reply by email)'],
    b.phone ? ['Phone', esc(b.phone)] : null,
    b.address ? ['Address', esc(b.address).replace(/\n/g, '<br>')] : null,
  ].filter(Boolean);
  return `<dl class="legal-contact">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}
const askUs = () => 'send us a message through our <a href="/contact">Contact us</a> page';

function layout(s, title, body, here) {
  const b = biz(s);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><title>${esc(title)} · ${esc(b.site)}</title><link rel="stylesheet" href="/assets/theme.css"></head>
<body class="legal-page"><header class="legal-top"><a href="/" class="legal-brand"><img src="/assets/logo.svg" alt="" width="26" height="26">${esc(b.site)}</a>
<nav>${PAGES.map(([href, t]) => `<a href="${href}"${href === here ? ' aria-current="page"' : ''}>${t.replace(' and Conditions', '').replace(' and Cancellation Policy', 's').replace(' Policy', '').replace('Contact us', 'Contact')}</a>`).join('')}</nav></header>
<main class="wrap legal"><h1>${esc(title)}</h1>${here === '/pricing' || here === '/contact' ? '' : `<p class="muted small">Effective ${EFFECTIVE}</p>`}
${body}
${here === '/contact' ? '' : `<h2>Contact us</h2>${contactHtml(b)}`}
</main>${footer(s)}</body></html>`;
}

/** The links at the bottom of every public page (also used on the home page). */
function footer(s) {
  const b = biz(s);
  return `<footer class="site legal-foot"><div class="inner"><b>${esc(b.site)}</b>
<nav>${PAGES.map(([href, t]) => `<a href="${href}">${t}</a>`).join('')}</nav>
<span>© ${new Date().getFullYear()} ${esc(b.name)}</span></div></footer>`;
}

function offerHtml(b) {
  return `<p><b>${esc(b.site)}</b> is an online review service for law students preparing for the Philippine Bar Examinations. It is run by
<b>${esc(b.name)}</b>, an educational service.</p>
<ul>
<li><b>What students get:</b> timed essay quizzes in bar exam style, drawn from question banks written by their quiz master (reviewer or teacher).
Each answer is graded within minutes against the quiz master's guided answer, with a score, feedback on the Answer, Legal basis, Application and
Conclusion (ALAC), and the key points they made or missed. The quiz master can review and change any grade.</li>
<li><b>What students pay for:</b> <b>credits</b> and <b>passes</b> (a day or several days of unlimited quizzes) used to take quizzes. Creating an account, joining a course and reading results are free.</li>
<li><b>What we do not sell:</b> no physical goods, no subscriptions and no recurring charges.</li>
</ul>`;
}

/** "1 day (24 hours)", "3 days in a row (72 hours)", "2 passes of 7 days in a row each". */
function passCell(n, days) {
  const len = days === 1 ? '1 day (24 hours)' : `${days} days in a row (${days * 24} hours)`;
  return n === 1 ? len : `${n} passes of ${len.replace(' (', ' each (')}`;
}

function pricing(s) {
  const b = biz(s);
  const pk = payments.cleanPackages(s.packages);
  const perQ = Number(s.creditQuestions) || 0, perMin = Number(s.creditMinutes) || 0;
  const rule = [perQ ? `every ${perQ} question${perQ === 1 ? '' : 's'}` : '', perMin ? `every ${perMin} minute${perMin === 1 ? '' : 's'} of time limit` : ''].filter(Boolean).join(' or ');
  return layout(s, 'Pricing', `<h2>What we offer</h2>${offerHtml(b)}
<h2>Prices</h2>
<p>All prices are in <b>Philippine pesos (PHP)</b> and are the full amount you pay. Each purchase is a <b>one-time payment</b>: nothing is charged again automatically.</p>
${pk.length ? `<div class="tablewrap"><table class="list legal-prices"><thead><tr><th>What you buy</th><th>Credits</th><th>Passes</th><th>Price (PHP)</th></tr></thead><tbody>
${pk.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td class="num">${p.credits || '—'}</td><td>${p.dayPasses ? esc(passCell(p.dayPasses, p.passDays || 1)) : '—'}</td><td class="num"><b>${peso(p.price)}</b></td></tr>`).join('')}
</tbody></table></div>` : '<p class="muted">Prices are being updated. Please check again soon.</p>'}
<h2>How credits and passes work</h2>
<ul>
<li><b>Credit:</b> starting a quiz uses credits. A quiz costs 1 credit${rule ? `, plus 1 more for ${rule} (whichever comes to more)` : ''}. Each quiz shows its price before you start.</li>
<li><b>Pass:</b> unlimited quizzes of any size for the days it covers, in a row: a day pass gives 24 hours, a 7-day pass gives 7 days (168 hours). It starts when you press <b>Start my pass now</b> on your dashboard, or by itself when you start a quiz with no credits left. Once started, the days keep running and it cannot be paused.</li>
<li>Credits and unused passes <b>do not expire</b>.</li>
<li>Payment methods: ${(s.payMethods || []).map((m) => esc(payments.METHODS[m] || m)).join(', ') || 'shown at checkout'}, processed securely by PayMongo.</li>
</ul>
<p>See also our <a href="/refunds">Refund and Cancellation Policy</a> and <a href="/terms">Terms and Conditions</a>.</p>`, '/pricing');
}

function terms(s) {
  const b = biz(s);
  return layout(s, 'Terms and Conditions', `
<p>These terms apply when you use <b>${esc(b.site)}</b>, run by <b>${esc(b.name)}</b> ("we", "us"). By creating an account or buying credits you agree to them.
If you do not agree, please do not use the site.</p>
<h2>1. What we provide</h2>${offerHtml(b)}
<h2>2. Your account</h2>
<ul><li>Give your real name and an email address you use. Keep your password to yourself; you are responsible for what is done with your account.</li>
<li>One account per person. Do not share an account or let someone else take quizzes for you.</li>
<li>We may suspend an account that breaks these terms (for example cheating, sharing quiz questions, or misusing the site).</li></ul>
<h2>3. Quizzes and grading</h2>
<ul><li>Answers are graded with the help of AI against the quiz master's guided answer. AI grading can make mistakes: your quiz master can review any grade,
and you can ask them to check one from your result page.</li>
<li>Scores are for practice and review only. They are not official bar exam results and do not guarantee any result in the Bar Examinations.</li>
<li>Some quizzes require Safe Exam Browser or have rules about leaving the quiz page; those rules are shown before you start.</li></ul>
<h2>4. Payments</h2>
<ul><li>Prices are in Philippine pesos (PHP) and listed on our <a href="/pricing">Pricing</a> page. Payments are processed by PayMongo; we do not see or keep your card or e-wallet details.</li>
<li>Each purchase is a <b>one-time payment</b>. <b>There are no subscriptions and no recurring or automatic charges.</b></li>
<li>Credits and passes are added to your account once the payment is confirmed, usually within a minute. They are for your own use, cannot be
transferred to another account and cannot be exchanged for cash, except as our <a href="/refunds">Refund and Cancellation Policy</a> says.</li>
<li>Credits and unused passes do not expire.</li></ul>
<h2>5. Content</h2>
<ul><li>Questions, guided answers and rubrics belong to the quiz master who wrote them. Do not copy, share or sell them.</li>
<li>Your answers stay yours. You let us store them, grade them and show them to your quiz master.</li></ul>
<h2>6. Availability</h2>
<p>We work to keep the site running, but it may sometimes be unavailable for updates or for reasons outside our control. If a quiz you paid for fails
because of a problem on our side, we give the credit back (see the Refund and Cancellation Policy).</p>
<h2>7. Limits of responsibility</h2>
<p>The site is a study aid provided as it is. To the extent the law allows, we are not responsible for indirect losses, such as results in any examination.
Nothing in these terms removes your rights under Philippine consumer law.</p>
<h2>8. Changes</h2>
<p>We may update these terms. The date at the top shows the latest version; important changes will be announced on the site.</p>
<h2>9. Governing law</h2>
<p>These terms are governed by the laws of the Republic of the Philippines.</p>
<p>See also our <a href="/privacy">Privacy Policy</a>.</p>`, '/terms');
}

function privacy(s) {
  const b = biz(s);
  return layout(s, 'Privacy Policy', `
<p><b>${esc(b.name)}</b> runs <b>${esc(b.site)}</b> and respects your privacy, in line with the <b>Data Privacy Act of 2012 (Republic Act No. 10173)</b>.
This policy explains what we collect, why, and your rights.</p>
<h2>1. What we collect</h2>
<ul><li><b>Account details:</b> your name, email address and password (stored scrambled, never readable), and if you add them: nickname, student number, school and profile photo.</li>
<li><b>Your quiz work:</b> the courses you join, your answers, scores, feedback, and quiz events such as when you left the quiz page (used for the quiz rules).</li>
<li><b>Payments:</b> what you bought, the amount, the payment method and PayMongo's reference number. <b>We do not receive or store your card number or e-wallet login</b>; PayMongo handles them.</li>
<li><b>Technical data:</b> a sign-in cookie that keeps you signed in, and for quizzes that require it, a cookie showing the quiz was opened in Safe Exam Browser. We do not use advertising or tracking cookies.</li></ul>
<h2>2. Why we use it</h2>
<ul><li>To run your account, show you your quizzes and results, and let your quiz master see your results and help you.</li>
<li>To grade your answers and give feedback.</li>
<li>To add the credits you paid for, handle refunds and keep payment records required by law.</li>
<li>To keep quizzes fair and the site secure.</li></ul>
<p>We do not sell your personal data, and we do not use it for advertising.</p>
<h2>3. Who else handles it</h2>
<ul><li><b>Your quiz master(s)</b> and the site's administrators: your name, email, answers and results in their courses.</li>
<li><b>AI grading services</b> (such as Google Gemini, NVIDIA, Groq or OpenRouter): the question, the guided answer and <b>your answer text</b> are sent to grade it. Your name and email are not sent.</li>
<li><b>PayMongo:</b> to process your payment.</li>
<li><b>Google (Gmail):</b> your name and email address, to send you account emails such as the link to verify your email.</li>
<li><b>Hosting providers:</b> the servers and database that store the site's data.</li></ul>
<p>We share data only for these purposes, or when the law requires it.</p>
<h2>4. How long we keep it</h2>
<p>We keep your account and results while your account is active, so you can review your progress. Payment records are kept as long as the law requires.
When you ask us to delete your account, we delete or anonymize your personal data, except what we must keep by law.</p>
<h2>5. Your rights</h2>
<p>Under the Data Privacy Act you may: be informed about how your data is used, access it, correct it, object to its use, ask for it to be deleted or blocked,
get a copy of it, and file a complaint with the <b>National Privacy Commission</b> (privacy.gov.ph). To use any of these rights, ${askUs(b)}.</p>
<h2>6. Security</h2>
<p>Data is sent over encrypted connections (HTTPS), passwords are stored scrambled, and only authorized people can see student results. No system is perfectly secure;
if a breach affects you, we will tell you and the National Privacy Commission as the law requires.</p>
<h2>7. Children</h2>
<p>The site is meant for law students. If you are under 18, use it only with your parent's or guardian's permission.</p>
<h2>8. Changes</h2>
<p>We may update this policy. The date at the top shows the latest version.</p>`, '/privacy');
}

function refunds(s) {
  const b = biz(s);
  return layout(s, 'Refund and Cancellation Policy', `
<p>This policy applies to credits and passes bought on <b>${esc(b.site)}</b>. All amounts are in Philippine pesos (PHP).</p>
<h2>1. Refunds of unused purchases</h2>
<ul><li>You can ask for a <b>full refund</b> of credits or passes you have <b>not used</b>, within <b>${REFUND_DAYS} days</b> of buying them.</li>
<li>If you used part of a purchase, we refund the unused part (for example 3 unused credits out of 5), within the same ${REFUND_DAYS} days.</li>
<li>Credits or passes already used to take a quiz cannot be refunded, and neither can a pass that has already started.</li>
<li>After ${REFUND_DAYS} days, purchases cannot be refunded in money, but your credits and unused passes do not expire.</li></ul>
<h2>2. Problems on our side</h2>
<ul><li><b>Charged but no credits:</b> if you paid and the credits did not appear within an hour, ${askUs(b)} with the PayMongo reference number. We add them or refund you in full.</li>
<li><b>Charged twice:</b> the extra payment is refunded in full.</li>
<li><b>A quiz that failed because of the site</b> (for example a site error, or answers that could not be graded): your quiz master removes that try and the credit
goes back to your account automatically, so you can take the quiz again.</li></ul>
<h2>3. How to ask for a refund</h2>
<ol><li>${askUs(b).charAt(0).toUpperCase() + askUs(b).slice(1)} within ${REFUND_DAYS} days of buying.</li>
<li>Give your account email, what you bought, the date, and the PayMongo reference number (from your payment receipt).</li>
<li>We reply within 3 business days. Approved refunds go back to the same payment method through PayMongo; your bank or e-wallet usually shows it
within 5 to 10 business days, depending on the method. The refunded credits or passes are removed from your account.</li></ol>
<h2>4. Cancellations</h2>
<ul><li>There are <b>no subscriptions or recurring payments</b>, so there is nothing to cancel: you are only charged when you choose to buy.</li>
<li>A checkout you did not finish is not charged and simply expires.</li>
<li>You can close your account at any time by asking us. Unused credits bought within the last ${REFUND_DAYS} days can be refunded as above.</li></ul>
<p>See also our <a href="/terms">Terms and Conditions</a> and <a href="/pricing">Pricing</a>.</p>`, '/refunds');
}

function contact(s, user) {
  const b = biz(s);
  const v = (k) => (user ? esc(user[k] || '') : '');
  return layout(s, 'Contact us', `
<p>Questions about your account, a payment, a refund or your privacy? Send us a message here and we will reply to the email address you give,
usually within 3 business days.</p>
<form id="contactForm" class="legal-form" novalidate>
<div class="row" style="gap:12px"><div class="field" style="flex:1;min-width:200px"><label for="cName">Your name</label><input type="text" id="cName" name="name" maxlength="120" required autocomplete="name" value="${v('name')}"></div>
<div class="field" style="flex:1;min-width:200px"><label for="cEmail">Your email (we reply here)</label><input id="cEmail" name="email" type="email" maxlength="200" required autocomplete="email" value="${v('email')}"></div></div>
<div class="field"><label for="cSubject">Subject</label><input type="text" id="cSubject" name="subject" maxlength="150" required placeholder="e.g. Refund for 5 credits"></div>
<div class="field"><label for="cMessage">Message</label><textarea id="cMessage" name="message" rows="7" maxlength="4000" required
 placeholder="For payments or refunds, include the date, what you bought and the PayMongo reference number."></textarea></div>
<div class="hp" aria-hidden="true"><label for="cWebsite">Leave this empty</label><input type="text" id="cWebsite" name="website" tabindex="-1" autocomplete="off"></div>
<p class="small muted">We use what you send only to answer you (see our <a href="/privacy">Privacy Policy</a>).</p>
<div id="cNote" role="status"></div>
<button class="btn" type="submit" id="cSend">Send message</button>
</form>
<div id="cDone" class="note ok" hidden><b>Thank you, your message was sent.</b> We will reply to your email, usually within 3 business days.</div>
${b.address || b.phone ? `<h2>Other ways to reach us</h2><dl class="legal-contact"><dt>Business</dt><dd>${esc(b.name)}</dd>${b.phone ? `<dt>Phone</dt><dd>${esc(b.phone)}</dd>` : ''}${b.address ? `<dt>Address</dt><dd>${esc(b.address).replace(/\n/g, '<br>')}</dd>` : ''}</dl>` : ''}
<script>
(function () {
  var f = document.getElementById('contactForm'), note = document.getElementById('cNote'), btn = document.getElementById('cSend');
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var d = {}; ['name', 'email', 'subject', 'message', 'website'].forEach(function (k) { d[k] = f.elements[k].value; });
    note.className = ''; note.textContent = '';
    if (!d.name.trim() || !d.email.trim() || !d.subject.trim() || !d.message.trim()) { note.className = 'note bad'; note.textContent = 'Please fill in your name, email, subject and message.'; return; }
    btn.disabled = true; btn.textContent = 'Sending…';
    fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(d) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (r.ok) { f.hidden = true; document.getElementById('cDone').hidden = false; return; }
        note.className = 'note bad'; note.textContent = r.error || 'The message could not be sent. Please try again.';
      })
      .catch(function () { note.className = 'note bad'; note.textContent = 'The message could not be sent. Check your internet connection and try again.'; })
      .then(function () { btn.disabled = false; btn.textContent = 'Send message'; });
  });
})();
</script>`, '/contact');
}

async function render(which, user) {
  const s = await getSettings();
  return { pricing, terms, privacy, refunds, contact }[which](s, user);
}

module.exports = { render, footer, PAGES, biz, REFUND_DAYS };

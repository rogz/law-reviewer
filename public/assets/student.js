/* Student dashboard: quizzes by course, results, and joining courses. */
(function () {
  'use strict';
  const { $, $$, esc, api, toast, dialog, confirmBox, fmtDate, pct, passText, passesText, passCount } = App;
  let data = null;
  let catalog = [];
  let shopInfo = null;
  const peso = (n) => '₱' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const what = (p) => [p.credits ? p.credits + ' credit' + (p.credits === 1 ? '' : 's') : '', passText(p.dayPasses, p.passDays)].filter(Boolean).join(' + ');
  const TABS = ['quizzes', 'results', 'courses', 'browse'];

  const STATUS = { open: ['Open', 'ok'], upcoming: ['Opens later', 'warn'], closed: ['Closed', 'grey'] };

  function quizCard(q) {
    const [label, cls] = STATUS[q.status];
    const left = q.maxAttempts > 0 ? Math.max(0, q.maxAttempts - q.used) : null;
    const canStart = q.status === 'open' && (left === null || left > 0);
    const btn = q.openAttempt ? `<a class="btn primary" href="/quiz?id=${q.id}">Continue</a>`
      : canStart ? `<a class="btn primary" href="/quiz?id=${q.id}">${q.used ? 'Take again' : 'Start'}</a>` : '';
    return `<div class="card">
      <div class="row" style="justify-content:space-between"><h3>${esc(q.title)}</h3><span class="tag ${cls}">${label}</span></div>
      <div class="meta">${esc(q.drawCount)} question${q.drawCount === 1 ? '' : 's'} drawn at random${q.timeLimitMin ? ' · ' + q.timeLimitMin + ' min' : ' · no time limit'}${data.wallet && data.wallet.required ? ' · <b>' + q.cost + ' credit' + (q.cost === 1 ? '' : 's') + '</b>' : ''}</div>
      ${q.status === 'upcoming' && q.opensAt ? `<div class="meta">Opens ${esc(fmtDate(q.opensAt))}</div>` : ''}
      ${q.closesAt && q.status !== 'closed' ? `<div class="meta">Closes ${esc(fmtDate(q.closesAt))}</div>` : ''}
      <div class="meta">${q.used ? 'Taken ' + q.used + '×' : 'Not taken yet'}${left !== null ? ' · ' + left + ' tr' + (left === 1 ? 'y' : 'ies') + ' left' : ''}${q.best !== null ? ' · best ' + pct(q.best) : ''}</div>
      <div class="foot"><span></span>${btn}</div></div>`;
  }

  /** Credits and day pass, shown at the top when the site asks for them. */
  function walletHtml(w) {
    if (!w || !w.required) return '';
    const buy = shopInfo && shopInfo.enabled ? '<button class="btn primary" id="buyBtn">Buy credits</button>' : '';
    const n = passCount(w);
    const bits = [`<div class="stat"><b>${w.credits}</b><span>Credit${w.credits === 1 ? '' : 's'} (each quiz shows its price)</span></div>`,
      `<div class="stat"><b>${n}</b><span>${n ? 'Not used yet: ' + esc(passesText(w.dayPasses, w.longPasses)) : 'Passes not used yet'}</span></div>`];
    if (w.passUntil) bits.unshift(`<div class="stat"><b>Pass on</b><span>Unlimited quizzes until ${esc(fmtDate(w.passUntil))}</span></div>`);
    const kinds = [...new Set([].concat(w.dayPasses ? [1] : [], w.longPasses || []))];
    const startBtns = !w.passUntil && kinds.length ? `<div class="row" style="gap:8px;margin-top:10px">${kinds.map((d) => `<button class="btn small" data-startpass="${d}">Start my ${d === 1 ? 'day' : d + '-day'} pass now</button>`).join('')}</div>` : '';
    const help = w.canStart ? `${startBtns}<div class="small muted" style="margin-top:8px">A pass gives unlimited quizzes for its days in a row (24 hours a day). It starts when you press <b>Start my pass now</b>, or by itself when you start a quiz with no credits left.</div>`
      : `<div class="note bad" style="margin-top:10px"><b>You have no credits or pass left.</b> ${buy ? 'Press <b>Buy credits</b> to get more.' : w.buyInfo ? esc(w.buyInfo) : 'Ask your quiz master how to get more.'}${buy && w.buyInfo ? `<div class="small" style="margin-top:4px">${esc(w.buyInfo)}</div>` : ''}</div>`;
    return `<div class="panel" id="wallet"><div class="hd"><h2>My credits</h2>${buy}</div><div class="bd"><div class="statgrid">${bits.join('')}</div>${help}
      ${w.canStart && w.buyInfo ? `<details style="margin-top:8px"><summary class="small" style="cursor:pointer">How to get more</summary><p class="small pre">${esc(w.buyInfo)}</p></details>` : ''}</div></div>`;
  }

  function renderQuizzes() {
    const box = $('#tab-quizzes');
    if (!data.courses.length) {
      box.innerHTML = `<div class="panel"><div class="bd empty"><h2>Welcome!</h2><p>Join your first course with the code from your quiz master.</p>
        <form id="joinFirst" class="row" style="justify-content:center"><input type="text" id="joinCode1" placeholder="Join code" style="max-width:180px" required><button class="btn primary">Join course</button></form>
        <p style="margin-top:18px">No code? <a href="#browse">Browse the courses</a> and ask to join.</p></div></div>`;
      $('#joinFirst').onsubmit = (e) => { e.preventDefault(); join($('#joinCode1').value); };
      return;
    }
    box.innerHTML = walletHtml(data.wallet) + data.courses.map((c) => {
      const qs = data.quizzes.filter((q) => q.courseId === c.id);
      return `<div class="panel"><div class="hd"><h2>${esc(c.name)}</h2></div><div class="bd">
        ${qs.length ? `<div class="cards">${qs.map(quizCard).join('')}</div>` : '<div class="empty">No quizzes yet in this course.</div>'}</div></div>`;
    }).join('');
  }

  function renderResults() {
    const rows = data.attempts;
    $('#tab-results').innerHTML = `<div class="panel"><div class="hd"><h2>My results</h2></div>
      ${rows.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Quiz</th><th>Course</th><th>Taken</th><th>Status</th><th>Score</th><th></th></tr></thead><tbody>
      ${rows.map((a) => `<tr><td><b>${esc(a.title)}</b></td><td>${esc(a.courseName)}</td><td class="nowrap">${esc(fmtDate(a.startedAt))}</td>
        <td>${a.status === 'IN_PROGRESS' ? '<span class="tag warn">In progress</span>' : a.status === 'VOIDED' ? '<span class="tag bad">Voided</span>'
          : a.pending ? '<span class="tag">Grading…</span>' : '<span class="tag ok">Graded</span>'}${a.endReason ? `<div class="small muted">${esc(a.endReason)}</div>` : ''}</td>
        <td class="num"><b>${a.status === 'SUBMITTED' ? (a.visible ? pct(a.scorePct) : '<span class="muted small">Not released yet</span>') : '—'}</b></td>
        <td>${a.status === 'IN_PROGRESS' ? '' : `<a class="btn small" href="/result?id=${a.id}">View</a>`}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">You have not taken a quiz yet.</div>'}</div>`;
  }

  function renderCourses() {
    const waiting = catalog.filter((c) => c.status === 'pending');
    $('#tab-courses').innerHTML = `<div class="panel"><div class="hd"><h2>My courses</h2></div><div class="bd">
      <form id="joinForm" class="row" style="margin-bottom:14px"><input type="text" id="joinCode" placeholder="Join code from your quiz master" style="max-width:260px" required><button class="btn primary">Join course</button></form>
      ${data.courses.length ? `<table class="list"><tbody>${data.courses.map((c) => `<tr><td><div class="course-cell">${App.courseCover(c, 'thumb')}<div><b>${esc(c.name)}</b>${c.description ? `<div class="small muted">${esc(c.description)}</div>` : ''}</div></div></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">You have not joined a course yet. <a href="#browse">Browse the courses</a>.</div>'}
      ${waiting.length ? `<h3 class="settings-h">Waiting for approval</h3><table class="list"><tbody>${waiting.map((c) => `<tr><td><b>${esc(c.name)}</b></td>
        <td><span class="tag warn">Request sent</span></td><td style="text-align:right"><button class="btn small" data-cancel="${c.id}">Cancel request</button></td></tr>`).join('')}</tbody></table>` : ''}</div></div>`;
    $$('#tab-courses [data-cancel]').forEach((b) => { b.onclick = () => cancelRequest(b.dataset.cancel); });
    $('#joinForm').onsubmit = (e) => { e.preventDefault(); join($('#joinCode').value); };
  }

  // ── Browse courses ──
  const courseMeta = (c) => [c.quizzes + ' quiz' + (c.quizzes === 1 ? '' : 'zes'), c.questions + ' question' + (c.questions === 1 ? '' : 's'), c.students + ' student' + (c.students === 1 ? '' : 's')].join(' · ');

  function courseCard(c) {
    const meta = courseMeta(c);
    const action = {
      joined: '<span class="tag ok">Joined</span><a class="btn small" href="#quizzes">Go to quizzes</a>',
      pending: `<span class="tag warn">Request sent</span><button class="btn small" data-cancel="${c.id}">Cancel request</button>`,
      declined: `<span class="tag grey">Not approved</span><button class="btn small" data-ask="${c.id}">Ask again</button>`,
      none: c.joinMode === 'open' ? `<span></span><button class="btn small primary" data-ask="${c.id}">Join course</button>`
        : `<span class="small muted">Needs approval</span><button class="btn small primary" data-ask="${c.id}">Ask to join</button>`,
    }[c.status];
    return `<div class="card course-card"><button type="button" class="cover-btn" data-more="${c.id}" aria-label="About ${esc(c.name)}">${App.courseCover(c)}</button>
      <h3><button type="button" class="linklike" data-more="${c.id}">${esc(c.name)}</button></h3>
      ${c.description ? `<p class="desc">${esc(c.description)}</p>` : '<p class="desc muted">No description yet.</p>'}
      ${c.description.length > 140 || c.description.includes('\n') ? `<button type="button" class="linklike small read-more" data-more="${c.id}">Read more</button>` : ''}
      <div class="meta">${meta}</div><div class="foot">${action}</div></div>`;
  }

  /** The whole course: big picture, full description, and the same join button as the card. */
  function courseDetails(c) {
    const status = { joined: '<span class="tag ok">Joined</span>', pending: '<span class="tag warn">Request sent</span>', declined: '<span class="tag grey">Not approved</span>',
      none: c.joinMode === 'open' ? '<span class="tag ok">Open to join</span>' : '<span class="tag">Needs approval</span>' }[c.status];
    const btn = { joined: { label: 'Go to quizzes', primary: true, onClick: () => { location.hash = '#quizzes'; } },
      pending: { label: 'Cancel request', onClick: () => cancelRequest(c.id) },
      declined: { label: 'Ask again', primary: true, onClick: () => { setTimeout(() => askToJoin(c), 0); } },
      none: { label: c.joinMode === 'open' ? 'Join course' : 'Ask to join', primary: true, onClick: () => { setTimeout(() => askToJoin(c), 0); } } }[c.status];
    dialog(c.name, `<div class="course-detail">${App.courseCover(c)}
      <div class="row" style="margin:12px 0 6px;justify-content:space-between">${status}<span class="small muted">${esc(courseMeta(c))}</span></div>
      ${c.description ? `<div class="pre">${esc(c.description)}</div>` : '<p class="muted">No description yet.</p>'}</div>`,
    { wide: true, buttons: [{ label: 'Close' }, btn] });
  }

  function renderBrowse() {
    const box = $('#tab-browse');
    const q = ($('#browseSearch') && $('#browseSearch').value) || '';
    if (!$('#browseCards')) {
      box.innerHTML = `<div class="panel"><div class="hd"><h2>Browse courses</h2><input type="search" id="browseSearch" placeholder="Search courses" style="max-width:240px"></div>
        <div class="bd"><p class="muted" style="margin-top:0">Find a course and ask to join. Your quiz master approves it, and then its quizzes show under My quizzes. Have a join code? Use it under <a href="#courses">My courses</a>.</p>
        <div class="cards" id="browseCards"></div></div></div>`;
      $('#browseSearch').oninput = renderBrowse;
    }
    const words = q.trim().toLowerCase();
    const list = catalog.filter((c) => !words || (c.name + ' ' + c.description).toLowerCase().includes(words));
    $('#browseCards').innerHTML = list.length ? list.map(courseCard).join('')
      : `<div class="empty">${catalog.length ? 'No course matches your search.' : 'No courses are listed yet. Ask your quiz master for a join code.'}</div>`;
    $$('#browseCards [data-ask]').forEach((b) => { b.onclick = () => askToJoin(catalog.find((c) => c.id === b.dataset.ask)); });
    $$('#browseCards [data-cancel]').forEach((b) => { b.onclick = () => cancelRequest(b.dataset.cancel); });
    $$('#browseCards [data-more]').forEach((b) => { b.onclick = () => courseDetails(catalog.find((c) => c.id === b.dataset.more)); });
  }

  async function sendRequest(c, message) {
    const r = await api('/student/courses/' + c.id + '/request', { message });
    if (r.status === 'joined') { toast('You joined ' + c.name); await load(); location.hash = '#quizzes'; }
    else { toast('Request sent. You can take its quizzes once your quiz master approves it.'); await load(); }
  }

  function askToJoin(c) {
    if (c.joinMode === 'open') { sendRequest(c, '').catch((e) => toast(e.message, true)); return; }
    dialog('Ask to join ' + c.name, `<p style="margin-top:0">Your quiz master will see your request and approve it. Its quizzes then show under <b>My quizzes</b>.</p>
      <div class="field"><label for="reqMsg">Note for the quiz master (optional)</label><textarea id="reqMsg" maxlength="500" style="min-height:70px" placeholder="e.g. your school, section or class schedule"></textarea></div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Send request', primary: true, onClick: async (ov) => { await sendRequest(c, $('#reqMsg', ov).value); } }],
    });
  }

  async function cancelRequest(id) {
    try { await api('/student/courses/' + id + '/cancel-request', {}); toast('Request cancelled'); await load(); } catch (e) { toast(e.message, true); }
  }

  // ── Buying credits (PayMongo) ──
  /** Credits on the left, day passes on the right, each cheapest first (one under the other on phones). */
  /** The grey line under a choice: what a pass gives, and credits only when the name does not already say them. */
  function sub(p) {
    const name = String(p.name || '').toLowerCase();
    const bits = [];
    if (p.dayPasses) {
      const n = p.dayPasses, d = p.passDays || 1;
      bits.push(d === 1 ? (n === 1 ? 'Unlimited quizzes for 24 hours' : `${n} separate days of unlimited quizzes (24 hours each)`)
        : n === 1 ? `Unlimited quizzes, ${d} days in a row` : `${n} passes of ${d} days in a row of unlimited quizzes`);
    }
    if (p.credits && !new RegExp('\\b' + p.credits + '\\s*(free\\s*)?credits?\\b').test(name)) bits.push(p.credits + ' credit' + (p.credits === 1 ? '' : 's'));
    return bits.join(' + ');
  }

  function shopColumns() {
    const card = (p) => `<button type="button" class="card pkg-card" data-buy="${esc(p.id)}"><b>${esc(p.name)}</b>${sub(p) ? `<span class="muted small">${esc(sub(p))}</span>` : ''}<span class="price">${peso(p.price)}</span></button>`;
    const byPrice = (a, b) => a.price - b.price;
    const groups = [['Credits', shopInfo.packages.filter((p) => !p.dayPasses).sort(byPrice)], ['Passes', shopInfo.packages.filter((p) => p.dayPasses).sort((a, b) => (a.passDays || 1) - (b.passDays || 1) || a.price - b.price)]]
      .filter(([, list]) => list.length);
    return `<div class="shop-cols${groups.length > 1 ? ' two' : ''}">${groups.map(([title, list]) => `<div class="shop-col"><h3>${title}</h3><div class="shop">${list.map(card).join('')}</div></div>`).join('')}</div>`;
  }

  function openShop() {
    const d = dialog('Buy credits', `${shopInfo.testMode ? '<div class="note warn" style="margin-top:0">Test mode: no real money is charged.</div>' : ''}
      <p style="margin-top:0">Each quiz shows how many credits it costs. A pass = unlimited quizzes of any size for its days in a row (a day pass = 24 hours, a 7-day pass = 7 days), starting when you choose.</p>
      ${shopColumns()}
      <p class="small muted" style="margin-bottom:0">You pay on PayMongo's secure page with GCash, Maya, QR Ph or a card, then come back here. Your credits are added by themselves.
        Prices are in Philippine pesos (PHP), one-time payments only (nothing is charged again). By buying you agree to our <a href="/terms" target="_blank">Terms</a>
        and <a href="/refunds" target="_blank">Refund Policy</a>: unused credits can be refunded within 7 days.</p>`, { wide: true });
    $$('[data-buy]', d.el).forEach((b) => { b.onclick = async () => {
      $$('[data-buy]', d.el).forEach((x) => { x.disabled = true; });
      b.classList.add('busy');
      try { const r = await api('/student/buy', { packageId: b.dataset.buy }); location.href = r.checkoutUrl; }
      catch (e) { toast(e.message, true); $$('[data-buy]', d.el).forEach((x) => { x.disabled = false; }); b.classList.remove('busy'); }
    }; });
  }

  /** Back from PayMongo: wait for the payment to show as paid (it can take a few seconds), then say so. */
  async function afterPayment(id, cancelled) {
    history.replaceState(null, '', '/student#quizzes');
    if (cancelled) { toast('Payment cancelled. Nothing was charged.'); return; }
    const box = dialog('Checking your payment…', '<p style="margin:0" id="payWait">Waiting for PayMongo to confirm your payment. This usually takes a few seconds.</p>', { buttons: [{ label: 'Close' }] });
    for (let i = 0; i < 20; i++) {
      let r = null;
      try { r = await api('/student/payments/' + id); } catch (e) { /* try again */ }
      if (r && r.payment.status === 'paid') {
        box.close();
        dialog('Payment received', `<p style="margin-top:0"><b>${esc(what(r.payment))}</b> added to your account. Thank you!</p><p class="small muted" style="margin-bottom:0">Reference: ${esc(r.payment.reference)}</p>`, { buttons: [{ label: 'OK', primary: true }] });
        await load();
        return;
      }
      if (r && r.payment.status === 'expired') { box.close(); toast('The payment was not completed. Nothing was charged.', true); return; }
      if (!document.body.contains(box.el)) return;
      await new Promise((ok) => setTimeout(ok, i < 5 ? 2000 : 4000));
    }
    if (document.body.contains(box.el)) $('#payWait').textContent = 'PayMongo has not confirmed it yet. If you paid, your credits will be added by themselves within a few minutes. Check back soon.';
  }

  async function join(code) {
    try { const r = await api('/student/join', { code }); toast('You joined ' + r.course.name); await load(); location.hash = '#quizzes'; } catch (e) { toast(e.message, true); }
  }

  function showTab() {
    const tab = (location.hash || '#quizzes').slice(1);
    const t = TABS.includes(tab) ? tab : 'quizzes';
    $$('#side a[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === t));
    TABS.forEach((x) => { $('#tab-' + x).hidden = x !== t; });
  }

  async function load() {
    [data, catalog, shopInfo] = await Promise.all([api('/student/home'), api('/student/catalog').then((r) => r.courses), api('/student/shop')]);
    renderQuizzes(); renderResults(); renderCourses(); renderBrowse(); showTab();
    if ($('#buyBtn')) $('#buyBtn').onclick = openShop;
    $$('[data-startpass]').forEach((b) => { b.onclick = () => startPass(Number(b.dataset.startpass)); });
  }

  async function startPass(days) {
    const end = fmtDate(new Date(Date.now() + days * 24 * 3600e3));
    if (!(await confirmBox('Start your pass now?', `Your ${days === 1 ? 'day' : days + '-day'} pass starts now and gives unlimited quizzes until about ${end}. The days keep running even when you are not taking quizzes, and the pass cannot be paused.`, 'Start my pass'))) return;
    try { const r = await api('/student/start-pass', { days }); toast('Pass on until ' + fmtDate(r.passUntil)); await load(); } catch (e) { toast(e.message, true); }
  }

  (async () => {
    const me = await App.requireRole(['student', 'master', 'admin']);
    App.renderTopbar(me.user, me.site, me.user.role === 'student' ? [] : [{ href: '/master', label: 'Quiz master' }]);
    window.addEventListener('hashchange', showTab);
    const join0 = new URLSearchParams(location.search).get('join');
    if (new URLSearchParams(location.search).get('reset')) { history.replaceState(null, '', location.pathname + location.hash); setTimeout(() => toast('Your new password is saved.'), 300); }
    if (new URLSearchParams(location.search).get('verified')) { history.replaceState(null, '', location.pathname + location.hash); setTimeout(() => toast('Your email is verified. Welcome!'), 300); }
    const paid0 = new URLSearchParams(location.search).get('paid'), cancelled0 = new URLSearchParams(location.search).get('cancelled');
    await load();
    if (paid0 || cancelled0) afterPayment(paid0 || cancelled0, !!cancelled0);
    if (join0) { history.replaceState(null, '', '/student'); join(join0); }
    // refresh while answers are being graded
    setInterval(() => { if (data && data.attempts.some((a) => a.pending > 0) && !document.hidden) load().catch(() => {}); }, 8000);
  })().catch((e) => { if (!/signed out|wrong role/.test(e.message)) toast(e.message, true); });
})();

/* Student dashboard: quizzes by course, results, and joining courses. */
(function () {
  'use strict';
  const { $, $$, esc, api, toast, fmtDate, pct } = App;
  let data = null;

  const STATUS = { open: ['Open', 'ok'], upcoming: ['Opens later', 'warn'], closed: ['Closed', 'grey'] };

  function quizCard(q) {
    const [label, cls] = STATUS[q.status];
    const left = q.maxAttempts > 0 ? Math.max(0, q.maxAttempts - q.used) : null;
    const canStart = q.status === 'open' && (left === null || left > 0);
    const btn = q.openAttempt ? `<a class="btn primary" href="/quiz?id=${q.id}">Continue</a>`
      : canStart ? `<a class="btn primary" href="/quiz?id=${q.id}">${q.used ? 'Take again' : 'Start'}</a>` : '';
    return `<div class="card">
      <div class="row" style="justify-content:space-between"><h3>${esc(q.title)}</h3><span class="tag ${cls}">${label}</span></div>
      <div class="meta">${esc(q.drawCount)} question${q.drawCount === 1 ? '' : 's'} drawn at random${q.timeLimitMin ? ' · ' + q.timeLimitMin + ' min' : ' · no time limit'}</div>
      ${q.status === 'upcoming' && q.opensAt ? `<div class="meta">Opens ${esc(fmtDate(q.opensAt))}</div>` : ''}
      ${q.closesAt && q.status !== 'closed' ? `<div class="meta">Closes ${esc(fmtDate(q.closesAt))}</div>` : ''}
      <div class="meta">${q.used ? 'Taken ' + q.used + '×' : 'Not taken yet'}${left !== null ? ' · ' + left + ' tr' + (left === 1 ? 'y' : 'ies') + ' left' : ''}${q.best !== null ? ' · best ' + pct(q.best) : ''}</div>
      <div class="foot"><span></span>${btn}</div></div>`;
  }

  /** Credits and day pass, shown at the top when the site asks for them. */
  function walletHtml(w) {
    if (!w || !w.required) return '';
    const bits = [`<div class="stat"><b>${w.credits}</b><span>Credit${w.credits === 1 ? '' : 's'} (1 per quiz)</span></div>`,
      `<div class="stat"><b>${w.dayPasses}</b><span>Day pass${w.dayPasses === 1 ? '' : 'es'} not used yet</span></div>`];
    if (w.passUntil) bits.unshift(`<div class="stat"><b>Day pass on</b><span>Until ${esc(fmtDate(w.passUntil))}</span></div>`);
    const help = w.canStart ? '<div class="small muted" style="margin-top:8px">A day pass gives 24 hours of quizzes. It starts when you start a quiz with no credits left.</div>'
      : `<div class="note bad" style="margin-top:10px"><b>You have no credits or day pass left.</b> ${w.buyInfo ? esc(w.buyInfo) : 'Ask your quiz master how to get more.'}</div>`;
    return `<div class="panel" id="wallet"><div class="hd"><h2>My credits</h2></div><div class="bd"><div class="statgrid">${bits.join('')}</div>${help}
      ${w.canStart && w.buyInfo ? `<details style="margin-top:8px"><summary class="small" style="cursor:pointer">How to get more</summary><p class="small pre">${esc(w.buyInfo)}</p></details>` : ''}</div></div>`;
  }

  function renderQuizzes() {
    const box = $('#tab-quizzes');
    if (!data.courses.length) {
      box.innerHTML = `<div class="panel"><div class="bd empty"><h2>Welcome!</h2><p>Join your first course with the code from your quiz master.</p>
        <form id="joinFirst" class="row" style="justify-content:center"><input type="text" id="joinCode1" placeholder="Join code" style="max-width:180px" required><button class="btn primary">Join course</button></form></div></div>`;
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
    $('#tab-courses').innerHTML = `<div class="panel"><div class="hd"><h2>My courses</h2></div><div class="bd">
      <form id="joinForm" class="row" style="margin-bottom:14px"><input type="text" id="joinCode" placeholder="Join code from your quiz master" style="max-width:260px" required><button class="btn primary">Join course</button></form>
      ${data.courses.length ? `<table class="list"><tbody>${data.courses.map((c) => `<tr><td><b>${esc(c.name)}</b>${c.description ? `<div class="small muted">${esc(c.description)}</div>` : ''}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">You have not joined a course yet.</div>'}</div></div>`;
    $('#joinForm').onsubmit = (e) => { e.preventDefault(); join($('#joinCode').value); };
  }

  async function join(code) {
    try { const r = await api('/student/join', { code }); toast('You joined ' + r.course.name); await load(); location.hash = '#quizzes'; } catch (e) { toast(e.message, true); }
  }

  function showTab() {
    const tab = (location.hash || '#quizzes').slice(1);
    const t = ['quizzes', 'results', 'courses'].includes(tab) ? tab : 'quizzes';
    $$('#side a[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === t));
    ['quizzes', 'results', 'courses'].forEach((x) => { $('#tab-' + x).hidden = x !== t; });
  }

  async function load() {
    data = await api('/student/home');
    renderQuizzes(); renderResults(); renderCourses(); showTab();
  }

  (async () => {
    const me = await App.requireRole(['student', 'master', 'admin']);
    App.renderTopbar(me.user, me.site, me.user.role === 'student' ? [] : [{ href: '/master', label: 'Quiz master' }]);
    $('#meName').textContent = me.user.name;
    window.addEventListener('hashchange', showTab);
    const join0 = new URLSearchParams(location.search).get('join');
    await load();
    if (join0) { history.replaceState(null, '', '/student'); join(join0); }
    // refresh while answers are being graded
    setInterval(() => { if (data && data.attempts.some((a) => a.pending > 0) && !document.hidden) load().catch(() => {}); }, 8000);
  })().catch((e) => { if (!/signed out|wrong role/.test(e.message)) toast(e.message, true); });
})();

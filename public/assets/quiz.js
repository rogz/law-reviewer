/* Taking a quiz: rules screen, essays with autosave, timer, and alt-tab / tab-switch warnings.
 * Leaving the quiz page (another tab, minimizing, Alt+Tab, clicking another window) counts as one warning per time
 * away. After the quiz's allowed warnings, the next time hands the quiz in (or voids it, or is only recorded),
 * as the quiz master chose. The server keeps the count, so reloading the page doesn't reset it. */
(function () {
  'use strict';
  const { $, esc, api, toast, confirmBox } = App;
  const params = new URLSearchParams(location.search);
  const quizId = params.get('id');
  const AWAY_LIMIT_MS = 60000; // away longer than this in one go ends the quiz (unless leaving is only recorded)
  const BLUR_GRACE_MS = 1500; // a pop-up from the browser itself can take focus for a moment

  const st = {
    attempt: null, pos: 1, answers: {}, dirty: new Set(), active: false, ended: false,
    awaySince: null, unfocusedSince: null, unloading: false, clockOffset: 0, saving: false,
  };

  const show = (id) => ['screen-rules', 'screen-quiz', 'screen-done'].forEach((s) => { $('#' + s).hidden = s !== id; });

  // ───────── Rules ─────────

  function focusRule(n, action) {
    if (action === 'record') return '<b>You may switch tabs or apps</b>, but your quiz master sees each time you leave the quiz page.';
    const end = action === 'void' ? 'your quiz is <b>voided</b> (it gets no score)' : 'your quiz is <b>handed in</b> as it is';
    const leave = 'Opening another tab, minimizing the browser, Alt+Tab / Cmd+Tab or clicking another app counts as leaving the quiz page. ';
    if (n === 0) return '<b>Stay on the quiz page.</b> ' + leave + 'If you leave it, ' + end + '.';
    return '<b>Stay on the quiz page.</b> ' + leave + 'You get <b>' + (n === 1 ? 'one warning' : n + ' warnings') + '</b>; the next time, ' + end +
      '. Staying away for more than 1 minute ends it at once.';
  }

  async function showRules() {
    const r = await api('/student/quiz/' + encodeURIComponent(quizId));
    const q = r.quiz;
    if (q.openAttempt) return begin(q.openAttempt);
    const w = r.wallet;
    const sb = r.seb;
    $('#rTitle').textContent = q.title;
    $('#rCourse').textContent = q.courseName;
    $('#rCount').textContent = q.questionCount;
    $('#rTime').textContent = q.timeLimitMin ? q.timeLimitMin + ' min' : 'None';
    $('#rTries').textContent = q.used + (q.maxAttempts ? ' of ' + q.maxAttempts : '');
    if (q.instructions) { $('#rInstr').hidden = false; $('#rInstr').textContent = q.instructions; }
    $('#ruleFocus').innerHTML = focusRule(q.focusWarnings, q.focusAction);
    $('#ruleCopy').innerHTML = q.blockCopyPaste ? '<b>Copy and paste are turned off.</b> Type your answers yourself.' : 'You may copy and paste.';
    $('#agreeText').textContent = q.focusAction === 'record' ? 'I have read the rules.' : 'I have read the rules and I understand that leaving the quiz page counts against me.';
    let blocked = '', noCredit = false;
    if (q.status === 'upcoming') blocked = 'This quiz is not open yet.' + (q.opensAt ? ' It opens ' + App.fmtDate(q.opensAt) + '.' : '');
    else if (q.status === 'closed') blocked = 'This quiz is closed.';
    else if (q.maxAttempts && q.used >= q.maxAttempts) blocked = 'You have used all your tries for this quiz.';
    else if (!q.questionCount) blocked = 'This quiz has no questions ready yet. Tell your quiz master.';
    else if ((noCredit = w.required && !w.canStart)) blocked = (w.credits > 0 ? 'This quiz needs ' + q.cost + ' credits and you have ' + w.credits + ', so you can\'t start it yet. ' : 'You have no credits or pass left, so you can\'t start this quiz yet. ') + (r.canBuy ? 'Buy credits first, then come back.' : (w.buyInfo || 'Ask your quiz master how to get more.'));
    else if (sb.required && !sb.ok) blocked = sb.inSeb
      ? 'Safe Exam Browser was found, but not with this quiz\'s settings. Quit it, then click "Open in Safe Exam Browser" on this page.'
      : 'This quiz must be taken in Safe Exam Browser: follow the steps above.';
    $('#ruleSeb').hidden = !sb.required;
    $('#ruleSeb').innerHTML = sb.ok ? '<b>You are in Safe Exam Browser.</b> Other apps are locked until you hand in.'
      : '<b>This quiz must be taken in Safe Exam Browser</b>, which locks your computer while you answer.';
    $('#sebBox').hidden = !sb.required || sb.ok || sb.inSeb;
    $('#sebOpen').href = sb.launchUrl;
    $('#sebCheck').href = sb.checkUrl;
    $('#ruleCost').hidden = !w.required;
    const showCost = (cost) => {
      if (!w.required) return;
      $('#ruleCost').innerHTML = w.passUntil ? '<b>Your pass is on</b> until ' + esc(App.fmtDate(w.passUntil)) + ', so this quiz uses no credit.'
        : w.credits >= cost ? '<b>Starting this quiz uses ' + cost + ' credit' + (cost === 1 ? '' : 's') + '.</b> You have ' + w.credits + '. Coming back to it later does not use more.'
        : w.nextPassDays ? '<b>Starting this quiz starts ' + App.passText(1, w.nextPassDays) + ':</b> unlimited quizzes for ' + (w.nextPassDays === 1 ? '24 hours' : w.nextPassDays + ' days') + ' from now.'
        : '<b>You need ' + cost + ' credit' + (cost === 1 ? '' : 's') + ' or a pass</b> to start this quiz.';
    };
    showCost(q.cost);
    // Retakes: new questions (default) or the same questions as the last try
    const same = () => !!q.sameSet && $('input[name=qset]:checked').value === 'same';
    $('#rSet').hidden = !q.sameSet || !!blocked;
    if (q.sameSet) {
      $('#rSameN').textContent = q.sameSet.count + ' question' + (q.sameSet.count === 1 ? '' : 's');
      document.querySelectorAll('input[name=qset]').forEach((el) => { el.onchange = () => {
        $('#rCount').textContent = same() ? q.sameSet.count : q.questionCount;
        showCost(same() ? q.sameSet.cost : q.cost);
      }; });
    }
    $('#rWallet').hidden = !w.required;
    if (w.required) {
      const passes = App.passCount(w) ? ' + ' + App.passesText(w.dayPasses, w.longPasses) : '';
      $('#rCredits').textContent = w.passUntil ? 'Pass on' : w.credits;
      $('#rCreditsLbl').textContent = w.passUntil ? 'Until ' + App.fmtDate(w.passUntil) : 'Credit' + (w.credits === 1 ? '' : 's') + ' left' + passes;
      $('#rWallet').classList.toggle('bad', !w.canStart);
    }
    if (blocked) {
      $('#rBlocked').hidden = false;
      $('#rBlocked').textContent = blocked;
      if (noCredit && r.canBuy) $('#rBlocked').insertAdjacentHTML('beforeend', ' <a class="btn primary" href="/student#quizzes" style="margin-left:6px">Buy credits</a>');
    }
    $('#agree').onchange = () => { $('#startBtn').disabled = !$('#agree').checked || !!blocked; };
    $('#startBtn').onclick = async () => {
      $('#startBtn').disabled = true;
      try { const s = await api('/student/start', { quizId, sameSet: same() }); await begin(s.attemptId); } catch (e) { toast(e.message, true); $('#startBtn').disabled = false; }
    };
    show('screen-rules');
  }

  // ───────── Quiz ─────────

  async function begin(attemptId) {
    const r = await api('/student/attempt/' + attemptId);
    const a = r.attempt;
    st.attempt = a;
    if (a.status !== 'IN_PROGRESS') return finished(a.status, a.endReason);
    // Inside Safe Exam Browser, leaving the window is only recorded (SEB blocks other apps; its own pop-ups must not warn or void)
    if (a.inSeb) { a.focusAction = 'record'; st.inSeb = true; }
    st.clockOffset = new Date(a.serverNow).getTime() - Date.now();
    a.questions.forEach((q) => { st.answers[q.position] = q.answer || ''; });
    history.replaceState(null, '', '/quiz?id=' + encodeURIComponent(quizId || a.quizId));
    $('#qTitle').textContent = a.title + ' — ' + a.courseName;
    renderNav(); go(1);
    updateWarnPill();
    show('screen-quiz');
    st.active = true;
    if (a.deadline) { $('#timer').hidden = false; tickTimer(); }
    setInterval(tickTimer, 1000);
    setInterval(() => save(false), 10000);
    setInterval(watchdog, 1000);
  }

  function renderNav() {
    $('#qnav').innerHTML = st.attempt.questions.map((q) => `<button type="button" data-pos="${q.position}" class="${st.answers[q.position].trim() ? 'done' : ''}${q.position === st.pos ? ' on' : ''}"
      aria-label="Question ${q.position}">${q.position}</button>`).join('');
    $('#qnav').querySelectorAll('button').forEach((b) => { b.onclick = () => go(Number(b.dataset.pos)); });
  }

  function go(pos) {
    const qs = st.attempt.questions;
    const q = qs.find((x) => x.position === pos);
    if (!q) return;
    st.pos = pos;
    $('#qHead').textContent = 'Question ' + pos + ' of ' + qs.length + (q.topic ? ' · ' + q.topic : '');
    $('#qPoints').textContent = q.points + ' point' + (q.points === 1 ? '' : 's');
    $('#qText').textContent = q.question;
    $('#essay').value = st.answers[pos];
    $('#prevBtn').disabled = pos === 1;
    $('#nextBtn').hidden = pos === qs.length;
    words();
    renderNav();
    window.scrollTo(0, 0);
  }

  function words() {
    const n = $('#essay').value.trim().split(/\s+/).filter(Boolean).length;
    $('#wordCount').textContent = n + ' word' + (n === 1 ? '' : 's');
  }

  $('#essay').addEventListener('input', () => {
    st.answers[st.pos] = $('#essay').value;
    st.dirty.add(st.pos);
    $('#saveState').textContent = '… Not saved yet';
    words();
    const b = $('#qnav button[data-pos="' + st.pos + '"]');
    if (b) b.classList.toggle('done', !!$('#essay').value.trim());
  });
  $('#prevBtn').onclick = () => { save(false); go(st.pos - 1); };
  $('#nextBtn').onclick = () => { save(false); go(st.pos + 1); };

  const changed = () => { const o = {}; st.dirty.forEach((p) => { o[p] = st.answers[p]; }); return o; };

  async function save(force) {
    if (!st.active || st.saving || (!st.dirty.size && !force)) return;
    st.saving = true;
    const sent = new Set(st.dirty);
    try {
      const r = await api('/student/attempt/' + st.attempt.id + '/save', { answers: changed() });
      sent.forEach((p) => st.dirty.delete(p));
      if (r.status !== 'IN_PROGRESS') return finished(r.status);
      $('#saveState').textContent = st.dirty.size ? '… Not saved yet' : '✓ Saved';
    } catch (e) {
      $('#saveState').textContent = '⚠ Not saved (no connection?)';
    } finally { st.saving = false; }
  }

  $('#submitBtn').onclick = async () => {
    const empty = st.attempt.questions.filter((q) => !st.answers[q.position].trim()).map((q) => q.position);
    const msg = empty.length ? 'You have not answered question' + (empty.length === 1 ? ' ' : 's ') + empty.join(', ') + '. Hand in anyway?' : 'Hand in your quiz now? You cannot change your answers after this.';
    st.inDialog = true;
    const yes = await confirmBox('Hand in quiz', msg, 'Hand in');
    st.inDialog = false;
    if (yes) submit(false);
  };

  async function submit(auto) {
    if (!st.active) return;
    st.active = false;
    const all = {}; st.attempt.questions.forEach((q) => { all[q.position] = st.answers[q.position]; });
    try { await api('/student/attempt/' + st.attempt.id + '/submit', { answers: all, auto }); }
    catch (e) { toast(e.message, true); }
    finished('SUBMITTED', auto ? 'Time ran out' : null);
  }

  function finished(status, reason) {
    st.active = false; st.ended = true;
    $('#warnModal').hidden = true;
    const voided = status === 'VOIDED';
    $('#doneIcon').textContent = voided ? '⛔' : '✓';
    $('#doneTitle').textContent = voided ? 'Your quiz was voided' : 'Quiz handed in';
    $('#doneText').textContent = (reason ? reason + '. ' : '') + (voided ? 'It gets no score. Talk to your quiz master if you think this is a mistake.'
      : 'Your answers are being graded. This usually takes a minute or two.');
    $('#doneResult').href = '/result?id=' + st.attempt.id;
    $('#doneResult').hidden = voided;
    $('#doneQuit').hidden = !st.inSeb && !window.SafeExamBrowser;
    show('screen-done');
  }

  // ───────── Timer ─────────

  function tickTimer() {
    const a = st.attempt;
    if (!st.active || !a || !a.deadline) return;
    const left = Math.round((new Date(a.deadline).getTime() - (Date.now() + st.clockOffset)) / 1000);
    if (left <= 0) { $('#timer').textContent = '0:00'; submit(true); return; }
    const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
    $('#timer').textContent = '⏱ ' + (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
    $('#timer').classList.toggle('low', left <= 300);
    if (left === 300) toast('5 minutes left');
  }

  // ───────── Leaving the quiz page ─────────

  function updateWarnPill() {
    const a = st.attempt;
    if (!a || a.focusAction === 'record' || !a.focusWarnings) { $('#warnPill').hidden = true; return; }
    $('#warnPill').hidden = false;
    $('#warnPill').className = 'pill warn';
    $('#warnPill').textContent = '⚠ Warnings: ' + a.focusWarnings + ' of ' + a.allowedWarnings;
  }

  /** The student left the quiz (tab switch, another window). One warning per time away. */
  async function leftQuiz(event) {
    if (!st.active || st.unloading || st.awaySince) return;
    st.awaySince = Date.now();
    const a = st.attempt;
    const payload = { event, answers: changed() };
    if (a.focusAction !== 'record') showWarning(event, a.focusWarnings + 1); // shown at once, even before the server answers
    try {
      const r = await api('/student/attempt/' + a.id + '/leave', payload, { keepalive: true });
      st.dirty.clear();
      if (r.status !== 'IN_PROGRESS') return finished(r.status, r.reason);
      if (r.warningsUsed) { a.focusWarnings = r.warningsUsed; showWarning(event, r.warningsUsed); updateWarnPill(); }
    } catch (e) { /* no connection: the warning stays on screen; the server counts it when it hears from us */ }
  }

  function showWarning(event, used) {
    const a = st.attempt;
    const n = a.allowedWarnings;
    if (used > n) return; // this time ends the quiz: the server's answer shows that
    const left = n - used;
    $('#warnTitle').textContent = 'You left the quiz — warning ' + used + ' of ' + n;
    $('#warnReason').textContent = event === 'TAB_SWITCH' ? 'The quiz page was hidden (another tab, or the browser was minimized).' : 'Another window or app was in front of the quiz.';
    const end = a.focusAction === 'void' ? 'voided' : 'handed in';
    $('#warnNext').textContent = left === 0 ? 'This was your last warning: if you leave the quiz again, it will be ' + end + '.'
      : 'You have ' + left + ' warning' + (left === 1 ? '' : 's') + ' left. After that, leaving the quiz page means it is ' + end + '.';
    $('#warnModal').hidden = false;
  }

  function backInQuiz() {
    if (!st.awaySince) return;
    const away = Date.now() - st.awaySince;
    if (st.active && st.attempt.focusAction !== 'record' && away > AWAY_LIMIT_MS) { awayTooLong(); return; }
    setTimeout(() => { if (document.visibilityState === 'visible' && document.hasFocus()) st.awaySince = null; }, 800);
  }

  async function awayTooLong() {
    if (!st.active) return;
    try {
      const r = await api('/student/attempt/' + st.attempt.id + '/leave', { event: 'AWAY_TOO_LONG', answers: changed() }, { keepalive: true });
      if (r.status !== 'IN_PROGRESS') finished(r.status, r.reason);
    } catch (e) { /* tried again by the watchdog */ }
  }

  function watchdog() {
    if (!st.active) return;
    if (st.awaySince && st.attempt.focusAction !== 'record' && Date.now() - st.awaySince > AWAY_LIMIT_MS && !st.awayReported) { st.awayReported = true; awayTooLong().finally(() => { st.awayReported = false; }); return; }
    if (document.visibilityState === 'hidden') { leftQuiz('TAB_SWITCH'); return; }
    if (!document.hasFocus() && !st.unloading && !st.inDialog) {
      if (st.unfocusedSince === null) st.unfocusedSince = Date.now();
      if (Date.now() - st.unfocusedSince >= BLUR_GRACE_MS) leftQuiz('LEFT_WINDOW');
    } else {
      st.unfocusedSince = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leftQuiz('TAB_SWITCH'); else backInQuiz();
  });
  window.addEventListener('focus', backInQuiz);
  $('#warnOk').onclick = () => { $('#warnModal').hidden = true; backInQuiz(); $('#essay').focus(); };
  window.addEventListener('beforeunload', (e) => {
    if (!st.active) return;
    st.unloading = true; // a reload is not "leaving the quiz": the attempt continues when the page opens again
    setTimeout(() => { st.unloading = false; }, 3000);
    if (st.dirty.size) { save(true); e.preventDefault(); e.returnValue = ''; }
  });

  // Copy and paste
  ['copy', 'cut', 'paste', 'contextmenu', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => {
    if (st.active && st.attempt.blockCopyPaste) { e.preventDefault(); if (ev === 'paste' || ev === 'drop') toast('Pasting is turned off in this quiz. Type your answer.', true); }
  }));

  (async () => {
    const me = await App.requireRole(['student', 'master', 'admin']);
    document.title = document.title.replace('{site}', me.site.name);
    if (!quizId) { location.href = '/student'; return; }
    if (window.SafeExamBrowser) await window.sebJsKey(quizId); // SEB for Mac/iPad may not send its key header
    await showRules();
  })().catch((e) => {
    if (/signed out|wrong role/.test(e.message)) return;
    $('#rBlocked').hidden = false; $('#rBlocked').textContent = e.message; $('#rTitle').textContent = 'Quiz';
    $('#startBtn').hidden = true; show('screen-rules');
  });
})();

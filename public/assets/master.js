/* Quiz master pages: courses, question bank and rubrics, quizzes, results, review queue, AI grading, accounts. */
(function () {
  'use strict';
  const { $, $$, esc, api, toast, dialog, confirmBox, fmtDate, toLocalInput, fromLocalInput, copyText, pct, pts, gradingHtml } = App;
  let ME = null;
  const main = () => $('#main');
  const state = { courseId: localStorage.getItem('lr-course') || '', quizId: '' };
  const PART_NAMES = { answer: 'Answer', basis: 'Legal basis', application: 'Application', conclusion: 'Conclusion' };

  async function courses() { return (await api('/master/courses')).courses; }
  const courseOptions = (list, sel) => list.filter((c) => !c.archived || c.id === sel).map((c) => `<option value="${c.id}"${c.id === sel ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  const rubricTag = (s, verified) => (s === 'approved' ? (verified ? '<span class="tag ok">Verified</span>' : '<span class="tag ok">Approved</span> <span class="tag" title="In use. Open it to check and verify.">Verify later</span>')
    : s === 'draft' ? '<span class="tag warn">Check rubric</span>' : '<span class="tag grey">No rubric</span>');
  const rubricState = (q) => (q.rubricStatus === 'approved' ? (q.rubricVerified ? 'verified' : 'unverified') : q.rubricStatus);

  // ───────── Overview ─────────

  const fmtBytes = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB' : n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const meter = (pct, warn) => `<div class="meter${warn ? ' bad' : ''}" role="img" aria-label="${pct}% used"><i style="width:${Math.min(100, Math.max(1, pct))}%"></i></div>`;
  /** Storage: database used of its limit (with its biggest parts and growth) and the server disk. Admins only. */
  function storageBox(st, full) {
    const d = st.database, k = st.disk;
    const grow = d.perMonth === null ? 'Growth shows here after a week of use.'
      : d.perMonth < 1024 * 1024 ? 'Growing very slowly (less than 1 MB a month).'
      : `Growing about ${fmtBytes(d.perMonth)} a month${d.monthsLeft !== null ? (d.monthsLeft > 36 ? ', so it will last for years.' : `: full in about ${Math.max(1, Math.round(d.monthsLeft))} month${Math.round(d.monthsLeft) === 1 ? '' : 's'}.`) : '.'}`;
    const parts = d.parts.slice(0, full ? 8 : 4).map((p) => `<li><span>${esc(p.label)}</span><b>${fmtBytes(p.bytes)}</b></li>`).join('');
    return `<div class="box storage"><div class="hd"><h3>Storage</h3>${full ? '' : '<span class="small"><a href="#settings">Settings</a></span>'}</div><div class="bd">
      <div class="st-row"><span><b>Database</b></span><span>${fmtBytes(d.used)}${d.limit ? ' of ' + fmtBytes(d.limit) + ' · <b>' + d.pct + '%</b>' : ''}</span></div>
      ${d.limit ? meter(d.pct, d.warn) : ''}
      <div class="small muted" style="margin:6px 0 8px">${esc(grow)}</div>
      <ul class="st-parts">${parts}</ul>
      ${k ? `<div class="st-row" style="margin-top:12px"><span><b>Server disk</b></span><span>${fmtBytes(k.free)} free of ${fmtBytes(k.total)} · <b>${k.pct}%</b> used</span></div>${meter(k.pct, k.warn)}` : ''}
      ${full ? `<div class="hint" style="margin-top:8px">Questions, answers, photos and course pictures are all kept in the database. A warning shows on the dashboard at ${st.warnPct}% full.</div>` : ''}
    </div></div>`;
  }

  async function showHome() {
    const [r, st] = await Promise.all([api('/master/overview'), ME.role === 'admin' ? api('/master/storage').catch(() => null) : null]);
    const c = r.counts;
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
    const now = new Date();
    const hour = now.getHours();
    const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const first = ME.nickname || String(ME.name || '').split(/\s+/)[0];
    const toReview = c.review + c.failed;
    const summary = toReview ? `${plural(toReview, 'answer')} ${toReview === 1 ? 'is' : 'are'} waiting for you in the review queue.`
      : c.grading ? `The AI is grading ${plural(c.grading, 'answer')} right now.`
      : c.takingNow ? `${plural(c.takingNow, 'student is', 'students are')} taking a quiz right now.`
      : c.handedInWeek ? `${plural(c.handedInWeek, 'quiz', 'quizzes')} handed in this week. You're all caught up.`
      : 'You\'re all caught up.';

    const kpi = (ico, value, label, sub, href, alert) => `<a class="kpi${alert ? ' alert' : ''}" href="${href}">
      <span class="chip" data-ico="${ico}" aria-hidden="true"></span><span class="v">${value}</span><span class="l">${label}</span>
      <span class="sub">${sub}</span></a>`;

    // Quizzes handed in per day, last 14 days
    const days = r.days || [];
    const max = Math.max(0, ...days.map((d) => d.n));
    const fmtDay = (s) => new Date(s + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const wk = (s) => new Date(s + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short' });
    const chart = !max ? `<div class="chart-empty">No quizzes handed in during the last 14 days.<br>When students take quizzes, each day shows here.</div>`
      : `<div class="cols-chart" role="list" aria-label="Quizzes handed in per day, last 14 days">${days.map((d, i) => {
        const h = d.n ? Math.max(4, Math.round((d.n / max) * 118)) : 0;
        const label = `${wk(d.day)} ${fmtDay(d.day)}: ${plural(d.n, 'quiz', 'quizzes')}`;
        return `<div class="col${i === days.length - 1 ? ' today' : ''}" role="listitem" tabindex="0" aria-label="${esc(label)}">
          ${d.n === max ? `<span class="val" style="bottom:${h}px">${d.n}</span>` : ''}<i style="height:${h}px"></i><span class="tip">${esc(label)}</span></div>`;
      }).join('')}</div>
      <div class="cols-axis" aria-hidden="true">${days.map((d, i) => `<span>${i === 0 || i === 6 || i === 13 ? (i === 13 ? 'Today' : fmtDay(d.day)) : ''}</span>`).join('')}</div>`;

    const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
    const recent = r.recent.length ? `<ul class="recent">${r.recent.map((a) => `<li>
        ${a.avatarUrl ? `<img class="av" src="${esc(a.avatarUrl)}" alt="">` : `<span class="av" aria-hidden="true">${esc(initials(a.name))}</span>`}
        <span class="who"><b>${esc(a.name)}</b><span>${esc(a.title)} · ${esc(fmtDate(a.submittedAt))}</span></span>
        <span class="score">${a.status === 'VOIDED' ? '<span class="tag bad">Voided</span>' : a.pending ? '<span class="tag">Grading…</span>'
          : a.scorePct === null ? '—' : pct(a.scorePct)}</span></li>`).join('')}</ul>`
      : '<div class="small muted">No quizzes handed in yet. Students\' latest results will show here.</div>';

    const steps = [
      [c.courses > 0, 'Make a course', 'Students join it with its code.', '#courses'],
      [c.questions > 0, 'Upload questions', 'With their guided answers (CSV, or one at a time).', '#bank'],
      [c.approved > 0, 'Approve the rubrics', 'The AI drafts them; you check and approve.', '#bank'],
      [c.quizzes > 0, 'Publish a quiz', 'Questions per student, time limit, warnings.', '#quizzes'],
      [c.enrolled > 0, 'Students join', 'Share the join link from Courses.', '#courses'],
    ];
    const doneN = steps.filter((s) => s[0]).length;
    const gettingStarted = doneN === steps.length ? '' : `<div class="box"><div class="hd"><h3>Getting started</h3><span class="small muted">${doneN} of ${steps.length} done</span></div>
      <div class="bd"><div class="gs-progress"><i style="width:${Math.round((doneN / steps.length) * 100)}%"></i></div>
      <ol class="steps">${steps.map(([done, t, d, href]) => `<li class="${done ? 'done' : ''}"><div><a class="t" href="${href}">${t}</a><div class="d">${d}</div></div></li>`).join('')}</ol></div></div>`;

    const attn = [];
    if (c.review) attn.push(`<li><span class="tag warn">Review</span><span>${plural(c.review, 'answer')} flagged by a student or the AI. <a href="#review">Open the review queue</a></span></li>`);
    if (c.failed) attn.push(`<li><span class="tag bad">AI</span><span>${plural(c.failed, 'answer')} could not be graded by the AI. <a href="#review">Grade or retry</a></span></li>`);
    if (c.requests) attn.push(`<li><span class="tag warn">Join</span><span>${plural(c.requests, 'student')} asking to join a course. <a href="#courses">Approve or decline</a></span></li>`);
    if (c.unverified) attn.push(`<li><span class="tag">Verify</span><span>${plural(c.unverified, 'rubric')} approved in bulk and not verified yet (already used in quizzes). <a href="#bank" data-verify-later>Check them in the question bank</a></span></li>`);
    if (c.unapproved) attn.push(`<li><span class="tag">Rubrics</span><span>${plural(c.unapproved, 'question')} without an approved rubric (not drawn in quizzes). <a href="#bank">Open the question bank</a></span></li>`);
    if (c.quizzesAll > c.quizzes) attn.push(`<li><span class="tag">Draft</span><span>${plural(c.quizzesAll - c.quizzes, 'quiz', 'quizzes')} not published yet. <a href="#quizzes">Open quizzes</a></span></li>`);
    if (c.messages) attn.unshift(`<li><span class="tag">Messages</span><span>${plural(c.messages, 'new message')} from the Contact us page. <a href="#messages">Read them</a></span></li>`);
    if (st && st.database.warn) attn.unshift(`<li><span class="tag bad">Storage</span><span>The database is ${st.database.pct}% full. <a href="#settings">See what uses the space</a></span></li>`);
    if (st && st.disk && st.disk.warn) attn.unshift(`<li><span class="tag bad">Disk</span><span>The server's disk is ${st.disk.pct}% full. Ask whoever looks after the server to free some space.</span></li>`);
    const attention = `<div class="box"><div class="hd"><h3>Needs your attention</h3></div><div class="bd">
      ${attn.length ? `<ul class="attn">${attn.join('')}</ul>` : '<div class="allgood">✓ Nothing waiting. Nice work.</div>'}</div></div>`;

    main().innerHTML = `<div class="dash">
      <section class="dash-hero">
        <div><div class="date">${esc(now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))}</div>
          <h1>${hello}${first ? ', ' + esc(first) : ''}</h1><p>${esc(summary)}</p></div>
        <div class="actions"><a class="btn" href="#quizzes">+ New quiz</a><a class="btn ghost" href="#bank">Upload questions</a><a class="btn ghost" href="#courses">Courses</a></div>
      </section>
      <div class="kpis">
        ${kpi('courses', c.courses, c.courses === 1 ? 'Course' : 'Courses', `<b>${c.enrolled}</b> student${c.enrolled === 1 ? '' : 's'} joined`, '#courses')}
        ${kpi('bank', c.questions, c.questions === 1 ? 'Question' : 'Questions', c.questions ? `<b>${c.approved}</b> ready for quizzes` : 'Upload your first ones', '#bank')}
        ${kpi('quizzes', c.quizzes, 'Published quizzes', c.takingNow ? `<b>${c.takingNow}</b> being taken now` : `${c.quizzesAll - c.quizzes} draft${c.quizzesAll - c.quizzes === 1 ? '' : 's'}`, '#quizzes')}
        ${kpi('users', c.students, c.students === 1 ? 'Student' : 'Students', `<b>${c.handedInWeek}</b> quiz${c.handedInWeek === 1 ? '' : 'zes'} this week`, ME.role === 'admin' ? '#users' : '#results')}
        ${kpi('results', c.avgScore === null ? '—' : pct(c.avgScore), 'Average score', 'Last 30 days', '#results')}
        ${kpi('review', toReview, 'To review', c.grading ? `<b>${c.grading}</b> being graded by the AI` : 'Flagged or not graded', '#review', toReview > 0)}
      </div>
      <div class="dash-cols">
        <div class="dash" style="gap:18px">
          <div class="box"><div class="hd"><h3>Quizzes handed in</h3><span class="small muted">Last 14 days</span></div><div class="bd">${chart}</div></div>
          <div class="box"><div class="hd"><h3>Latest results</h3><span class="small"><a href="#results">All results</a></span></div><div class="bd">${recent}</div></div>
        </div>
        <div class="dash" style="gap:18px">${gettingStarted}${attention}${st ? storageBox(st) : ''}</div>
      </div></div>`;
    $$('[data-verify-later]').forEach((a) => { a.onclick = () => { state.bankFilter = 'unverified'; }; });
  }

  // ───────── Courses ─────────

  /** The Courses page: one card per course (picture, short description, numbers, join code, buttons). */
  function courseCards(list) {
    if (!list.length) return '<div class="empty">No courses here.</div>';
    const stat = (n, label, extra) => `<div class="mc-stat"><b>${n}</b><span>${label}</span>${extra || ''}</div>`;
    return `<div class="mcourses">${list.map((c) => {
      const tag = c.archived ? '<span class="tag grey">Archived</span>' : !c.listed ? '<span class="tag grey" title="Not shown under Browse courses; students join with the code">Code only</span>'
        : c.joinMode === 'open' ? '<span class="tag ok" title="Students join from Browse courses without asking">Open to all</span>' : '<span class="tag grey" title="Students without the code ask to join and you approve them">Ask to join</span>';
      return `<article class="mcourse${c.archived ? ' is-archived' : ''}">
        ${App.courseCover(c)}
        <div class="mc-body">
          <div class="mc-title"><h3>${esc(c.name)}</h3>${tag}</div>
          ${c.description ? `<p class="mc-desc">${esc(c.description)}</p><button type="button" class="read-more mc-more" hidden>Read more</button>` : '<p class="mc-desc muted">No description yet. Add one with Edit: students see it under Browse courses.</p>'}
          <div class="mc-stats">
            ${stat(c.questions, c.questions === 1 ? 'question' : 'questions', c.questions ? `<em class="${c.ready < c.questions ? 'warn' : ''}">${c.ready === c.questions ? 'all ready' : c.ready + ' ready'}</em>` : '')}
            ${stat(c.students, c.students === 1 ? 'student' : 'students', c.requests ? `<em class="warn">+${c.requests} asking</em>` : '')}
            ${stat(c.quizzes, c.quizzes === 1 ? 'quiz' : 'quizzes')}
          </div>
          <div class="mc-code"><span class="small muted">Join code</span><span class="code-box">${esc(c.joinCode)}</span><button class="btn small" data-link="${c.id}">Copy join link</button></div>
          <div class="mc-actions"><button class="btn small" data-students="${c.id}">Students</button><button class="btn small" data-edit="${c.id}">Edit</button></div>
        </div></article>`;
    }).join('')}</div>`;
  }

  async function showCourses() {
    const [list, rq] = await Promise.all([courses(), api('/master/join-requests')]);
    const pending = rq.requests.filter((r) => r.status === 'pending');
    const decided = rq.requests.filter((r) => r.status !== 'pending');
    const key = (r) => r.courseId + '|' + r.userId;
    const reqRow = (r) => `<tr><td><input type="checkbox" data-pick="${esc(key(r))}" aria-label="Choose ${esc(r.name)}"></td>
      <td><div class="user-cell">${App.avatarHtml(r, 30)}<div><b>${esc(r.name)}</b>${r.nickname ? ` <span class="small muted">“${esc(r.nickname)}”</span>` : ''}
        <div class="small muted">${esc(r.email)}${r.studentNo ? ' · ' + esc(r.studentNo) : ''}${r.school ? ' · ' + esc(r.school) : ''}</div></div></div></td>
      <td><b>${esc(r.course)}</b>${r.message ? `<div class="small pre">“${esc(r.message)}”</div>` : ''}</td><td class="nowrap small">${esc(fmtDate(r.createdAt))}</td>
      <td class="nowrap"><button class="btn small primary" data-req="approve" data-k="${esc(key(r))}">Approve</button> <button class="btn small" data-req="decline" data-k="${esc(key(r))}">Decline</button></td></tr>`;
    const requestsPanel = pending.length ? `<div class="panel" id="joinRequests"><div class="hd"><h2>Asking to join <span class="badge">${pending.length}</span></h2>
        <div class="row"><button class="btn small" id="rqPickAll">Choose all</button><button class="btn small primary" id="rqApprove" disabled>Approve chosen</button><button class="btn small" id="rqDecline" disabled>Decline chosen</button></div></div>
      <div class="tablewrap"><table class="list req-list"><thead><tr><th></th><th>Student</th><th>Course</th><th>Asked</th><th></th></tr></thead><tbody>${pending.map(reqRow).join('')}</tbody></table></div></div>` : '';
    const decidedPanel = decided.length ? `<details class="panel" style="padding:0"><summary class="small" style="cursor:pointer;padding:10px 14px">Recently approved or declined (${decided.length})</summary>
      <div class="tablewrap"><table class="list"><tbody>${decided.map((r) => `<tr><td>${esc(r.name)} <span class="small muted">${esc(r.email)}</span></td><td>${esc(r.course)}</td>
        <td>${r.status === 'approved' ? '<span class="tag ok">Approved</span>' : '<span class="tag grey">Declined</span>'}</td><td class="small muted nowrap">${esc(fmtDate(r.decidedAt))}${r.decidedBy ? ' by ' + esc(r.decidedBy) : ''}</td></tr>`).join('')}</tbody></table></div></details>` : '';
    main().innerHTML = requestsPanel + `<div class="panel"><div class="hd"><h2>Courses</h2><button class="btn primary" id="newCourse">+ New course</button></div>
      ${list.length ? courseCards(list.filter((c) => !c.archived)) + (list.some((c) => c.archived) ? `<details class="archived-courses"><summary>Archived courses (${list.filter((c) => c.archived).length}): hidden from students</summary>${courseCards(list.filter((c) => c.archived))}</details>` : '')
        : '<div class="empty">No courses yet. Make one for each subject, e.g. Private International Law, Commercial Law 2, Election Law.</div>'}</div>` + decidedPanel;
    $('#newCourse').onclick = () => editCourse(null);
    const decide = async (action, keys) => {
      if (!keys.length) return;
      const items = keys.map((k) => { const [courseId, userId] = k.split('|'); return { courseId, userId }; });
      try {
        const r = await api('/master/join-requests', { action, items });
        toast(`${r.done} request${r.done === 1 ? '' : 's'} ${action === 'approve' ? 'approved: they can now take the course quizzes' : 'declined'}`);
      } catch (e) { toast(e.message, true); }
      showCourses(); badges();
    };
    const picked = () => $$('[data-pick]:checked').map((x) => x.dataset.pick);
    const syncPick = () => { const n = picked().length; if ($('#rqApprove')) { $('#rqApprove').disabled = $('#rqDecline').disabled = !n; $('#rqApprove').textContent = n ? `Approve ${n}` : 'Approve chosen'; $('#rqDecline').textContent = n ? `Decline ${n}` : 'Decline chosen'; } };
    $$('[data-pick]').forEach((x) => { x.onchange = syncPick; });
    $$('[data-req]').forEach((b) => { b.onclick = () => decide(b.dataset.req, [b.dataset.k]); });
    if ($('#rqPickAll')) {
      $('#rqPickAll').onclick = () => { const all = $$('[data-pick]'); const on = !all.every((x) => x.checked); all.forEach((x) => { x.checked = on; }); syncPick(); };
      $('#rqApprove').onclick = () => decide('approve', picked());
      $('#rqDecline').onclick = async () => { if (await confirmBox('Decline requests', `Decline ${picked().length} request(s)? The students can ask again later.`, 'Decline', true)) decide('decline', picked()); };
    }
    // long descriptions: 3 lines, with Read more / Show less
    const fitDescs = () => $$('.mcourse').forEach((card) => {
      const d = $('.mc-desc', card), b = $('.mc-more', card);
      if (!b) return;
      if (!d.classList.contains('open')) b.hidden = d.scrollHeight <= d.clientHeight + 2;
      b.onclick = () => { const open = d.classList.toggle('open'); b.textContent = open ? 'Show less' : 'Read more'; };
    });
    fitDescs();
    $$('.archived-courses').forEach((x) => x.addEventListener('toggle', fitDescs));
    $$('[data-edit]').forEach((b) => { b.onclick = () => editCourse(list.find((c) => c.id === b.dataset.edit)); });
    $$('[data-link]').forEach((b) => { b.onclick = () => copyText(location.origin + '/?join=' + list.find((c) => c.id === b.dataset.link).joinCode); });
    $$('[data-students]').forEach((b) => { b.onclick = () => courseStudents(list.find((c) => c.id === b.dataset.students)); });
  }

  function editCourse(c) {
    dialog(c ? 'Edit course' : 'New course', `
      <div class="field"><label for="cName">Name</label><input type="text" id="cName" value="${esc(c ? c.name : '')}" placeholder="e.g. Private International Law"></div>
      <div class="field"><label>Course picture (optional)</label>
        <div class="cover-edit"><div id="cImgPrev">${App.courseCover(c || { name: '' })}</div>
          <div><div class="row"><button type="button" class="btn small" id="cImgPick">${c && c.imageUrl ? 'Change picture' : 'Add a picture'}</button>
            <button type="button" class="btn small" id="cImgDrop"${c && c.imageUrl ? '' : ' hidden'}>Remove picture</button></div>
            <div class="hint">Shown on the course card students see. A wide picture works best; it is cut to 16:9.</div></div></div>
        <input type="file" id="cImgFile" accept="image/*" hidden></div>
      <div class="field"><label for="cDesc">Description (optional)</label><textarea id="cDesc">${esc(c ? c.description : '')}</textarea><div class="hint">Students see this under Browse courses.</div></div>
      <label class="check"><input type="checkbox" id="cListed"${!c || c.listed ? ' checked' : ''}> Show under <b>Browse courses</b> so students can find it</label>
      <div class="field" id="cModeBox" style="margin-top:8px"><label for="cMode">Students without the join code</label><select id="cMode">
        <option value="request"${!c || c.joinMode !== 'open' ? ' selected' : ''}>Ask to join, and you approve them</option>
        <option value="open"${c && c.joinMode === 'open' ? ' selected' : ''}>Join right away, no approval</option></select>
        <div class="hint">The join code always works, whatever you choose here.</div></div>
      ${c ? `<div class="field"><label>Join code</label><span class="code-box">${esc(c.joinCode)}</span> <button type="button" class="btn small" id="cNewCode">Make a new code</button>
        <div class="hint">A new code stops the old one from working. Students already in the course stay in.</div></div>
        <label class="check"><input type="checkbox" id="cArch"${c.archived ? ' checked' : ''}> Archived (hidden from students)</label>` : ''}`, {
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async (ov) => {
        const r = await api('/master/courses', { id: c && c.id, name: $('#cName', ov).value, description: $('#cDesc', ov).value, archived: c ? $('#cArch', ov).checked : false,
          listed: $('#cListed', ov).checked, joinMode: $('#cMode', ov).value });
        // the picture is saved with the course (a new course needs its id first)
        if (ov.__img === 'remove') await api('/master/courses/' + r.id + '/image', { remove: true });
        else if (ov.__img) {
          try { await api('/master/courses/' + r.id + '/image', { image: ov.__img }); }
          catch (e) { toast('Course saved, but the picture was not: ' + e.message, true); showCourses(); return; }
        }
        toast('Course saved'); showCourses();
      } }],
    });
    const ovc = $('#cImgPick').closest('.overlay') || document;
    const showImg = (url) => {
      $('#cImgPrev').innerHTML = App.courseCover({ name: $('#cName').value, imageUrl: url });
      $('#cImgPick').textContent = url ? 'Change picture' : 'Add a picture';
      $('#cImgDrop').hidden = !url;
    };
    $('#cImgPick').onclick = () => $('#cImgFile').click();
    $('#cImgFile').onchange = async () => {
      const f = $('#cImgFile').files[0]; $('#cImgFile').value = '';
      if (!f) return;
      try { ovc.__img = await App.shrinkImage(f, 960, 540); showImg(ovc.__img); } catch (e) { toast(e.message, true); }
    };
    $('#cImgDrop').onclick = () => { ovc.__img = c && c.imageUrl ? 'remove' : null; showImg(''); };
    $('#cName').addEventListener('input', () => { if (!$('#cImgPrev img')) showImg(''); });
    const syncMode = () => { $('#cModeBox').hidden = !$('#cListed').checked; };
    $('#cListed').onchange = syncMode; syncMode();
    if (c) $('#cNewCode').onclick = async () => { if (await confirmBox('New join code', 'The current code will stop working. Continue?', 'Make new code')) { await api('/master/courses/' + c.id + '/new-code', {}); toast('New code made'); $$('.overlay').forEach((o) => o.remove()); showCourses(); } };
  }

  async function courseStudents(c) {
    const r = await api('/master/courses/' + c.id + '/students');
    const d = dialog('Students in ' + c.name, r.students.length ? `<table class="list"><thead><tr><th>Name</th><th>Email</th><th>Joined</th><th></th></tr></thead><tbody>
      ${r.students.map((s) => `<tr><td>${esc(s.name)}${s.student_no ? ' <span class="small muted">' + esc(s.student_no) + '</span>' : ''}</td><td>${esc(s.email)}</td><td class="nowrap small">${esc(fmtDate(s.created_at))}</td>
        <td><button class="btn small danger" data-rm="${s.id}">Remove</button></td></tr>`).join('')}</tbody></table>`
      : `<div class="empty">No students yet. Give them the join code <b>${esc(c.joinCode)}</b>.</div>`, { wide: true });
    $$('[data-rm]', d.el).forEach((b) => { b.onclick = async () => { await api('/master/courses/' + c.id + '/remove-student', { userId: b.dataset.rm }); b.closest('tr').remove(); toast('Removed from the course'); }; });
  }

  // ───────── Question bank ─────────

  let bank = [];
  async function showBank() {
    const list = await courses();
    if (!list.length) { main().innerHTML = '<div class="panel"><div class="bd empty">Make a <a href="#courses">course</a> first.</div></div>'; return; }
    if (!list.some((c) => c.id === state.courseId)) state.courseId = list[0].id;
    state.courseList = list;
    bank = (await api('/master/courses/' + state.courseId + '/questions')).questions;
    const active = bank.filter((q) => !q.archived);
    const noRubric = active.filter((q) => q.rubricStatus === 'none');
    const drafts = active.filter((q) => q.rubricStatus === 'draft' && q.rubric);
    const unverified = active.filter((q) => rubricState(q) === 'unverified');
    const topics = [...new Set(active.map((q) => q.topic).filter(Boolean))].sort();
    main().innerHTML = `<div class="panel"><div class="hd"><div class="row"><h2>Question bank</h2><select id="bCourse" style="width:auto">${courseOptions(list, state.courseId)}</select></div>
      <div class="row"><button class="btn" id="bImport">Upload CSV</button><a class="btn" href="/api/master/courses/${state.courseId}/questions.csv">Download CSV</a><button class="btn primary" id="bAdd">+ Add question</button></div></div>
      <div class="bd">
        <div class="row" style="margin-bottom:10px">
          <span class="muted">${active.length} question${active.length === 1 ? '' : 's'} · ${active.length - noRubric.length - drafts.length} ready</span>
          ${noRubric.length ? `<button class="btn small primary" id="bGen">Make rubrics with AI for ${noRubric.length} question${noRubric.length === 1 ? '' : 's'}</button>` : ''}
          ${drafts.length ? `<button class="btn small" id="bApproveAll">Approve all ${drafts.length} rubric${drafts.length === 1 ? '' : 's'}</button>` : ''}
          ${unverified.length ? `<span class="small muted">${unverified.length} to verify later</span>` : ''}
          <button class="btn small" id="bMove" title="Move the questions in the list below to another course">Move to another course</button>
          <button class="btn small" id="bRubDown" title="The rubrics of the questions in the list below (after the filters) in one spreadsheet, to edit and upload again">Download rubrics</button>
          <button class="btn small" id="bRubUp" title="Upload the rubrics spreadsheet after editing it">Upload rubrics</button>
          <select id="bState" style="width:auto;margin-left:auto"><option value="">All rubrics</option><option value="none">No rubric</option><option value="draft">Check rubric</option>
            <option value="unverified">Verify later</option><option value="verified">Verified</option></select>
          <select id="bAdded" style="width:auto" title="When the question was added"><option value="">Any date</option><option value="1">Added today</option><option value="7">Added in the last 7 days</option><option value="30">Added in the last 30 days</option></select>
          <select id="bTopic" style="width:auto"><option value="">All topics</option>${topics.map((t) => `<option>${esc(t)}</option>`).join('')}</select>
          <input type="search" id="bSearch" placeholder="Search" style="max-width:200px">
        </div>
        <div id="bProgress" hidden><div class="progress"><i style="width:0"></i></div><div class="row" style="gap:10px"><span class="small muted" id="bProgressText"></span><button class="btn small" id="bGenStop" hidden>Stop</button></div></div>
      </div>
      <div class="tablewrap"><table class="list"><thead><tr><th>ID</th><th>Topic</th><th>Question</th><th>Points</th><th>Rubric</th><th></th></tr></thead><tbody id="bRows"></tbody></table></div></div>`;
    let shown = [];
    const draw = () => {
      const t = $('#bTopic').value, s = $('#bSearch').value.trim().toLowerCase(), st = $('#bState').value, days = Number($('#bAdded').value);
      const since = days ? (days === 1 ? new Date(new Date().setHours(0, 0, 0, 0)) : new Date(Date.now() - days * 86400000)) : null;
      const rows = shown = bank.filter((q) => (!t || q.topic === t) && (!st || (!q.archived && rubricState(q) === st)) && (!since || new Date(q.createdAt) >= since)
        && (!s || (q.qcode + ' ' + q.question + ' ' + q.topic).toLowerCase().includes(s)));
      const forCsv = rows.filter((q) => !q.archived);
      $('#bRubDown').textContent = forCsv.length < active.length ? `Download rubrics (${forCsv.length})` : 'Download rubrics';
      $('#bRubDown').disabled = !forCsv.length;
      $('#bRows').innerHTML = rows.length ? rows.map((q) => `<tr${q.archived ? ' style="opacity:.5"' : ''}><td class="nowrap"><b>${esc(q.qcode)}</b></td><td>${esc(q.topic)}</td>
        <td><div class="clamp">${esc(q.question)}</div></td><td class="num">${pts(q.points)}</td><td>${q.archived ? '<span class="tag grey">Archived</span>' : rubricTag(q.rubricStatus, q.rubricVerified)}</td>
        <td><button class="btn small" data-q="${q.id}">Open</button></td></tr>`).join('') : '<tr><td colspan="6" class="empty">No questions yet. Drag a CSV file onto this page, or use Upload CSV or + Add question. <a href="/assets/sample-questions.csv" download="sample-questions.csv">Download a sample CSV</a> to see the format.</td></tr>';
      $$('[data-q]').forEach((b) => { b.onclick = () => editQuestion(bank.find((q) => q.id === b.dataset.q)); });
    };
    draw();
    if (state.bankFilter) { $('#bState').value = state.bankFilter; state.bankFilter = ''; draw(); }
    $('#bTopic').onchange = draw; $('#bSearch').oninput = draw; $('#bState').onchange = draw; $('#bAdded').onchange = draw;
    // Download rubrics: only the questions in the list (all of them when no filter is on)
    $('#bRubDown').onclick = async () => {
      const ids = shown.filter((q) => !q.archived).map((q) => q.id);
      const all = ids.length === active.length;
      try {
        const res = await fetch('/api/master/courses/' + state.courseId + '/rubrics.csv', { method: all ? 'GET' : 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: all ? undefined : JSON.stringify({ ids }) });
        if (!res.ok) throw new Error('The download did not work. Reload the page and try again.');
        const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = m ? m[1] : 'rubrics.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        toast(`Rubrics of ${ids.length} question${ids.length === 1 ? '' : 's'} downloaded`);
      } catch (e) { toast(e.message, true); }
    };
    $('#bMove').onclick = () => moveQuestions(shown.filter((q) => !q.archived), list);
    if ($('#bApproveAll')) $('#bApproveAll').onclick = async () => {
      if (!(await confirmBox('Approve all rubrics', `Approve the ${drafts.length} rubric${drafts.length === 1 ? '' : 's'} waiting to be checked? These questions can then be drawn in quizzes right away. Each one is marked “Verify later” until you open it, tick “Verified” and press Save. Use the “Verify later” filter to find them.`, 'Approve all'))) return;
      const r = await api('/master/courses/' + state.courseId + '/rubrics/approve-all', {});
      toast(`${r.approved} rubric${r.approved === 1 ? '' : 's'} approved. Verify them when you can.`); showBank();
    };
    $('#bCourse').onchange = () => { state.courseId = $('#bCourse').value; localStorage.setItem('lr-course', state.courseId); showBank(); };
    $('#bAdd').onclick = () => editQuestion(null);
    $('#bImport').onclick = () => importCsv();
    $('#bRubUp').onclick = () => importRubrics();
    if ($('#bGen')) $('#bGen').onclick = () => generateAll(noRubric);
  }

  /** Moves the questions shown in the bank (after search and filters) to another course. */
  function moveQuestions(qs, list) {
    const others = list.filter((c) => c.id !== state.courseId && !c.archived);
    if (!qs.length) { toast('No questions in the list to move.', true); return; }
    if (!others.length) { toast('Make the other course first (Courses → + New course).', true); return; }
    const here = list.find((c) => c.id === state.courseId);
    const filtered = qs.length < bank.filter((q) => !q.archived).length;
    dialog('Move questions to another course', `
      <p style="margin-top:0">Move <b>${qs.length} question${qs.length === 1 ? '' : 's'}</b> from <b>${esc(here ? here.name : '')}</b> ${filtered ? '(the ones in the list now)' : '(<b>all</b> of them)'} to:</p>
      <div class="field"><select id="mvTo">${others.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
      ${filtered ? '' : '<div class="note warn">To move only some, close this box, then use the search box or the topic list first. Example: search <b>PIL-</b> to list only questions whose ID starts with PIL-.</div>'}
      <div class="small muted" style="margin-top:8px">Rubrics move with them. Questions already used in a quiz someone took stay here.</div>
      <div class="small" style="margin-top:8px;max-height:140px;overflow:auto">${qs.slice(0, 200).map((q) => `<span class="tag grey" style="margin:0 4px 4px 0">${esc(q.qcode)}</span>`).join('')}${qs.length > 200 ? ' …' : ''}</div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Move', primary: true, onClick: async (ov) => {
        const to = $('#mvTo', ov).value;
        const r = await api('/master/questions/move', { ids: qs.map((q) => q.id), courseId: to });
        const name = (list.find((c) => c.id === to) || {}).name;
        const notes = [];
        if (r.used) notes.push(r.used + ' stayed because they were used in a quiz');
        if (r.clash) notes.push(r.clash + ' stayed because ' + name + ' already has a question with the same ID');
        toast(`${r.moved} question${r.moved === 1 ? '' : 's'} moved to ${name}${notes.length ? '. ' + notes.join('; ') + '.' : ''}`, notes.length > 0);
        showBank();
      } }],
    });
  }

  async function generateAll(list) {
    $('#bGen').disabled = true;
    $('#bProgress').hidden = false;
    let done = 0, failed = 0, streak = 0, lastErr = '', stopped = false, waits = 0;
    const stop = $('#bGenStop');
    stop.hidden = false; stop.disabled = false;
    stop.onclick = () => { stopped = true; stop.disabled = true; $('#bProgressText').textContent = 'Stopping…'; };
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    for (const q of list) {
      if (stopped) break;
      for (;;) { // the same question again after a wait, when every AI service is at its limit
        $('#bProgressText').textContent = `Making rubric ${done + failed + 1} of ${list.length}: ${q.qcode}…`;
        try { await api('/master/questions/' + q.id + '/rubric/generate', {}); done++; streak = 0; waits = 0; break; } catch (e) {
          if (e.code === 'AI_RESTING' && waits < 12 && !stopped) { // free limits refill: wait instead of failing the rest
            waits++;
            for (let s = (e.data && e.data.waitSeconds) || 60; s > 0 && !stopped; s--) {
              $('#bProgressText').textContent = `${done} made so far. The free AI services are at their limit: trying again in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (you can leave this page open, or press Stop)`;
              await sleep(1000);
            }
            if (!stopped) continue;
          }
          failed++; streak++; lastErr = e.message; break;
        }
      }
      $('#bProgress .progress i').style.width = Math.round(((done + failed) / list.length) * 100) + '%';
      if (streak >= 3 && !done) break; // the AI isn't answering at all: stop instead of failing every question
    }
    stop.hidden = true;
    const left = list.length - done - failed;
    if (!done && failed) {
      dialog('The AI could not make the rubrics', `<p>None of the AI services answered, so no rubric was made. Open <a href="#ai">AI grading</a> and press <b>Test</b> next to each service to see which one works.</p>
        <details><summary class="small" style="cursor:pointer">What the services said</summary><div class="small pre" style="margin-top:6px">${esc(lastErr)}</div></details>`);
    } else toast(`${done} rubric${done === 1 ? '' : 's'} made${failed ? ', ' + failed + ' failed' : ''}${left ? ', ' + left + ' not started (stopped)' : ''}${failed || left ? ' (press the button again to do the rest)' : ''}. Check and approve each one.`, failed > 0);
    showBank();
  }

  function importCsv(firstFile) {
    const d = dialog('Upload questions (CSV)', `
      <div class="note info" style="margin:0 0 12px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <span><b>New to this?</b> Download the sample, open it in Excel or Google Sheets, replace the examples with your questions, and save it as CSV.</span>
        <a class="btn small" href="/assets/sample-questions.csv" download="sample-questions.csv">Download sample CSV</a></div>
      <p style="margin-top:0">Save your spreadsheet as <b>CSV UTF-8</b> with these columns in the first row:</p>
      <table class="list" style="margin-bottom:12px"><thead><tr><th>Column</th><th>What to put</th></tr></thead><tbody>
        <tr><td><b>QuestionID</b></td><td>Your own ID, e.g. PIL-001 (optional; uploading the same ID again updates that question)</td></tr>
        <tr><td><b>Topic</b></td><td>Sub-topic, e.g. Conflict of laws, Contracts (optional; quizzes can draw per topic)</td></tr>
        <tr><td><b>Question</b></td><td>The essay question</td></tr>
        <tr><td><b>GuidedAnswer</b></td><td>The guided / suggested answer the AI grades against</td></tr>
        <tr><td><b>Points</b></td><td>Points for this question (default 10)</td></tr></tbody></table>
      <div class="field"><label for="csvCourse">Add the questions to this course</label>
        <select id="csvCourse">${courseOptions(state.courseList || [], state.courseId)}</select>
        <div class="hint">Check this before you add: each course has its own questions.</div></div>
      <label class="dropzone" id="csvDrop">
        <input type="file" id="csvFile" accept=".csv,text/csv">
        <span class="dz-icon" aria-hidden="true"></span>
        <b id="csvDropText">Drag your CSV file here</b>
        <span class="small muted" id="csvDropHint">or click to choose it from your computer</span>
      </label>
      <div id="csvPreview" style="margin-top:12px"></div>`, {
      wide: true,
      buttons: [{ label: 'Cancel' }, { label: 'Add to the bank', primary: true, id: 'csvSave', onClick: async (ov) => {
        if (!ov.__csv) throw new Error('Choose a CSV file first.');
        const to = $('#csvCourse', ov).value;
        const r = await api('/master/courses/' + to + '/import', { csv: ov.__csv, save: true });
        const name = ((state.courseList || []).find((c) => c.id === to) || {}).name || '';
        state.courseId = to; localStorage.setItem('lr-course', to);
        toast(`${r.added} added, ${r.updated} updated${r.skipped ? ', ' + r.skipped + ' skipped' : ''} in ${name}`); showBank();
      } }],
    });
    const zone = $('#csvDrop', d.el);
    $('#csvCourse', d.el).onchange = () => { if (d.el.__file) load(d.el.__file); }; // preview again: "Update" vs "New" depends on the course
    const load = async (f) => {
      if (!f) return;
      d.el.__file = f;
      zone.classList.add('has-file');
      $('#csvDropText', d.el).textContent = f.name;
      $('#csvDropHint', d.el).textContent = 'Drop another file here, or click, to choose a different one';
      if (/\.(xlsx?|ods|numbers)$/i.test(f.name)) {
        d.el.__csv = null;
        $('#csvPreview', d.el).innerHTML = '<div class="note bad">That is a spreadsheet file, not a CSV. In Excel choose <b>File → Save As</b> and pick <b>CSV UTF-8 (Comma delimited)</b>, then drop that file here. (Google Sheets: File → Download → Comma-separated values.)</div>';
        return;
      }
      const text = await f.text();
      try {
        const r = await api('/master/courses/' + $('#csvCourse', d.el).value + '/import', { csv: text });
        d.el.__csv = text;
        $('#csvPreview', d.el).innerHTML = `<div class="note ${r.good === r.preview.length ? 'ok' : 'warn'}">${r.good} of ${r.preview.length} questions are ready to add.</div>
          <div class="tablewrap" style="max-height:300px;overflow:auto;margin-top:8px"><table class="list"><thead><tr><th>Row</th><th>ID</th><th>Topic</th><th>Question</th><th>Points</th><th></th></tr></thead><tbody>
          ${r.preview.map((i) => `<tr><td>${i.row}</td><td>${esc(i.qcode) || '<span class="muted">new</span>'}</td><td>${esc(i.topic)}</td><td><div class="clamp">${esc(i.question)}</div></td><td>${esc(i.points)}</td>
            <td>${i.problems.length ? `<span class="tag bad">${esc(i.problems.join('; '))}</span>` : i.update ? '<span class="tag">Update</span>' : '<span class="tag ok">New</span>'}</td></tr>`).join('')}</tbody></table></div>`;
      } catch (err) { d.el.__csv = null; $('#csvPreview', d.el).innerHTML = `<div class="note bad">${esc(err.message)}</div>`; }
    };
    $('#csvFile', d.el).onchange = (e) => load(e.target.files[0]);
    ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('over'); }));
    ['dragleave', 'dragend'].forEach((ev) => zone.addEventListener(ev, () => zone.classList.remove('over')));
    zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); load(e.dataTransfer.files[0]); });
    if (firstFile) load(firstFile);
  }

  /** Upload the rubrics spreadsheet (from "Download rubrics", edited in Excel): preview, then save only the changed ones. */
  function importRubrics(firstFile) {
    const name = ((state.courseList || []).find((c) => c.id === state.courseId) || {}).name || 'this course';
    const d = dialog('Upload rubrics (CSV)', `
      <ol style="margin:0 0 12px;padding-left:20px">
        <li>Click <b>Download rubrics</b> on the Question bank page: the rubrics of the questions in the list (use the filters, e.g. <b>Added today</b> or <b>No rubric</b>, to get only those), one row per key point.</li>
        <li>Edit it in Excel or Google Sheets: change the key points and weights, add rows for new key points, delete rows to remove them.</li>
        <li>Save it as <b>CSV UTF-8</b> and drop it here. Only the rubrics you changed are updated; questions not in the file stay as they are.</li></ol>
      <table class="list" style="margin-bottom:12px"><thead><tr><th>Column</th><th>What to put</th></tr></thead><tbody>
        <tr><td><b>QuestionID</b></td><td>Which question the row belongs to (don't change it)</td></tr>
        <tr><td><b>Part</b></td><td>Answer, Legal basis, Application or Conclusion</td></tr>
        <tr><td><b>KeyPoint</b></td><td>What the student must say</td></tr>
        <tr><td><b>Weight</b></td><td>How much it counts (usually all the weights of a question add up to 100)</td></tr>
        <tr><td><b>Conclusion, Alternatives, Notes</b></td><td>On the first row of each question. Separate alternative answers with a straight line ( <b>|</b> )</td></tr>
        <tr><td class="muted">Topic, Question, Status</td><td class="muted">Only to help you read the file; they are not changed by uploading</td></tr></tbody></table>
      <label class="dropzone" id="rbDrop">
        <input type="file" id="rbFile" accept=".csv,text/csv">
        <span class="dz-icon" aria-hidden="true"></span>
        <b id="rbDropText">Drag your rubrics CSV here</b>
        <span class="small muted" id="rbDropHint">or click to choose it from your computer</span>
      </label>
      <div id="rbPreview" style="margin-top:12px"></div>
      <label class="check" style="margin-top:10px"><input type="checkbox" id="rbApprove" checked> Approve the changed rubrics (used in quizzes right away, marked “Verify later”)</label>`, {
      wide: true,
      buttons: [{ label: 'Cancel' }, { label: 'Save the changes', primary: true, id: 'rbSave', onClick: async (ov) => {
        if (!ov.__csv) throw new Error('Choose the rubrics CSV first.');
        const r = await api('/master/courses/' + state.courseId + '/rubrics/import', { csv: ov.__csv, save: true, approve: $('#rbApprove', ov).checked });
        toast(`${r.saved} rubric${r.saved === 1 ? '' : 's'} updated${r.same ? ', ' + r.same + ' unchanged' : ''}${r.problems ? ', ' + r.problems + ' skipped (problems)' : ''}`, r.problems > 0); showBank();
      } }],
    });
    const zone = $('#rbDrop', d.el);
    const stateTag = (i) => (i.state === 'changed' ? '<span class="tag warn">Changed</span>' : i.state === 'new' ? '<span class="tag ok">New rubric</span>'
      : i.state === 'same' ? '<span class="tag grey">No change</span>' : i.state === 'empty' ? '<span class="tag grey">No key points: skipped</span>'
      : `<span class="tag bad">${esc(i.problems.join('; '))}</span>`);
    const load = async (f) => {
      if (!f) return;
      zone.classList.add('has-file');
      $('#rbDropText', d.el).textContent = f.name;
      $('#rbDropHint', d.el).textContent = 'Drop another file here, or click, to choose a different one';
      if (/\.(xlsx?|ods|numbers)$/i.test(f.name)) {
        d.el.__csv = null;
        $('#rbPreview', d.el).innerHTML = '<div class="note bad">That is a spreadsheet file, not a CSV. In Excel choose <b>File → Save As</b> and pick <b>CSV UTF-8 (Comma delimited)</b>, then drop that file here. (Google Sheets: File → Download → Comma-separated values.)</div>';
        return;
      }
      const text = await f.text();
      try {
        const r = await api('/master/courses/' + state.courseId + '/rubrics/import', { csv: text });
        d.el.__csv = text;
        const bad = r.preview.filter((i) => i.state === 'problem').length;
        $('#rbPreview', d.el).innerHTML = `<div class="note ${bad ? 'warn' : r.changes ? 'ok' : 'info'}">${r.changes ? `${r.changes} rubric${r.changes === 1 ? '' : 's'} will be updated.` : 'Nothing changed in this file.'}${bad ? ` ${bad} with problems will be skipped: fix them in the file and upload it again.` : ''}</div>
          <div class="tablewrap" style="max-height:300px;overflow:auto;margin-top:8px"><table class="list"><thead><tr><th>ID</th><th>Question</th><th>Key points</th><th>Weights total</th><th></th></tr></thead><tbody>
          ${r.preview.map((i) => `<tr><td class="nowrap"><b>${esc(i.qcode)}</b></td><td><div class="clamp">${esc(i.question)}</div></td><td class="num">${i.points}</td>
            <td class="num">${i.total === undefined ? '' : i.total}${i.total !== undefined && i.total !== 100 ? ' <span class="small muted">(not 100)</span>' : ''}</td><td>${stateTag(i)}</td></tr>`).join('')}</tbody></table></div>`;
        $('#rbSave', d.el).textContent = r.changes ? `Save ${r.changes} rubric${r.changes === 1 ? '' : 's'}` : 'Save the changes';
      } catch (err) { d.el.__csv = null; $('#rbPreview', d.el).innerHTML = `<div class="note bad">${esc(err.message)}</div>`; }
    };
    $('#rbFile', d.el).onchange = (e) => load(e.target.files[0]);
    ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('over'); }));
    ['dragleave', 'dragend'].forEach((ev) => zone.addEventListener(ev, () => zone.classList.remove('over')));
    zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); load(e.dataTransfer.files[0]); });
    if (firstFile) load(firstFile);
  }

  // Dropping a CSV anywhere on the Question bank page opens the upload box with it
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  const onBank = () => (location.hash || '#home') === '#bank' && !document.querySelector('.overlay');
  document.addEventListener('dragover', (e) => { if (hasFiles(e) && onBank()) { e.preventDefault(); document.body.classList.add('drop-page'); } });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop-page'); });
  document.addEventListener('drop', (e) => {
    document.body.classList.remove('drop-page');
    if (!hasFiles(e)) return;
    e.preventDefault(); // never let the browser open a dropped file in place of the site
    const f = e.dataTransfer.files[0];
    if (!onBank() || !f) return;
    // a rubrics file (it has a KeyPoint column) opens the rubrics upload instead
    f.slice(0, 400).text().then((t) => (/key\s*point/i.test(t.split(/\r?\n/)[0]) ? importRubrics(f) : importCsv(f))).catch(() => importCsv(f));
  });

  function rubricRow(k) {
    return `<div class="rubric-row"><select class="rk-part">${Object.entries(PART_NAMES).map(([v, n]) => `<option value="${v}"${k.part === v ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <textarea class="rk-point" style="min-height:52px" placeholder="What the student must say">${esc(k.point)}</textarea>
      <input type="number" class="rk-weight" min="0" max="100" value="${esc(k.weight)}" title="Weight">
      <button type="button" class="btn small danger rk-del" title="Remove">✕</button></div>`;
  }

  function editQuestion(q) {
    const r = (q && q.rubric) || { conclusion: '', key_points: [], alternatives: [], notes: '' };
    const d = dialog(q ? 'Question ' + q.qcode : 'New question', `
      <div class="grid3"><div class="field"><label for="qCode">Question ID</label><input type="text" id="qCode" value="${esc(q ? q.qcode : '')}" placeholder="automatic"></div>
        <div class="field"><label for="qTopic">Topic</label><input type="text" id="qTopic" value="${esc(q ? q.topic : '')}" list="topicList"></div>
        <div class="field"><label for="qPoints">Points</label><input type="number" id="qPoints" min="0.5" step="0.5" value="${esc(q ? q.points : 10)}"></div></div>
      <datalist id="topicList">${[...new Set(bank.map((x) => x.topic).filter(Boolean))].map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
      <div class="field"><label for="qText">Question</label><textarea id="qText" style="min-height:120px">${esc(q ? q.question : '')}</textarea></div>
      <div class="field"><label for="qGuided">Guided answer</label><textarea id="qGuided" style="min-height:140px">${esc(q ? q.guidedAnswer : '')}</textarea>
        <div class="hint">The AI grades only against this answer and the rubric below.</div></div>
      ${q ? `<h3 class="settings-h">Rubric ${rubricTag(q.rubricStatus, q.rubricVerified)} ${q.rubricModel ? `<span class="small muted" style="font-weight:400">drafted by ${esc(q.rubricModel)}</span>` : ''}</h3>
      <div class="row" style="margin-bottom:8px"><button type="button" class="btn small" id="rGen">${q.rubric ? 'Redo with AI' : 'Make rubric with AI'}</button>
        <span class="small muted">Key points with weights. Each answer's score = points × (weights earned ÷ all weights). Full credit = whole weight, partial = half.</span></div>
      <div class="field"><label for="rConcl">Correct conclusion</label><input type="text" id="rConcl" value="${esc(r.conclusion)}"></div>
      <label>Key points <span class="muted" id="rTotal"></span></label><div id="rRows">${r.key_points.map(rubricRow).join('')}</div>
      <button type="button" class="btn small" id="rAdd">+ Key point</button>
      <div class="field" style="margin-top:12px"><label for="rAlt">Accepted alternative answers (one per line)</label><textarea id="rAlt" style="min-height:52px">${esc((r.alternatives || []).join('\n'))}</textarea></div>
      <div class="field"><label for="rNotes">Notes for the AI grader (optional)</label><textarea id="rNotes" style="min-height:52px">${esc(r.notes || '')}</textarea></div>
      <details style="margin-top:6px"><summary style="cursor:pointer;font-weight:600">Try the rubric on a sample answer</summary>
        <textarea id="tAnswer" style="margin-top:8px" placeholder="Paste or type an answer to see how the AI grades it (nothing is saved)."></textarea>
        <button type="button" class="btn small" id="tGo" style="margin-top:6px">Grade this sample</button><div id="tOut" style="margin-top:10px"></div></details>
      <div class="approve-box">
        <label class="check"><input type="checkbox" id="rApproved"${q.rubricStatus === 'approved' ? ' checked' : ''}> <b>Approved</b>: this question can be drawn in quizzes</label>
        <label class="check"><input type="checkbox" id="rVerified"${q.rubricStatus === 'approved' && q.rubricVerified ? ' checked' : ''}> <b>Verified</b>: I read the key points and weights and they are right</label>
        <div class="hint">Then press Save. Verified also ticks Approved.</div>
      </div>`
        : '<div class="note info">Save the question first, then make its rubric.</div>'}`, {
      wide: true,
      buttons: [
        ...(q ? [{ label: q.archived ? 'Restore' : 'Delete', danger: !q.archived, onClick: async () => {
          if (!q.archived && !(await confirmBox('Delete question', 'Delete ' + q.qcode + '? Questions already used in quizzes are archived instead, so results stay.', 'Delete', true))) return true;
          await api('/master/questions/' + q.id + '/archive', { archive: !q.archived }); toast('Done'); showBank();
        } }] : []),
        { label: 'Cancel' },
        { label: 'Save', primary: true, onClick: async (ov) => { await saveQuestion(q, ov, false); } },
      ],
    });
    const ov = d.el;
    if (!q) return;
    ['#rRows', '#rConcl', '#rAlt', '#rNotes'].forEach((s) => $(s, ov).addEventListener('input', () => { ov.__rubricDirty = true; }));
    // Verified needs Approved; un-approving clears Verified
    $('#rVerified', ov).onchange = () => { ov.__checksTouched = true; if ($('#rVerified', ov).checked) $('#rApproved', ov).checked = true; };
    $('#rApproved', ov).onchange = () => { ov.__checksTouched = true; if (!$('#rApproved', ov).checked) $('#rVerified', ov).checked = false; };
    const total =() => { const t = $$('.rk-weight', ov).reduce((s, i) => s + (Number(i.value) || 0), 0); $('#rTotal', ov).textContent = '(weights total ' + t + ')'; };
    const wire = () => { $$('.rk-del', ov).forEach((b) => { b.onclick = () => { b.closest('.rubric-row').remove(); total(); }; }); $$('.rk-weight', ov).forEach((i) => { i.oninput = total; }); total(); };
    wire();
    $('#rAdd', ov).onclick = () => { $('#rRows', ov).insertAdjacentHTML('beforeend', rubricRow({ part: 'basis', point: '', weight: 10 })); wire(); };
    $('#rGen', ov).onclick = async () => {
      const b = $('#rGen', ov); b.disabled = true; b.textContent = 'The AI is reading the guided answer…';
      try {
        await saveQuestion(q, ov, null);
        const g = await api('/master/questions/' + q.id + '/rubric/generate', {});
        $('#rConcl', ov).value = g.rubric.conclusion; $('#rRows', ov).innerHTML = g.rubric.key_points.map(rubricRow).join('');
        $('#rAlt', ov).value = (g.rubric.alternatives || []).join('\n'); $('#rNotes', ov).value = g.rubric.notes || '';
        wire(); toast('Rubric drafted by ' + g.model + '. Check it, then approve.');
      } catch (e) { toast(e.message, true); } finally { b.disabled = false; b.textContent = 'Redo with AI'; }
    };
    $('#tGo', ov).onclick = async () => {
      const b = $('#tGo', ov); b.disabled = true; $('#tOut', ov).innerHTML = '<span class="muted">Grading…</span>';
      try {
        const t = await api('/master/questions/' + q.id + '/test-grade', { answer: $('#tAnswer', ov).value, rubric: readRubric(ov) });
        $('#tOut', ov).innerHTML = `<div class="note ${t.needsReview ? 'warn' : 'ok'}"><b>${pts(t.pointsEarned)} / ${pts(t.pointsMax)}</b> · graded by ${esc(t.gradedBy)}${t.needsReview ? ' · would go to the review queue' : ''}</div>
          <div style="margin-top:10px">${gradingHtml(t.grading, { staff: true, weights: true })}</div>`;
      } catch (e) { $('#tOut', ov).innerHTML = `<div class="note bad">${esc(e.message)}</div>`; } finally { b.disabled = false; }
    };
  }

  function readRubric(ov) {
    return {
      conclusion: $('#rConcl', ov).value,
      key_points: $$('.rubric-row', ov).map((row) => ({ part: $('.rk-part', row).value, point: $('.rk-point', row).value, weight: Number($('.rk-weight', row).value) || 0 })),
      alternatives: $('#rAlt', ov).value.split('\n').map((s) => s.trim()).filter(Boolean),
      notes: $('#rNotes', ov).value,
    };
  }

  /** mode null = save the question only (before making a rubric with AI); otherwise the rubric is saved too, with the
   *  Approved / Verified boxes. */
  async function saveQuestion(q, ov, mode) {
    const textChanged = q && ($('#qText', ov).value !== q.question || $('#qGuided', ov).value !== q.guidedAnswer);
    const r = await api('/master/questions', { id: q && q.id, courseId: state.courseId, qcode: $('#qCode', ov).value, topic: $('#qTopic', ov).value,
      question: $('#qText', ov).value, guidedAnswer: $('#qGuided', ov).value, points: $('#qPoints', ov).value });
    if (mode === null) return;
    let msg = 'Saved';
    if (q) {
      const approve = $('#rApproved', ov).checked, verified = approve && $('#rVerified', ov).checked;
      const hasRubric = $$('.rubric-row', ov).length > 0;
      if (approve && !hasRubric) throw new Error('Add key points to the rubric first (or make it with AI).');
      const unchanged = !ov.__rubricDirty && approve === (q.rubricStatus === 'approved') && verified === !!q.rubricVerified;
      if (textChanged && q.rubricStatus === 'approved' && !ov.__checksTouched) {
        msg = 'Saved. The question changed, so check its rubric and approve it again.'; // the server set it back to "Check rubric"
      } else if (hasRubric && (!unchanged || textChanged)) {
        await api('/master/questions/' + q.id + '/rubric', { rubric: readRubric(ov), approve, verified });
        msg = verified ? 'Saved, approved and verified' : approve ? 'Saved and approved (verify later)' : 'Saved';
      }
    }
    toast(msg);
    if (!q) { showBank().then(() => { const nq = bank.find((x) => x.id === r.id); if (nq) editQuestion(nq); }); return; }
    showBank();
  }

  // ───────── Quizzes ─────────

  async function showQuizzes() {
    const [list, qz] = [await courses(), (await api('/master/quizzes')).quizzes];
    main().innerHTML = `<div class="panel"><div class="hd"><h2>Quizzes</h2><button class="btn primary" id="newQuiz"${list.length ? '' : ' disabled'}>+ New quiz</button></div>
      ${qz.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Quiz</th><th>Questions</th><th>Window</th><th>Taken</th><th>Average</th><th></th></tr></thead><tbody>
      ${qz.map((q) => `<tr${q.archived ? ' style="opacity:.55"' : ''}><td><b>${esc(q.title)}</b> ${q.archived ? '<span class="tag grey">Archived</span>' : q.published ? '<span class="tag ok">Published</span>' : '<span class="tag grey">Draft</span>'}
          ${q.releaseMode === 'manual' ? (q.released ? ' <span class="tag">Scores released</span>' : ' <span class="tag warn">Scores hidden</span>') : ''}<div class="small muted">${esc(q.courseName)}</div></td>
        <td class="small">${q.perStudent} of ${q.poolSize} per student${q.timeLimitMin ? '<br>' + q.timeLimitMin + ' min' : ''}${q.perStudent < q.drawCount && !Object.keys(q.topicCounts).length ? '<br><span class="tag warn">Pool too small</span>' : ''}</td>
        <td class="small">${q.opensAt ? 'From ' + esc(fmtDate(q.opensAt)) + '<br>' : ''}${q.closesAt ? 'Until ' + esc(fmtDate(q.closesAt)) : q.opensAt ? '' : 'Always open'}</td>
        <td class="num">${q.attempts}${q.inProgress ? ` <span class="small muted">(${q.inProgress} now)</span>` : ''}</td><td class="num">${pct(q.average)}</td>
        <td class="nowrap"><button class="btn small" data-res="${q.id}">Results</button> <button class="btn small" data-edit="${q.id}">Edit</button> <button class="btn small" data-link="${q.id}">Copy link</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No quizzes yet.</div>'}</div>`;
    $('#newQuiz').onclick = () => editQuiz(null, list);
    $$('[data-edit]').forEach((b) => { b.onclick = () => editQuiz(qz.find((q) => q.id === b.dataset.edit), list); });
    $$('[data-res]').forEach((b) => { b.onclick = () => { state.quizId = b.dataset.res; state.pickedQuiz = true; location.hash = '#results'; }; });
    $$('[data-link]').forEach((b) => { b.onclick = () => copyText(location.origin + '/quiz?id=' + b.dataset.link); });
  }

  async function editQuiz(q, list) {
    const v = q || { courseId: state.courseId || list[0].id, title: '', instructions: '', drawCount: 5, topics: [], topicCounts: {}, timeLimitMin: 60, focusWarnings: 2, focusAction: 'submit',
      blockCopyPaste: true, requireSeb: true, showGuided: true, releaseMode: 'immediate', maxAttempts: 0, published: false };
    const d = dialog(q ? 'Edit quiz' : 'New quiz', `
      <div class="grid2"><div class="field"><label for="zCourse">Course</label><select id="zCourse"${q ? ' disabled' : ''}>${courseOptions(list, v.courseId)}</select></div>
        <div class="field"><label for="zTitle">Title</label><input type="text" id="zTitle" value="${esc(v.title)}" placeholder="e.g. PIL Quiz 1 — Conflict of Laws"></div></div>
      <div class="field"><label for="zInstr">Instructions (optional)</label><textarea id="zInstr" style="min-height:60px">${esc(v.instructions)}</textarea></div>
      <h3 class="settings-h">Questions</h3>
      <div id="zPool" class="small muted">Loading the question bank…</div>
      <h3 class="settings-h">Time</h3>
      <div class="grid3"><div class="field"><label for="zTime">Time limit (minutes)</label><input type="number" id="zTime" min="0" value="${esc(v.timeLimitMin)}"><div class="hint">0 = no limit</div></div>
        <div class="field"><label for="zOpen">Opens (optional)</label><input type="datetime-local" id="zOpen" value="${toLocalInput(v.opensAt)}"></div>
        <div class="field"><label for="zClose">Closes (optional)</label><input type="datetime-local" id="zClose" value="${toLocalInput(v.closesAt)}"></div></div>
      <div class="field" style="max-width:220px"><label for="zTries">Tries per student</label><input type="number" id="zTries" min="0" value="${esc(v.maxAttempts)}"><div class="hint">0 = unlimited (each try draws new questions)</div></div>
      <h3 class="settings-h">Leaving the quiz page (Alt+Tab, other tabs)</h3>
      <div class="grid2"><div class="field"><label for="zWarn">Warnings allowed</label><input type="number" id="zWarn" min="0" max="10" value="${esc(v.focusWarnings)}"></div>
        <div class="field"><label for="zAction">After the warnings</label><select id="zAction">
          <option value="submit"${v.focusAction === 'submit' ? ' selected' : ''}>Hand in the quiz as it is</option>
          <option value="void"${v.focusAction === 'void' ? ' selected' : ''}>Void the quiz (no score)</option>
          <option value="record"${v.focusAction === 'record' ? ' selected' : ''}>Allow leaving; only record it</option></select></div></div>
      <label class="check"><input type="checkbox" id="zCopy"${v.blockCopyPaste ? ' checked' : ''}> Turn off copy and paste</label>
      <label class="check"><input type="checkbox" id="zSeb"${v.requireSeb ? ' checked' : ''}> Students must use Safe Exam Browser</label>
      <div class="hint">Safe Exam Browser (free, Windows / Mac / iPad) locks the computer during the quiz. Inside it, leaving the window is only recorded, never warned. Quiz masters and admins can test without it.</div>
      <h3 class="settings-h">Results</h3>
      <label class="check"><input type="radio" name="zRel" value="immediate"${v.releaseMode === 'immediate' ? ' checked' : ''}> Show scores and feedback as soon as they are graded</label>
      <label class="check"><input type="radio" name="zRel" value="manual"${v.releaseMode === 'manual' ? ' checked' : ''}> Hide them until I release them</label>
      <label class="check"><input type="checkbox" id="zGuided"${v.showGuided ? ' checked' : ''}> Show the guided answer with the results</label>
      <h3 class="settings-h">Students</h3>
      <label class="check"><input type="checkbox" id="zPub"${v.published ? ' checked' : ''}> Published (students in the course can see and take it)</label>
      ${q ? `<div class="row" style="margin-top:10px">${q.releaseMode === 'manual' ? `<button type="button" class="btn small" id="zRelease">${q.released ? 'Hide scores again' : 'Release scores now'}</button>` : ''}
        <button type="button" class="btn small" id="zArchive">${q.archived ? 'Restore' : 'Archive'}</button><button type="button" class="btn small danger" id="zDelete">Delete</button></div>` : ''}`, {
      wide: true,
      buttons: [{ label: 'Cancel' }, { label: 'Save quiz', primary: true, onClick: async (ov) => {
        const byTopic = $('#zByTopic', ov) && $('#zByTopic', ov).checked;
        const tc = {};
        if (byTopic) $$('[data-tc]', ov).forEach((i) => { if (Number(i.value) > 0) tc[i.dataset.tc] = Number(i.value); });
        await api('/master/quizzes', { id: q && q.id, courseId: $('#zCourse', ov).value, title: $('#zTitle', ov).value, instructions: $('#zInstr', ov).value,
          drawCount: $('#zDraw', ov) ? $('#zDraw', ov).value : v.drawCount, topics: byTopic ? [] : $$('[data-topic]:checked', ov).map((i) => i.dataset.topic), topicCounts: tc,
          timeLimitMin: $('#zTime', ov).value, opensAt: fromLocalInput($('#zOpen', ov).value), closesAt: fromLocalInput($('#zClose', ov).value), maxAttempts: $('#zTries', ov).value,
          focusWarnings: $('#zWarn', ov).value, focusAction: $('#zAction', ov).value, blockCopyPaste: $('#zCopy', ov).checked, requireSeb: $('#zSeb', ov).checked, showGuided: $('#zGuided', ov).checked,
          releaseMode: $('[name=zRel]:checked', ov).value, published: $('#zPub', ov).checked });
        toast('Quiz saved'); showQuizzes();
      } }],
    });
    const ov = d.el;
    const loadPool = async () => {
      const qs = (await api('/master/courses/' + $('#zCourse', ov).value + '/questions')).questions.filter((x) => !x.archived && x.rubricStatus === 'approved');
      const notReady = (await api('/master/courses/' + $('#zCourse', ov).value + '/questions')).questions.filter((x) => !x.archived && x.rubricStatus !== 'approved').length;
      const topics = {};
      qs.forEach((x) => { const t = x.topic || '(no topic)'; topics[t] = (topics[t] || 0) + 1; });
      const byTopic = Object.keys(v.topicCounts || {}).length > 0;
      $('#zPool', ov).innerHTML = `<p style="margin:0 0 8px">${qs.length} question${qs.length === 1 ? '' : 's'} with an approved rubric in the bank${notReady ? ` <span class="muted">(${notReady} more without an approved rubric are not drawn)</span>` : ''}.</p>
        <div class="field" style="max-width:260px" id="zDrawBox"><label for="zDraw">Questions per student</label><input type="number" id="zDraw" min="1" value="${esc(v.drawCount)}">
          <div class="hint">Drawn at random for each student, e.g. 5, 10 or 20. On a retake, a student gets questions they haven't had yet first (from any quiz of this course), until the bank runs out.</div></div>
        <label class="check"><input type="checkbox" id="zByTopic"${byTopic ? ' checked' : ''}> Choose how many come from each topic</label>
        <table class="list" style="max-width:520px"><thead><tr><th>Topic</th><th>In bank</th><th id="zColHead">${byTopic ? 'Per student' : 'Use'}</th></tr></thead><tbody>
        ${Object.entries(topics).sort().map(([t, n]) => { const key = t === '(no topic)' ? '' : t; return `<tr><td>${esc(t)}</td><td class="num">${n}</td>
          <td><input type="checkbox" data-topic="${esc(key)}"${!v.topics.length || v.topics.includes(key) ? ' checked' : ''}${byTopic ? ' hidden' : ''}>
          <input type="number" data-tc="${esc(key)}" min="0" max="${n}" value="${esc((v.topicCounts || {})[key] || 0)}" style="width:70px"${byTopic ? '' : ' hidden'}></td></tr>`; }).join('') || '<tr><td colspan="3" class="muted">No approved questions yet.</td></tr>'}
        </tbody></table>`;
      const sync = () => { const on = $('#zByTopic', ov).checked; $$('[data-topic]', ov).forEach((i) => { i.hidden = on; }); $$('[data-tc]', ov).forEach((i) => { i.hidden = !on; }); $('#zDrawBox', ov).hidden = on; $('#zColHead', ov).textContent = on ? 'Per student' : 'Use'; };
      $('#zByTopic', ov).onchange = sync; sync();
    };
    $('#zCourse', ov).onchange = loadPool;
    loadPool();
    if (q) {
      if ($('#zRelease', ov)) $('#zRelease', ov).onclick = async () => { await api('/master/quizzes/' + q.id + '/flags', { released: !q.released }); toast(q.released ? 'Scores hidden' : 'Scores released'); d.close(); showQuizzes(); };
      $('#zArchive', ov).onclick = async () => { await api('/master/quizzes/' + q.id + '/flags', { archived: !q.archived, published: q.archived ? q.published : false }); d.close(); showQuizzes(); };
      $('#zDelete', ov).onclick = async () => { if (await confirmBox('Delete quiz', 'Delete "' + q.title + '"? This cannot be undone.', 'Delete', true)) { try { await api('/master/quizzes/' + q.id + '/delete', {}); d.close(); showQuizzes(); } catch (e) { toast(e.message, true); } } };
    }
  }

  // ───────── Results ─────────

  async function showResults() {
    const qz = (await api('/master/quizzes')).quizzes;
    if (!qz.length) { main().innerHTML = '<div class="panel"><div class="bd empty">No quizzes yet.</div></div>'; return; }
    if (state.quizId !== 'all' && !qz.some((q) => q.id === state.quizId)) state.quizId = qz[0].id;
    const all = state.quizId === 'all';
    const r = all ? await api('/master/results/attempts') : await api('/master/quizzes/' + state.quizId + '/attempts');
    const done = r.attempts.filter((a) => a.status === 'SUBMITTED' && !a.pending);
    const avg = done.length ? done.reduce((s, a) => s + a.scorePct, 0) / done.length : null;
    const voided = r.attempts.filter((a) => a.status === 'VOIDED');
    const row = (a) => `<tr data-find="${esc((a.name + ' ' + a.email + ' ' + (a.quizTitle || '') + ' ' + (a.courseName || '')).toLowerCase())}"><td><b>${esc(a.name)}</b><div class="small muted">${esc(a.email)}</div></td>
        ${all ? `<td><b>${esc(a.quizTitle)}</b><div class="small muted">${esc(a.courseName)}</div></td>` : ''}
        <td>${a.status === 'IN_PROGRESS' ? '<span class="tag warn">Taking it</span>' : a.status === 'VOIDED' ? '<span class="tag bad">Voided</span>' : a.pending ? '<span class="tag">Grading…</span>' : '<span class="tag ok">Graded</span>'}
          ${a.review + a.failed ? ` <span class="tag warn">${a.review + a.failed} to review</span>` : ''}${a.endReason ? `<div class="small muted">${esc(a.endReason)}</div>` : ''}</td>
        <td class="num"><b>${a.status === 'SUBMITTED' ? pct(a.scorePct) : '—'}</b>${a.pointsTotal ? `<div class="small muted">${pts(a.pointsEarned)} / ${pts(a.pointsTotal)}</div>` : ''}</td>
        <td class="num">${a.leftCount}× <span class="small muted">(${a.focusWarnings} warning${a.focusWarnings === 1 ? '' : 's'})</span></td><td class="small nowrap">${esc(fmtDate(a.startedAt))}</td>
        <td class="nowrap">${a.status === 'VOIDED' ? `<button class="btn small" data-reopen="${a.id}">Let continue</button> ` : ''}<button class="btn small" data-open="${a.id}">Open</button></td></tr>`;
    main().innerHTML = `<div class="panel"><div class="hd"><div class="row"><h2>Results</h2><select id="rQuiz" style="width:auto">
        <option value="all"${all ? ' selected' : ''}>All quizzes</option>
        ${qz.map((q) => `<option value="${q.id}"${q.id === state.quizId ? ' selected' : ''}>${esc(q.title)} — ${esc(q.courseName)}</option>`).join('')}</select></div>
      <div class="row">${!all && voided.length ? `<button class="btn" id="rReopenAll">Let all voided continue (${voided.length})</button>` : ''}<a class="btn" href="${all ? '/api/master/results.csv' : `/api/master/quizzes/${state.quizId}/results.csv`}">Download CSV</a></div></div>
      <div class="bd"><div class="statgrid"><div class="stat"><b>${r.attempts.length}</b><span>Attempts</span></div><div class="stat"><b>${pct(avg === null ? null : Math.round(avg * 10) / 10)}</b><span>Average</span></div>
        <div class="stat"><b>${r.attempts.filter((a) => a.status === 'IN_PROGRESS').length}</b><span>Taking it now</span></div><div class="stat"><b>${r.attempts.reduce((s, a) => s + a.review + a.failed, 0)}</b><span>Answers to review</span></div></div>
        ${r.attempts.length > 1 ? `<div class="row" style="margin-top:12px"><input type="search" id="rFind" placeholder="${all ? 'Search a student, quiz or course' : 'Search a student'}" style="max-width:320px"><span class="small muted" id="rFound"></span></div>` : ''}
        ${r.limited ? '<div class="small muted" style="margin-top:8px">Showing the newest tries only. Download CSV has all of them.</div>' : ''}</div>
      ${r.attempts.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Student</th>${all ? '<th>Quiz</th>' : ''}<th>Status</th><th>Score</th><th>Left page</th><th>Started</th><th></th></tr></thead><tbody>
      ${r.attempts.map(row).join('')}</tbody></table></div>` : `<div class="empty">${all ? 'No quiz has been taken yet.' : 'No one has taken this quiz yet.'}</div>`}</div>`;
    $('#rQuiz').onchange = () => { state.quizId = $('#rQuiz').value; showResults(); };
    if ($('#rFind')) $('#rFind').oninput = () => {
      const s = $('#rFind').value.trim().toLowerCase();
      let n = 0;
      $$('tr[data-find]').forEach((tr) => { const hit = !s || tr.dataset.find.includes(s); tr.hidden = !hit; if (hit) n++; });
      $('#rFound').textContent = s ? `${n} found` : '';
    };
    $$('[data-open]').forEach((b) => { b.onclick = () => openAttempt(b.dataset.open, r.attempts.find((a) => a.id === b.dataset.open), showResults); });
    $$('[data-reopen]').forEach((b) => { b.onclick = () => letContinue(r.attempts.find((a) => a.id === b.dataset.reopen), showResults); });
    if ($('#rReopenAll')) $('#rReopenAll').onclick = async () => {
      if (!(await confirmBox('Let voided students continue', `Let all ${voided.length} voided student${voided.length === 1 ? '' : 's'} continue this quiz? Each gets the same questions and saved answers, warnings back to 0, and the time they had left (at least 5 minutes). No new credit is used. They open the quiz again from My quizzes.`, 'Let them continue'))) return;
      const x = await api('/master/quizzes/' + state.quizId + '/reopen-voided', {});
      toast(`${x.reopened} can continue now${x.skipped ? `; ${x.skipped} not, because they already started another try` : ''}`, x.skipped > 0);
      showResults();
    };
  }

  /** Reopens one voided quiz, asking how many minutes to give when it has a time limit. */
  function letContinue(a, after) {
    const timed = a.minutesLeft !== null && a.minutesLeft !== undefined;
    const d = dialog('Let ' + a.name + ' continue', `<p style="margin-top:0">They get the same questions with their saved answers, and their warnings go back to <b>0</b>. No new credit is used.
        They open the quiz again from <b>My quizzes</b> (if the quiz page is still open, they reload it).</p>
      ${timed ? `<div class="field" style="max-width:260px"><label for="roMin">Minutes to finish</label><input type="number" id="roMin" min="1" max="600" value="${Math.max(5, a.minutesLeft)}">
        <div class="hint">They had ${a.minutesLeft} minute${a.minutesLeft === 1 ? '' : 's'} left when it was voided. The time starts now.</div></div>` : '<p class="muted">This quiz has no time limit.</p>'}`, {
      buttons: [{ label: 'Cancel' }, { label: 'Let them continue', primary: true, onClick: async (ov) => {
        await api('/master/attempts/' + a.id + '/reopen', { minutes: timed ? $('#roMin', ov).value : 0 });
        toast(a.name + ' can continue the quiz now'); after && after();
      } }],
    });
    return d;
  }

  async function openAttempt(id, row, after) {
    const r = (await api('/student/result/' + id)).result;
    const ev = (await api('/master/attempts/' + id + '/events')).events;
    const d = dialog((row ? row.name + ' — ' : '') + r.title, `
      <div class="row" style="justify-content:space-between"><div>${r.status === 'VOIDED' ? '<span class="tag bad">Voided</span>' : r.status === 'IN_PROGRESS' ? '<span class="tag warn">Still taking it</span>' : ''}
        ${r.endReason ? '<span class="small muted">' + esc(r.endReason) + '</span>' : ''}</div><div class="big-score" style="font-size:30px">${pct(r.scorePct)}</div></div>
      ${r.answers.map((a) => `<div class="panel" style="margin-top:12px"><div class="hd"><h3>Question ${a.position}</h3>
        <span>${a.gradeStatus === 'done' ? `<b>${pts(a.pointsEarned)} / ${pts(a.pointsMax)}</b>` : `<span class="tag">${esc(a.gradeStatus)}</span>`}${a.overridden ? ' <span class="tag">Changed by you</span>' : ''}</span></div>
        <div class="bd stack" style="gap:10px"><div class="qtext small">${esc(a.question)}</div>
        <div class="answer-box">${a.answer.trim() ? esc(a.answer) : '<span class="muted">(no answer)</span>'}</div>
        ${a.flagged ? `<div class="note warn"><b>Student asked for a check:</b> ${esc(a.flagNote)}</div>` : ''}
        ${a.grading ? `<details><summary style="cursor:pointer;font-weight:600">AI grading</summary><div style="margin-top:8px">${gradingHtml(a.grading, { staff: true, weights: true })}</div></details>` : ''}
        <details><summary style="cursor:pointer;font-weight:600">Guided answer</summary><div class="answer-box guided" style="margin-top:6px">${esc(a.guidedAnswer || '')}</div></details>
        ${r.status === 'SUBMITTED' ? `<div class="row"><input type="number" data-pts="${a.id}" min="0" max="${a.pointsMax}" step="0.5" value="${a.pointsEarned === null ? '' : a.pointsEarned}" style="width:90px">
          <span class="muted">/ ${pts(a.pointsMax)}</span><input type="text" data-cmt="${a.id}" placeholder="Comment to the student (optional)" value="${esc(a.masterComment || '')}" style="flex:1;min-width:200px">
          <button class="btn small primary" data-save="${a.id}">Save points</button>${a.gradeStatus === 'done' ? `<button class="btn small" data-ok="${a.id}">AI grade is fine</button>` : ''}
          <button class="btn small" data-regrade="${a.id}">Grade again with AI</button></div>` : ''}</div></div>`).join('')}
      <details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600">Log (${ev.length})</summary><table class="list"><tbody>${ev.map((e) => `<tr><td class="small nowrap">${esc(fmtDate(e.at))}</td><td><b>${esc(e.event)}</b></td><td class="small">${esc(e.detail)}</td></tr>`).join('')}</tbody></table></details>`, {
      wide: true,
      buttons: [
        ...(r.status === 'IN_PROGRESS' ? [{ label: 'Hand it in now', onClick: async () => { await api('/master/attempts/' + id + '/hand-in', {}); toast('Handed in'); after && after(); } }] : []),
        ...(r.status === 'IN_PROGRESS' && r.focusWarnings > 0 ? [{ label: `Reset warnings (${r.focusWarnings})`, onClick: async () => { await api('/master/attempts/' + id + '/reset-warnings', {}); toast('Warnings reset to 0'); after && after(); } }] : []),
        ...(r.status === 'VOIDED' && row ? [{ label: 'Let them continue', primary: true, onClick: () => { setTimeout(() => letContinue(row, after), 0); } }] : []),
        { label: 'Delete attempt (allow a retake)', danger: true, onClick: async () => {
          if (!(await confirmBox('Delete attempt', 'Delete this attempt and its answers? The student can then take the quiz again. This cannot be undone.', 'Delete', true))) return true;
          await api('/master/attempts/' + id + '/delete', {}); toast('Attempt deleted'); after && after();
        } },
        { label: 'Close', onClick: () => { after && after(); } },
      ],
    });
    const ov = d.el;
    $$('[data-save]', ov).forEach((b) => { b.onclick = async () => {
      try { await api('/master/answers/' + b.dataset.save + '/override', { points: $(`[data-pts="${b.dataset.save}"]`, ov).value, comment: $(`[data-cmt="${b.dataset.save}"]`, ov).value }); toast('Points saved'); } catch (e) { toast(e.message, true); }
    }; });
    $$('[data-ok]', ov).forEach((b) => { b.onclick = async () => { await api('/master/answers/' + b.dataset.ok + '/accept', { comment: $(`[data-cmt="${b.dataset.ok}"]`, ov).value }); toast('Marked as checked'); b.remove(); }; });
    $$('[data-regrade]', ov).forEach((b) => { b.onclick = async () => { try { await api('/master/answers/' + b.dataset.regrade + '/regrade', {}); toast('Sent to the AI again'); b.disabled = true; } catch (e) { toast(e.message, true); } }; });
  }

  // ───────── Review queue ─────────

  async function showReview() {
    const items = (await api('/master/review')).items;
    main().innerHTML = `<div class="panel"><div class="hd"><h2>Review queue</h2><span class="small muted">Answers a student asked you to check, answers the AI was unsure about, and answers it could not grade.</span></div>
      ${items.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Student</th><th>Quiz</th><th>Question</th><th>Points</th><th>Why</th><th></th></tr></thead><tbody>
      ${items.map((i) => `<tr><td><b>${esc(i.name)}</b></td><td>${esc(i.quiz)}<div class="small muted">${esc(i.course)}</div></td><td>${i.position} <span class="small muted">${esc(i.qcode)}</span></td>
        <td class="num">${i.pointsEarned === null ? '—' : pts(i.pointsEarned)} / ${pts(i.pointsMax)}</td><td class="small">${esc(i.why)}</td>
        <td><button class="btn small" data-open="${i.attemptId}">Open</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nothing to review. 🎉</div>'}</div>`;
    $$('[data-open]').forEach((b) => { b.onclick = () => openAttempt(b.dataset.open, null, () => { showReview(); badges(); }); });
  }

  // ───────── AI grading ─────────

  async function showAi() {
    const r = await api('/master/ai');
    const admin = ME.role === 'admin';
    main().innerHTML = `<div class="panel"><div class="hd"><h2>AI grading</h2>${r.queue.failed ? `<button class="btn" id="aiRetry">Try the ${r.queue.failed} failed answer${r.queue.failed === 1 ? '' : 's'} again</button>` : ''}</div><div class="bd">
      <div class="statgrid"><div class="stat"><b>${r.queue.waiting}</b><span>Waiting</span></div><div class="stat"><b>${r.queue.grading}</b><span>Grading now</span></div>
        <div class="stat"><b>${r.queue.failed}</b><span>Could not grade</span></div><div class="stat"><b>${r.queue.today}</b><span>Graded today</span></div></div>
      <p style="margin:16px 0 8px">The providers are tried in this order. When one fails or reaches its free limit, the next one grades the answer. Keys are kept on the server (in <code>.env</code>), never here.</p>
      <table class="list"><thead><tr><th>#</th><th>Provider</th><th>Key</th><th>Model</th><th>Status</th><th></th></tr></thead><tbody id="aiRows">
      ${r.providers.map((p, i) => `<tr data-p="${p.id}"><td>${admin ? `<button class="btn small" data-up="${i}"${i ? '' : ' disabled'}>↑</button>` : i + 1}</td>
        <td><b>${esc(p.label)}</b><div class="small"><a href="${esc(p.getKey)}" target="_blank" rel="noopener">Get a free key</a></div></td>
        <td>${p.configured ? '<span class="tag ok">Set</span>' : `<span class="tag grey">Not set</span><div class="small muted"><code>${esc(p.keyEnv)}</code></div>`}</td>
        <td>${admin ? `<input type="text" data-model="${p.id}" value="${esc(p.model === 'auto' ? '' : p.model)}" placeholder="${p.defaultModel === 'auto' ? 'picked automatically' : esc(p.defaultModel)}" style="min-width:220px">` : esc(p.model)}
          ${p.switched ? `<div class="small muted">Switched automatically from ${esc(p.switched.from)} (the provider retired it)</div>` : ''}</td>
        <td class="small">${p.coolingUntil ? 'Resting after a rate limit until ' + esc(fmtDate(p.coolingUntil)) : ''}${p.lastError ? `<div class="bad-text" style="color:var(--bad)">Last error: ${esc(p.lastError.message)}</div>` : p.configured ? 'Ready' : ''}</td>
        <td><button class="btn small" data-test="${p.id}"${p.configured ? '' : ' disabled'}>Test</button></td></tr>`).join('')}</tbody></table>
      ${admin ? `<div class="row" style="margin-top:12px"><label for="aiConc" style="margin:0">Answers graded at the same time</label><input type="number" id="aiConc" min="1" max="5" value="${esc(r.concurrency)}" style="width:70px">
        <button class="btn primary" id="aiSave">Save order and models</button></div>` : ''}
      <div class="note info" style="margin-top:14px">Free tiers have daily limits. With fewer than 100 students, one Gemini key plus one backup is usually enough. Providers retire models often: when one says a model is gone, the site picks a current free model from that provider by itself and shows it here. To choose one yourself, type its name; leave the box empty to go back to automatic.</div>
    </div></div>`;
    let order = r.providers.map((p) => p.id);
    $$('[data-test]').forEach((b) => { b.onclick = async () => {
      b.disabled = true; b.textContent = 'Testing…';
      const t = await api('/master/ai/test', { provider: b.dataset.test });
      b.disabled = false; b.textContent = 'Test';
      if (t.works) toast('Works (' + t.seconds + ' s)'); else toast(t.error, true);
    }; });
    $$('[data-up]').forEach((b) => { b.onclick = async () => {
      const i = Number(b.dataset.up); [order[i - 1], order[i]] = [order[i], order[i - 1]];
      await api('/master/ai/settings', { order }); showAi();
    }; });
    if ($('#aiSave')) $('#aiSave').onclick = async () => {
      const models = {}; $$('[data-model]').forEach((i) => { models[i.dataset.model] = i.value.trim(); });
      await api('/master/ai/settings', { order, models, concurrency: $('#aiConc').value }); toast('Saved'); showAi();
    };
    if ($('#aiRetry')) $('#aiRetry').onclick = async () => { const x = await api('/master/ai/retry-failed', {}); toast(x.count + ' sent to the AI again'); showAi(); };
  }

  // ───────── Accounts and settings (admin) ─────────

  async function showUsers() {
    const r = await api('/master/users');
    const role = { admin: 'Admin', master: 'Quiz master', student: 'Student' };
    const roleSelect = (u) => `<select class="small" data-rolefor="${u.id}" aria-label="Role of ${esc(u.name)}" style="width:auto">
      ${['student', 'master', 'admin'].map((x) => `<option value="${x}"${u.role === x ? ' selected' : ''}>${role[x]}</option>`).join('')}</select>`;
    const wallet = (u) => {
      if (u.role !== 'student') return '<span class="muted small">Free (staff)</span>';
      const bits = [u.credits + ' credit' + (u.credits === 1 ? '' : 's')];
      if (App.passCount(u)) bits.push(esc(App.passesText(u.dayPasses, u.longPasses)));
      if (u.passUntil) bits.push('<span class="tag ok">pass on</span>');
      return bits.join(' · ');
    };
    const locked = (u) => u.id === r.me || u.owner;
    const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
    const picked = state.uPicked = new Set([...(state.uPicked || [])].filter((id) => r.users.some((u) => u.id === id && u.role === 'student')));
    const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
    const sort = state.uSort || 'name', show = state.uShow || '';
    main().innerHTML = `<div class="panel"><div class="hd"><h2>Accounts</h2><button class="btn primary" id="uAdd">+ Add account</button></div>
      ${r.requireCredits ? '' : '<div class="note info" style="margin-bottom:10px">Credits are turned off in Site settings: every student can take quizzes for free.</div>'}
      <div class="bd"><div class="row" style="gap:8px;flex-wrap:wrap">
        <input type="search" id="uFind" placeholder="Search a name or email" style="max-width:240px" value="${esc(state.uFind || '')}">
        <select id="uShow" style="width:auto" aria-label="Show">${opt('', 'All accounts', show)}${opt('student', 'Students', show)}${opt('staff', 'Quiz masters and admins', show)}${opt('unverified', 'Email not verified', show)}${opt('off', 'Turned off', show)}</select>
        <select id="uSort" style="width:auto" aria-label="Sort by">${opt('name', 'Name, A to Z', sort)}${opt('nameDesc', 'Name, Z to A', sort)}${opt('newest', 'Newest sign-ups first', sort)}${opt('oldest', 'Oldest sign-ups first', sort)}${opt('tries', 'Most tries first', sort)}${opt('credits', 'Fewest credits first', sort)}</select>
        <span class="small muted" id="uFound"></span></div>
        <div class="note info" id="uBatch" style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap" hidden><span id="uBatchN"></span>
          <button class="btn small primary" id="uBatchGive">Give credits &amp; passes</button><button class="btn small" id="uBatchClear">Untick all</button></div></div>
      <div class="tablewrap"><table class="list"><thead><tr><th style="width:32px"><input type="checkbox" id="uAll" title="Tick all students in the list" aria-label="Tick all students in the list"></th><th>Name</th><th>Email</th><th>Role</th><th>Signed up</th><th>Credits</th><th>Tries</th><th></th></tr></thead><tbody id="uRows"></tbody></table></div></div>`;
    let shown = [];
    const batchBar = () => {
      $('#uBatch').hidden = !picked.size;
      $('#uBatchN').innerHTML = `<b>${picked.size}</b> student${picked.size === 1 ? '' : 's'} ticked`;
      const studs = shown.filter((u) => u.role === 'student');
      $('#uAll').checked = studs.length > 0 && studs.every((u) => picked.has(u.id));
      $('#uAll').indeterminate = !$('#uAll').checked && studs.some((u) => picked.has(u.id));
      $('#uAll').disabled = !studs.length;
    };
    const draw = () => {
      const f = (state.uFind = $('#uFind').value).trim().toLowerCase(), sh = (state.uShow = $('#uShow').value), so = (state.uSort = $('#uSort').value);
      const keep = (u) => (!f || (u.name + ' ' + u.email + ' ' + (u.nickname || '')).toLowerCase().includes(f))
        && (!sh || (sh === 'student' ? u.role === 'student' : sh === 'staff' ? u.role !== 'student' : sh === 'unverified' ? u.emailVerified === false : u.disabled));
      const byName = (x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: 'base' });
      const cmp = { name: byName, nameDesc: (x, y) => byName(y, x), newest: (x, y) => new Date(y.created_at) - new Date(x.created_at), oldest: (x, y) => new Date(x.created_at) - new Date(y.created_at),
        tries: (x, y) => y.attempts - x.attempts || byName(x, y),
        credits: (x, y) => (x.role === 'student' ? 0 : 1) - (y.role === 'student' ? 0 : 1) || x.credits - y.credits || byName(x, y) }[so] || byName;
      shown = r.users.filter(keep).sort(cmp);
      $('#uFound').textContent = shown.length === r.users.length ? `${r.users.length} account${r.users.length === 1 ? '' : 's'}` : `${shown.length} of ${r.users.length}`;
      $('#uRows').innerHTML = shown.length ? shown.map((u) => `<tr${u.disabled ? ' style="opacity:.55"' : ''}><td>${u.role === 'student' ? `<input type="checkbox" data-pick="${u.id}"${picked.has(u.id) ? ' checked' : ''} aria-label="Tick ${esc(u.name)}">` : ''}</td>
        <td><div class="user-cell">${App.avatarHtml(u, 30)}<div><b>${esc(u.name)}</b>${u.disabled ? ' <span class="tag grey">Off</span>' : ''}${u.owner ? ' <span class="tag">Main admin</span>' : ''}${u.id === r.me ? ' <span class="tag">You</span>' : ''}${u.emailVerified === false ? ' <span class="tag warn">Email not verified</span>' : ''}${u.nickname ? `<div class="small muted">“${esc(u.nickname)}”</div>` : ''}</div></div></td>
        <td>${esc(u.email)}</td><td>${locked(u) ? role[u.role] : roleSelect(u)}</td><td class="small nowrap">${esc(day(u.created_at))}</td><td class="nowrap">${wallet(u)}</td><td class="num">${u.attempts}</td>
        <td class="nowrap">${u.role === 'student' ? `<button class="btn small" data-credits="${u.id}">Credits &amp; passes</button> ` : ''}${locked(u) ? '' : `<button class="btn small" data-act="reset" data-u="${u.id}">Reset password</button>
          <button class="btn small${u.disabled ? '' : ' danger'}" data-act="${u.disabled ? 'enable' : 'disable'}" data-u="${u.id}">${u.disabled ? 'Turn on' : 'Turn off'}</button>`}${!locked(u) && u.avatarUrl ? ` <button class="btn small" data-act="removePhoto" data-u="${u.id}">Remove photo</button>` : ''}${u.emailVerified === false ? ` <button class="btn small" data-act="verify" data-u="${u.id}" title="Use this if the email never arrived and you know the address is right">Mark email verified</button>` : ''}</td></tr>`).join('')
        : '<tr><td colspan="8" class="muted" style="text-align:center;padding:18px">No account matches.</td></tr>';
      bind();
      batchBar();
    };
    $('#uFind').oninput = draw;
    $('#uShow').onchange = draw;
    $('#uSort').onchange = draw;
    $('#uAll').onchange = () => { shown.filter((u) => u.role === 'student').forEach((u) => (($('#uAll').checked ? picked.add(u.id) : picked.delete(u.id)))); draw(); };
    $('#uBatchClear').onclick = () => { picked.clear(); draw(); };
    $('#uBatchGive').onclick = () => batchCreditsDialog(r.users.filter((u) => picked.has(u.id)), () => { picked.clear(); showUsers(); });
    const bind = () => {
      $$('[data-pick]').forEach((c) => { c.onchange = () => { (c.checked ? picked.add(c.dataset.pick) : picked.delete(c.dataset.pick)); batchBar(); }; });
      $$('[data-act]').forEach((b) => { b.onclick = async () => {
        const x = await api('/master/users/' + b.dataset.u, { action: b.dataset.act });
        if (x.tempPassword) dialog('Temporary password', `<p>Give this temporary password to the person. They choose their own when they sign in.</p><div class="code-box">${esc(x.tempPassword)}</div>`);
        else toast('Done');
        showUsers();
      }; });
      $$('[data-rolefor]').forEach((sel) => { sel.onchange = async () => {
        const u = r.users.find((x) => x.id === sel.dataset.rolefor);
        const to = sel.value;
        const msg = to === 'admin' ? `Make ${u.name} an admin? Admins can do everything you can: add accounts, give credits and change site settings.`
          : `Make ${u.name} a ${role[to].toLowerCase()}?` + (to === 'master' ? ' Quiz masters manage courses, questions, quizzes and grades, but not accounts, credits or site settings.' : '');
        if (!(await App.confirmBox('Change role', msg, 'Change'))) { sel.value = u.role; return; }
        try { await api('/master/users/' + u.id, { action: 'role', role: to }); toast('Done'); } catch (e) { toast(e.message, true); }
        showUsers();
      }; });
      $$('[data-credits]').forEach((b) => { b.onclick = () => creditsDialog(b.dataset.credits); });
    };
    draw();
    $('#uAdd').onclick = () => dialog('Add account', `<div class="field"><label for="nuName">Name</label><input type="text" id="nuName"></div>
      <div class="field"><label for="nuEmail">Email</label><input type="email" id="nuEmail"></div>
      <div class="field"><label for="nuRole">Role</label><select id="nuRole"><option value="student">Student</option><option value="master">Quiz master</option><option value="admin">Admin</option></select>
        <div class="hint">Quiz masters manage courses, questions, quizzes and grades. Admins can also add accounts, give credits and change site settings.</div></div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Add', primary: true, onClick: async (ov) => {
        const x = await api('/master/users', { name: $('#nuName', ov).value, email: $('#nuEmail', ov).value, role: $('#nuRole', ov).value });
        showUsers();
        setTimeout(() => dialog('Account made', `<p>Temporary password (they choose their own when they first sign in):</p><div class="code-box">${esc(x.tempPassword)}</div>`), 50);
      } }],
    });
  }

  /** Batch: the same credits and passes for every ticked student. */
  function batchCreditsDialog(list, done) {
    const names = list.slice(0, 8).map((u) => esc(u.name)).join(', ') + (list.length > 8 ? ` and ${list.length - 8} more` : '');
    dialog(`Give credits & passes to ${list.length} student${list.length === 1 ? '' : 's'}`, `
      <p class="small">${names}</p>
      <div class="row" style="gap:12px;align-items:flex-end">
        <div class="field" style="margin:0"><label for="bcAdd">Credits each</label><input type="number" id="bcAdd" value="0" min="0" step="1" style="width:110px"></div>
        <div class="field" style="margin:0"><label for="bpAdd">Passes each</label><input type="number" id="bpAdd" value="0" min="0" step="1" style="width:110px"></div>
        <div class="field" style="margin:0"><label for="bpDays">Days each pass</label><input type="number" id="bpDays" value="1" min="1" max="31" step="1" style="width:90px"></div>
      </div>
      <div class="field" style="margin-top:10px"><label for="bcNote">Note (optional)</label><input type="text" id="bcNote" maxlength="200" placeholder="e.g. Review class batch 2026, paid in full"></div>
      <div class="hint">Every ticked student gets the same amount, and it shows in each one's history. To take credits away, use <b>Credits &amp; passes</b> on that student's row.</div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Give', primary: true, onClick: async (ov) => {
        const x = await api('/master/credits/batch', { ids: list.map((u) => u.id), credits: $('#bcAdd', ov).value, dayPasses: $('#bpAdd', ov).value, passDays: $('#bpDays', ov).value, note: $('#bcNote', ov).value });
        toast(`Done: ${x.count} student${x.count === 1 ? '' : 's'} updated`); done();
      } }],
    });
  }

  async function creditsDialog(id) {
    const r = await api('/master/users/' + id + '/credits');
    const change = (n, one, many) => n ? (n > 0 ? '+' : '') + n + ' ' + (Math.abs(n) === 1 ? one : many) : '';
    dialog('Credits & passes: ' + r.name, `
      <div class="statgrid" style="margin-bottom:14px"><div class="stat"><b>${r.credits}</b><span>Credits</span></div>
        <div class="stat"><b>${App.passCount(r)}</b><span>${App.passCount(r) ? 'Passes not used: ' + esc(App.passesText(r.dayPasses, r.longPasses)) : 'Passes not used'}</span></div>
        ${r.passUntil ? `<div class="stat"><b>On</b><span>Pass until ${esc(fmtDate(r.passUntil))}</span></div>` : ''}</div>
      <div class="row" style="gap:12px;align-items:flex-end">
        <div class="field" style="margin:0"><label for="cAdd">Add credits</label><input type="number" id="cAdd" value="0" step="1" style="width:110px"></div>
        <div class="field" style="margin:0"><label for="pAdd">Add passes</label><input type="number" id="pAdd" value="0" step="1" style="width:110px"></div>
        <div class="field" style="margin:0"><label for="pDays">Days each</label><input type="number" id="pDays" value="1" min="1" max="31" step="1" style="width:90px"></div>
      </div>
      <div class="field" style="margin-top:10px"><label for="cNote">Note (optional)</label><input type="text" id="cNote" maxlength="200" placeholder="e.g. GCash ref 1234, ₱100"></div>
      <div class="hint">1 credit = 1 quiz try. A pass gives unlimited quizzes for its days in a row: Days each 1 = a day pass (24 hours), 7 = a 7-day pass. It starts when the student presses Start my pass now, or starts a quiz with no credits left. Use a minus number to take some away.</div>
      <h3 class="settings-h" style="margin-top:16px">History</h3>
      ${r.log.length ? `<div class="tablewrap" style="max-height:220px;overflow:auto"><table class="list"><tbody>${r.log.map((l) => `<tr><td class="nowrap small">${esc(fmtDate(l.at))}</td>
        <td class="nowrap"><b>${[change(l.credits, 'credit', 'credits'), (l.dayPasses ? (l.dayPasses > 0 ? '+' : '−') + App.passText(Math.abs(l.dayPasses), l.passDays).replace(/^a /, '1 ') : '')].filter(Boolean).join(', ')}</b></td>
        <td class="small">${esc(l.note)}${l.byName ? ' <span class="muted">(' + esc(l.byName) + ')</span>' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="small muted">Nothing yet.</div>'}`, {
      wide: true,
      buttons: [{ label: 'Close' }, { label: 'Save', primary: true, onClick: async (ov) => {
        await api('/master/users/' + id + '/credits', { credits: $('#cAdd', ov).value, dayPasses: $('#pAdd', ov).value, passDays: $('#pDays', ov).value, note: $('#cNote', ov).value });
        toast('Saved'); showUsers();
      } }],
    });
  }

  async function showSettings() {
    const [sr, pay, st] = await Promise.all([api('/master/settings'), api('/master/payments'), api('/master/storage').catch(() => null)]);
    const s = sr.settings, mail = sr.mail || {};
    const peso = (n) => '₱' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    const modeNote = {
      none: '<div class="note warn">Not connected yet. Put your PayMongo <b>secret key</b> on the server (see the steps below), then come back here.</div>',
      test: '<div class="note info"><b>Test mode</b> (key starts with sk_test_): no real money moves. Use it to try the whole purchase yourself. Switch to the live key once PayMongo approves your account.</div>',
      live: '<div class="note ok"><b>Live</b>: students pay real money, and it goes to your PayMongo account.</div>',
      unknown: '<div class="note bad">The key on the server does not look like a PayMongo secret key (it should start with sk_test_ or sk_live_).</div>',
    }[pay.mode];
    const pkgRow = (p) => `<tr class="pkg"><td><input type="text" class="pk-name" style="min-width:150px" value="${esc(p.name)}" placeholder="e.g. 5 credits"></td>
      <td><input type="number" class="pk-cr" min="0" value="${esc(p.credits)}" style="width:80px"></td><td><input type="number" class="pk-dp" min="0" value="${esc(p.dayPasses)}" style="width:70px"></td><td><input type="number" class="pk-days" min="1" max="31" value="${esc(p.passDays || 1)}" style="width:70px" aria-label="Days each pass lasts"></td>
      <td><input type="number" class="pk-price" min="20" step="1" value="${esc(p.price)}" style="width:100px"></td><td><button type="button" class="btn small pk-del" aria-label="Remove">×</button></td></tr>`;
    const status = (p) => ({ paid: '<span class="tag ok">Paid</span>', pending: '<span class="tag warn">Waiting</span>', expired: '<span class="tag grey">Not paid</span>' }[p.status] || esc(p.status));
    main().innerHTML = `<div class="panel"><div class="hd"><h2>Site settings</h2></div><div class="bd" style="max-width:560px">
      <div class="field"><label for="sName">Site name</label><input type="text" id="sName" value="${esc(s.siteName)}"></div>
      <label class="check"><input type="checkbox" id="sSignup"${s.studentSignup ? ' checked' : ''}> Students can create their own accounts</label>
      <h3 class="settings-h" style="margin-top:18px">Email verification</h3>
      ${mail.configured ? `<div class="note ok">Emails are set up. They are sent from <b>${esc(mail.from)}</b>.</div>`
        : '<div class="note warn">Emails are not set up yet. Follow <b>How to set up emails</b> below, then come back here.</div>'}
      <label class="check"><input type="checkbox" id="sVerify"${s.verifyEmail ? ' checked' : ''}${mail.configured ? '' : ' disabled'}> New accounts must verify their email before they can sign in</label>
      <div class="hint">After signing up, students get an email with a <b>Verify my email</b> button (it works for 24 hours). Accounts made before, and accounts you add in Accounts, count as verified.
        If someone's email never arrives, use <b>Mark email verified</b> in Accounts.<br>Once emails are set up, the sign-in page also offers <b>Forgot your password?</b>: people get a link to choose a new one (works for 1 hour).</div>
      ${mail.configured ? `<div class="row" style="gap:8px;margin-top:8px;align-items:flex-end"><div class="field" style="margin:0;flex:1;min-width:220px"><label for="sMailTo">Send a test email to</label>
        <input type="email" id="sMailTo" value="${esc(ME.email || '')}" placeholder="any email you can open"></div><button type="button" class="btn" id="sMailTest">Send test email</button></div>
        <div id="sMailRes" role="status"></div>
        <div class="hint">Use an inbox you can open. A Gmail account that emails itself often shows it only in <b>Sent</b> or <b>All Mail</b>.</div>` : ''}
      <details style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">How to set up emails (Gmail)</summary><ol class="small" style="margin:8px 0 0;padding-left:20px">
        <li>Make a <b>new Gmail account just for the site</b> (for example lawreviewer.site@gmail.com). Students see this address on the emails, so don't use your personal one.</li>
        <li>Signed in to that account, open <b>myaccount.google.com</b> → <b>Security</b> and turn on <b>2-Step Verification</b>.</li>
        <li>Then open <b>myaccount.google.com/apppasswords</b>, type a name such as <i>Law Reviewer</i> and press <b>Create</b>. Copy the 16-letter password it shows. Never share it in chat or email.</li>
        <li>On GitHub, open the site's repository → <b>Settings</b> → <b>Secrets and variables</b> → <b>Actions</b> → <b>New repository secret</b>. Add two secrets:
          <b>SMTP_USER</b> = the Gmail address, and <b>SMTP_PASS</b> = the 16 letters. (Or, on the server, add the same two lines to <b>~/law-reviewer/.env</b>.)</li>
        <li>Run the next update (any change, or <b>Actions</b> → <b>Test and deploy</b> → <b>Run workflow</b>): it saves them on the server. Then reload this page and press <b>Send test email</b>. When it arrives, tick the box above and press <b>Save</b>.</li></ol>
        <div class="hint">Gmail sends up to about 500 emails a day, plenty for sign-ups.</div></details>
      <h3 class="settings-h" style="margin-top:18px">Credits and passes</h3>
      <label class="check"><input type="checkbox" id="sCredits"${s.requireCredits ? ' checked' : ''}> Students need a credit or a pass to take a quiz</label>
      <div class="hint" style="margin-bottom:10px">A pass = unlimited quizzes of any size for its days in a row: a day pass (24 hours), or longer, like a 3-day or 7-day pass. You add credits and passes in Accounts after the student pays you, or students buy them online. Quiz masters and admins never need them.</div>
      <div class="row" style="gap:12px;align-items:flex-end;margin-bottom:4px">
        <div class="field" style="margin:0"><label for="sCrQ">1 credit for every … questions</label><input type="number" id="sCrQ" min="0" max="500" value="${esc(s.creditQuestions)}" style="width:110px"></div>
        <div class="field" style="margin:0"><label for="sCrM">or every … minutes</label><input type="number" id="sCrM" min="0" max="1440" value="${esc(s.creditMinutes)}" style="width:110px"></div>
      </div>
      <div class="hint" style="margin-bottom:10px">Whichever comes to more, and always at least 1. With 5 and 60: a 5-question or 1-hour quiz costs 1 credit, a 10-question or 2-hour quiz costs 2, a 6-question quiz costs 2. Put 0 to not count questions (or minutes).</div>
      <div class="field"><label for="sBuy">How to buy (shown to students)</label><textarea id="sBuy" rows="4" maxlength="600" placeholder="e.g. Send ₱20 per credit or ₱100 per day pass to GCash 09XX XXX XXXX, then message the reference number to …">${esc(s.buyInfo || '')}</textarea></div>
      <h3 class="settings-h" style="margin-top:18px">Business details (policy pages)</h3>
      <div class="hint" style="margin-bottom:8px">Shown on the public <a href="/pricing" target="_blank">Pricing</a>, <a href="/terms" target="_blank">Terms</a>, <a href="/privacy" target="_blank">Privacy</a>
        and <a href="/refunds" target="_blank">Refund</a> pages, linked at the bottom of every page. PayMongo checks these pages before approving online payments.
        Your email is not shown: people write to you through the <a href="/contact" target="_blank">Contact us</a> form, and their messages appear in <a href="#messages">Messages</a>.</div>
      <div class="field"><label for="sBizName">Business name</label><input type="text" id="sBizName" maxlength="120" value="${esc(s.bizName || '')}" placeholder="e.g. your registered business name (DTI/SEC)"></div>
      <div class="row" style="gap:12px">
        <div class="field" style="flex:1;min-width:160px"><label for="sBizPhone">Phone (optional)</label><input type="text" id="sBizPhone" maxlength="60" value="${esc(s.bizPhone || '')}"></div></div>
      <div class="field"><label for="sBizAddress">Business address</label><textarea id="sBizAddress" rows="2" maxlength="400">${esc(s.bizAddress || '')}</textarea></div>
      <h3 class="settings-h" style="margin-top:18px">Buying credits online (PayMongo)</h3>
      ${modeNote}
      <label class="check"><input type="checkbox" id="sPay"${s.payOnline ? ' checked' : ''}> Let students buy credits and passes online</label>
      <div class="hint">Students get a <b>Buy credits</b> button. They pay on PayMongo's page, and the credits are added by themselves within a minute. You can still add credits by hand in Accounts.</div>
      <label style="margin-top:12px">What students can buy</label>
      <table class="list" id="pkTable"><thead><tr><th>Name shown</th><th>Credits</th><th>Passes</th><th>Days each</th><th>Price (₱)</th><th></th></tr></thead><tbody>${(s.packages || []).map(pkgRow).join('')}</tbody></table>
      <button type="button" class="btn small" id="pkAdd" style="margin-top:6px">+ Add a choice</button>
      <div class="hint">The price is what the student pays. PayMongo takes its fee from it (about 1.3–3% plus VAT, depending on how they pay). The smallest price PayMongo allows is ₱20. <b>Passes</b> and <b>Days each</b>: 1 pass of 1 day = a day pass (24 hours); 1 pass of 7 days = a 7-day pass (7 days in a row of unlimited quizzes).</div>
      <label style="margin-top:12px">Ways to pay</label>
      <div class="pay-methods">${Object.entries(pay.methods).map(([k, label]) => `<label class="check"><input type="checkbox" data-pm="${k}"${(s.payMethods || []).includes(k) ? ' checked' : ''}> ${esc(label)}</label>`).join('')}</div>
      <div class="hint">Only tick the ones your PayMongo account has turned on (PayMongo dashboard → Settings → Payment methods).</div>
      <details style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">How to connect PayMongo</summary><ol class="small" style="margin:8px 0 0;padding-left:20px">
        <li>In the PayMongo dashboard open <b>Developers</b> and copy the <b>Secret key</b> (sk_test_… while testing, sk_live_… once approved). Never share it in chat or email.</li>
        <li>On the server, open <b>~/law-reviewer/.env</b> and add a line: <code>PAYMONGO_SECRET_KEY=</code> followed by the key.</li>
        <li>Restart the site (or push any update), then reload this page: the box above says <b>Test mode</b> or <b>Live</b>.</li></ol></details>
      <h3 class="settings-h" style="margin-top:18px">Safe Exam Browser</h3>
      <label class="check"><input type="checkbox" id="sSebStrict"${s.sebStrict ? ' checked' : ''}> Accept Safe Exam Browser only with this site's exact settings</label>
      <div class="hint">Leave this off until a student has opened <a href="/seb-check" target="_blank">the test page</a> in Safe Exam Browser and seen "with this site's settings". Off: any Safe Exam Browser is accepted.</div>
      <h3 class="settings-h" style="margin-top:18px">Storage</h3>
      <div class="field"><label for="sStLim">Database size limit (MB)</label><input type="number" id="sStLim" min="0" max="1048576" value="${esc(s.storageLimitMb)}" style="width:140px"></div>
      <div class="hint">What your database plan allows. Neon's free plan: 512 MB (0.5 GB). If you upgrade the plan, put the new size here. 0 = don't warn.</div>
      ${st ? storageBox(st, true) : ''}
      <button class="btn primary" id="sSave" style="margin-top:10px">Save</button></div></div>
      <div class="panel"><div class="hd"><h2>Online payments</h2><span class="small muted">${pay.paidCount ? `${pay.paidCount} paid · ${peso(pay.totalPaid)}${pay.mode === 'test' ? ' (test)' : ''}` : ''}</span></div>
      ${pay.payments.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>When</th><th>Student</th><th>Bought</th><th>Amount</th><th>Status</th><th>Reference</th><th></th></tr></thead><tbody>
      ${pay.payments.map((p) => `<tr><td class="small nowrap">${esc(fmtDate(p.createdAt))}</td><td>${esc(p.name)}<div class="small muted">${esc(p.email)}</div></td><td>${esc(p.credits ? p.credits + ' credit' + (p.credits === 1 ? '' : 's') : '')}${p.credits && p.dayPasses ? ' + ' : ''}${esc(App.passText(p.dayPasses, p.passDays))}</td>
        <td class="num">${peso(p.amount)}${p.live ? '' : ' <span class="tag grey">test</span>'}</td><td>${status(p)}${p.method ? `<div class="small muted">${esc(p.method)}</div>` : ''}</td><td class="small">${esc(p.reference)}</td>
        <td>${p.status === 'pending' ? `<button class="btn small" data-pcheck="${p.id}">Check now</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="bd empty">No online payments yet.</div>'}</div>`;
    const wirePk = () => { $$('.pk-del').forEach((b) => { b.onclick = () => b.closest('tr').remove(); }); };
    wirePk();
    $('#pkAdd').onclick = () => { $('#pkTable tbody').insertAdjacentHTML('beforeend', pkgRow({ name: '', credits: 1, dayPasses: 0, passDays: 1, price: 50 })); wirePk(); };
    $$('[data-pcheck]').forEach((b) => { b.onclick = async () => {
      try { const r = await api('/master/payments/' + b.dataset.pcheck + '/check', {}); toast(r.payment.status === 'paid' ? 'Paid: credits added' : r.payment.status === 'expired' ? 'Not paid (expired)' : 'Still waiting for payment'); showSettings(); } catch (e) { toast(e.message, true); }
    }; });
    $('#sSave').onclick = async () => {
      const packages = $$('#pkTable tr.pkg').map((tr, i) => ({ id: 'p' + (i + 1), name: $('.pk-name', tr).value, credits: $('.pk-cr', tr).value, dayPasses: $('.pk-dp', tr).value, passDays: $('.pk-days', tr).value, price: $('.pk-price', tr).value }))
        .filter((p) => p.name.trim());
      const bad = packages.find((p) => Number(p.price) < 20 || (!Number(p.credits) && !Number(p.dayPasses)));
      if (bad) { toast(`"${bad.name}": give it credits or passes, and a price of at least ₱20.`, true); return; }
      try {
        await api('/master/settings', { siteName: $('#sName').value, studentSignup: $('#sSignup').checked, requireCredits: $('#sCredits').checked, buyInfo: $('#sBuy').value, sebStrict: $('#sSebStrict').checked, verifyEmail: $('#sVerify').checked,
          creditQuestions: $('#sCrQ').value, creditMinutes: $('#sCrM').value, storageLimitMb: $('#sStLim').value, bizName: $('#sBizName').value, bizPhone: $('#sBizPhone').value, bizAddress: $('#sBizAddress').value, payOnline: $('#sPay').checked, packages, payMethods: $$('[data-pm]:checked').map((x) => x.dataset.pm) });
        toast('Saved');
      } catch (e) { toast(e.message, true); }
    };
    if ($('#sMailTest')) $('#sMailTest').onclick = async () => {
      const b = $('#sMailTest'), out = $('#sMailRes'); b.disabled = true; b.textContent = 'Sending…';
      out.className = ''; out.textContent = '';
      try {
        const x = await api('/master/mail-test', { to: $('#sMailTo').value.trim() });
        out.className = 'note ok'; out.innerHTML = `Gmail accepted the test email to <b>${esc(x.to)}</b>. It should arrive within a minute: check the inbox, then Spam and Promotions.`;
      } catch (e) { out.className = 'note bad'; out.textContent = e.message; }
      out.style.marginTop = '8px';
      b.disabled = false; b.textContent = 'Send test email';
    };
  }

  // ───────── Navigation ─────────

  // ───────── Messages from the Contact us page (admins) ─────────

  async function showMessages() {
    const list = (await api('/master/messages')).messages;
    const open = list.filter((x) => !x.done).length;
    const card = (x) => `<article class="msg${x.done ? ' done' : ''}">
      <div class="msg-hd"><div><b>${esc(x.subject)}</b><div class="small muted">From <b>${esc(x.name)}</b> · ${esc(x.email)}${x.hasAccount ? ` · has an account${x.role && x.role !== 'student' ? ' (' + esc(x.role) + ')' : ''}` : ''} · ${esc(fmtDate(x.createdAt))}</div></div>
        ${x.done ? '<span class="tag grey">Done</span>' : '<span class="tag">New</span>'}</div>
      <div class="pre msg-body">${esc(x.message)}</div>
      <div class="row" style="gap:8px">
        <a class="btn small" href="mailto:${encodeURIComponent(x.email)}?subject=${encodeURIComponent('Re: ' + x.subject)}">Reply by email</a>
        <button class="btn small ghost" data-copy="${esc(x.email)}">Copy email</button>
        <button class="btn small ghost" data-done="${x.id}" data-v="${x.done ? 0 : 1}">${x.done ? 'Mark as new' : 'Mark as done'}</button>
        <button class="btn small ghost" data-del="${x.id}">Delete</button></div></article>`;
    main().innerHTML = `<div class="panel"><div class="hd"><h2>Messages</h2><span class="small muted">Sent from the public <a href="/contact" target="_blank">Contact us</a> page. Your email is not shown there; you answer from your own email.</span></div>
      <div class="bd">${list.length ? `<p class="small muted" style="margin-top:0">${open ? `<b>${open}</b> new` : 'No new messages'} · ${list.length} in all</p>${list.map(card).join('')}`
        : '<div class="empty">No messages yet. When someone uses the Contact us form, it shows here.</div>'}</div></div>`;
    $$('[data-copy]').forEach((b) => { b.onclick = () => copyText(b.dataset.copy); });
    $$('[data-done]').forEach((b) => { b.onclick = async () => {
      try { await api('/master/messages/' + b.dataset.done, { done: b.dataset.v === '1' }); showMessages(); badges(); } catch (e) { toast(e.message, true); } }; });
    $$('[data-del]').forEach((b) => { b.onclick = async () => {
      if (!(await confirmBox('Delete message', 'Delete this message? This cannot be undone.', 'Delete', true))) return;
      try { await api('/master/messages/' + b.dataset.del + '/delete', {}); showMessages(); badges(); } catch (e) { toast(e.message, true); } }; });
  }

  const TABS = { home: showHome, courses: showCourses, bank: showBank, quizzes: showQuizzes, results: showResults, review: showReview, ai: showAi, users: showUsers, messages: showMessages, settings: showSettings };

  async function route() {
    let tab = (location.hash || '#home').slice(1);
    if (!TABS[tab] || ((tab === 'users' || tab === 'settings' || tab === 'messages') && ME.role !== 'admin')) tab = 'home';
    $$('#side a[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
    // Results opens on All quizzes (owner's choice), unless a quiz's own Results button was pressed
    if (tab === 'results' && !state.pickedQuiz) state.quizId = 'all';
    state.pickedQuiz = false;
    try { await TABS[tab](); } catch (e) { main().innerHTML = `<div class="note bad">${esc(e.message)}</div>`; }
    badges();
  }

  async function badges() {
    try {
      const c = (await api('/master/overview')).counts;
      const set = (id, n) => { $(id).hidden = !n; $(id).textContent = n; };
      set('#bReview', c.review + c.failed); set('#bUnapproved', c.unapproved); set('#bRequests', c.requests); if ($('#bMessages')) set('#bMessages', c.messages);
    } catch (e) { /* not important */ }
  }

  (async () => {
    const me = await App.requireRole(['master', 'admin']);
    ME = me.user;
    App.renderTopbar(me.user, me.site, [{ href: '/student', label: 'Student view' }]);
    $('#meRole').textContent = me.user.role === 'admin' ? 'Admin' : 'Quiz master';
    if (me.user.role !== 'admin') $$('.admin-only').forEach((a) => a.remove());
    window.addEventListener('hashchange', route);
    route();
  })().catch((e) => { if (!/signed out|wrong role/.test(e.message)) toast(e.message, true); });
})();

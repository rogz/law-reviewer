/* Shared helpers for every page (same shape as Exam Wizard's). */
(function () {
  'use strict';
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(path, body, opts) {
    const res = await fetch('/api' + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      keepalive: !!(opts && opts.keepalive),
    });
    let data;
    try { data = await res.json(); } catch (e) { data = { ok: false, error: 'The server did not answer properly. Try again.' }; }
    if (!data.ok) {
      if (data.code === 'SIGNED_OUT' && !(opts && opts.allowSignedOut)) { location.href = '/?next=' + encodeURIComponent(location.pathname + location.search + location.hash); }
      const e = new Error(data.error || 'Something went wrong.');
      e.code = data.code;
      e.data = data;
      throw e;
    }
    return data;
  }

  let toastTimer;
  function toast(msg, bad) {
    let t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
  }

  /** Opens a dialog. content: HTML string. Returns { el, close }. */
  function dialog(title, content, { wide, buttons, locked, onClose } = {}) {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = `<div class="dialog${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="hd"><h2>${esc(title)}</h2>${locked ? '' : '<button type="button" class="x" aria-label="Close">×</button>'}</div>
      <div class="bd">${content}</div>${buttons ? '<div class="ft"></div>' : ''}</div>`;
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
    const onKey = (e) => { if (e.key === 'Escape' && !locked) close(); };
    if (!locked) { $('.x', ov).onclick = close; ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); }); }
    document.addEventListener('keydown', onKey);
    (buttons || []).forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''); btn.textContent = b.label;
      if (b.id) btn.id = b.id;
      btn.onclick = async () => {
        if (!b.onClick) return close();
        btn.disabled = true;
        try { const keep = await b.onClick(ov); if (keep !== true) close(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
      };
      $('.ft', ov).appendChild(btn);
    });
    document.body.appendChild(ov);
    const first = $('input:not([type=hidden]), select, textarea', ov);
    if (first) first.focus();
    return { el: ov, close };
  }

  function confirmBox(title, text, okLabel, danger) {
    return new Promise((resolve) => {
      const d = dialog(title, `<p style="margin:0">${esc(text)}</p>`, {
        buttons: [{ label: 'Cancel', onClick: () => resolve(false) }, { label: okLabel || 'OK', primary: !danger, danger, onClick: () => resolve(true) }],
      });
      $('.x', d.el).addEventListener('click', () => resolve(false));
    });
  }

  const fmtDate = (d) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const toLocalInput = (d) => { if (!d) return ''; const x = new Date(d); const p = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`; };
  const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
  const pct = (n) => (n === null || n === undefined ? '—' : (Math.round(Number(n) * 10) / 10) + '%');
  const pts = (n) => (n === null || n === undefined ? '—' : String(Math.round(Number(n) * 100) / 100));
  const meterClass = (p) => (p === null || p === undefined ? '' : p >= 75 ? 'ok' : p >= 50 ? 'warn' : 'bad');

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied: ' + text); }
    catch (e) { window.prompt('Copy this:', text); }
  }

  const homeFor = (u) => (u.role === 'student' ? '/student' : '/master');

  /** The name the site calls someone: their nickname, else their full name. */
  const displayName = (u) => (u && (u.nickname || u.name)) || '';
  /** A round photo, or the first letter of their name when they have none. */
  function avatarHtml(u, size) {
    const s = size || 30;
    if (u && u.avatarUrl) return `<img class="avatar-img" src="${esc(u.avatarUrl)}" alt="" width="${s}" height="${s}" style="width:${s}px;height:${s}px">`;
    return `<span class="avatar-img initial" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.45)}px" aria-hidden="true">${esc(String(displayName(u) || '?').charAt(0).toUpperCase())}</span>`;
  }
  /** Shows the signed-in user's name and photo everywhere on the page (top bar, side menu). */
  function paintMe(me) {
    const roleText = me.role !== 'student' ? ' — ' + (me.role === 'admin' ? 'Admin' : 'Quiz master') : '';
    const pb = $('#profileBtn');
    if (pb) pb.innerHTML = `${avatarHtml(me, 30)}<span class="me-text">${esc(displayName(me))}${roleText}</span>`;
    const side = $('#meAvatar');
    if (side) side.innerHTML = avatarHtml(me, 44);
    const n = $('#meName');
    if (n) n.textContent = displayName(me);
  }

  /** Shrinks a chosen picture to a w × h JPEG, cut from the middle so it fills the shape. */
  async function shrinkImage(file, w, h) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
      const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
      const sw = w / scale, sh = h / scale;
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
      g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, w, h);
      return cv.toDataURL('image/jpeg', 0.85);
    } catch (e) {
      throw new Error('That picture could not be opened. Choose a JPG or PNG picture.');
    } finally { URL.revokeObjectURL(url); }
  }
  const squarePhoto = (file) => shrinkImage(file, 256, 256);

  /** A course's picture, or a maroon block with its initials when it has none. */
  function courseCover(c, cls) {
    if (c.imageUrl) return `<img class="cover ${cls || ''}" src="${esc(c.imageUrl)}" alt="">`;
    const ini = String(c.name || '?').split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w) && !/^(of|and|the|in|on|for|to)$/i.test(w)).slice(0, 3).map((w) => w[0].toUpperCase()).join('');
    return `<div class="cover ph ${cls || ''}" aria-hidden="true"><span>${esc(ini || '?')}</span></div>`;
  }

  /** Top bar with the site name and the signed-in user. */
  function renderTopbar(me, site, links) {
    const bar = document.createElement('header');
    bar.className = 'topbar';
    const words = String(site.name || '').trim().split(/\s+/);
    const name = words.length > 1 ? esc(words.slice(0, -1).join(' ')) + ' <span class="accent">' + esc(words[words.length - 1]) + '</span>' : esc(site.name);
    bar.innerHTML = `<a class="brand" href="${me ? homeFor(me) : '/'}"><img class="logo" src="/assets/logo.svg" alt="" width="30" height="30"><span class="name">${name}</span></a>
      <div class="who">${me ? '<button type="button" class="me-btn" id="profileBtn" title="My profile"></button>' : ''}</div>
      <nav>${(links || []).map((l) => `<a href="${esc(l.href)}"${l.on ? ' class="on"' : ''}>${esc(l.label)}</a>`).join('')}
      ${me ? '<button type="button" class="menu-btn" id="signOut">Sign out</button>' : ''}</nav>`;
    document.body.prepend(bar);
    if (me) paintMe(me);
    const so = $('#signOut', bar);
    if (so) so.onclick = async () => { await api('/auth/logout', {}); location.href = '/'; };
    const pb = $('#profileBtn', bar);
    if (pb) pb.onclick = () => openProfile(me);
    document.title = document.title.replace('{site}', site.name);
  }

  function openProfile(me) {
    dialog('My profile', `
      <div class="pf-photo"><span id="pfAv">${avatarHtml(me, 72)}</span>
        <div><div class="row"><button type="button" class="btn small" id="pfPick">${me.avatarUrl ? 'Change photo' : 'Add a photo'}</button>
          <button type="button" class="btn small" id="pfDrop"${me.avatarUrl ? '' : ' hidden'}>Remove photo</button></div>
          <div class="hint">Shown next to your name. A photo of your face works best.</div></div>
        <input type="file" id="pfFile" accept="image/*" hidden></div>
      <div class="field"><label for="pfName">Full name</label><input type="text" id="pfName" value="${esc(me.name)}"><div class="hint">Used on your results.</div></div>
      <div class="field"><label for="pfNick">Nickname (optional)</label><input type="text" id="pfNick" maxlength="40" value="${esc(me.nickname)}" placeholder="What should we call you?">
        <div class="hint">Shown at the top of the page and in greetings.</div></div>
      ${me.role === 'student' ? `<div class="field"><label for="pfNo">Student number (optional)</label><input type="text" id="pfNo" value="${esc(me.studentNo)}"></div>` : ''}
      <div class="field"><label for="pfSchool">School / law school (optional)</label><input type="text" id="pfSchool" value="${esc(me.school)}"></div>
      <p class="small muted" style="margin:0">Signed in as ${esc(me.email)}</p>
      <details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600">Change password</summary>
        <div class="field" style="margin-top:8px"><label for="pfOld">Current password</label><input type="password" id="pfOld" autocomplete="current-password"></div>
        <div class="field"><label for="pfNew">New password</label><input type="password" id="pfNew" autocomplete="new-password"><div class="hint">At least 8 characters.</div></div>
        <button type="button" class="btn small" id="pfPw">Change password</button></details>`, {
      buttons: [{ label: 'Close' }, { label: 'Save profile', primary: true, onClick: async (ov) => {
        const r = await api('/auth/profile', { name: $('#pfName', ov).value, nickname: $('#pfNick', ov).value, studentNo: $('#pfNo', ov) ? $('#pfNo', ov).value : '', school: $('#pfSchool', ov).value });
        Object.assign(me, r.user); paintMe(me); toast('Profile saved');
      } }],
    });
    const showPhoto = (url) => {
      me.avatarUrl = url; paintMe(me);
      $('#pfAv').innerHTML = avatarHtml(me, 72);
      $('#pfPick').textContent = url ? 'Change photo' : 'Add a photo';
      $('#pfDrop').hidden = !url;
    };
    $('#pfPick').onclick = () => $('#pfFile').click();
    $('#pfFile').onchange = async () => {
      const f = $('#pfFile').files[0];
      $('#pfFile').value = '';
      if (!f) return;
      const b = $('#pfPick'); b.disabled = true; b.textContent = 'Uploading…';
      try { const r = await api('/auth/avatar', { image: await squarePhoto(f) }); showPhoto(r.avatarUrl); toast('Photo saved'); }
      catch (err) { toast(err.message, true); showPhoto(me.avatarUrl); }
      finally { b.disabled = false; }
    };
    $('#pfDrop').onclick = async () => {
      try { await api('/auth/avatar', { remove: true }); showPhoto(''); toast('Photo removed'); } catch (err) { toast(err.message, true); }
    };
    $('#pfPw').onclick = async () => {
      try { await api('/auth/password', { current: $('#pfOld').value, password: $('#pfNew').value }); $('#pfOld').value = ''; $('#pfNew').value = ''; toast('Password changed'); }
      catch (err) { toast(err.message, true); }
    };
  }

  /** Loads the signed-in user; sends them to the right page if their role doesn't match. */
  async function requireRole(roles) {
    const r = await api('/auth/me', undefined, { allowSignedOut: true });
    if (!r.user) { location.href = '/?next=' + encodeURIComponent(location.pathname + location.search + location.hash); throw new Error('signed out'); }
    if (roles && !roles.includes(r.user.role)) { location.href = homeFor(r.user); throw new Error('wrong role'); }
    if (r.user.mustChangePassword) setTimeout(chooseNewPassword, 300);
    return r;
  }

  function chooseNewPassword() {
    dialog('Choose your own password', `<p style="margin-top:0">You signed in with a temporary password. Choose your own password to continue.</p>
      <div class="field"><label for="cnNew">New password</label><input type="password" id="cnNew" autocomplete="new-password"><div class="hint">At least 8 characters.</div></div>
      <div class="field"><label for="cnAgain">Type it again</label><input type="password" id="cnAgain" autocomplete="new-password"></div>`, {
      locked: true,
      buttons: [{ label: 'Save password', primary: true, onClick: async (ov) => {
        if ($('#cnNew', ov).value !== $('#cnAgain', ov).value) throw new Error('The two passwords are not the same.');
        await api('/auth/password', { password: $('#cnNew', ov).value });
        toast('Password saved');
      } }],
    });
  }

  /** The ALAC breakdown, key points and feedback of one graded answer (result page and quiz-master view). */
  function gradingHtml(g, opts) {
    if (!g) return '';
    const o = opts || {};
    const alac = (g.alac || []).map((p) => `<div class="part"><b><span>${esc(p.name)}</span><span>${p.pct === null ? '' : p.pct + '%'}</span></b>
        ${p.pct === null ? '<div class="small muted">Not scored separately</div>' : `<div class="meter ${meterClass(p.pct)}"><i style="width:${p.pct}%"></i></div>`}
        ${p.comment ? `<p>${esc(p.comment)}</p>` : ''}</div>`).join('');
    const kps = (g.keyPoints || []).map((k) => `<li class="${esc(k.credit)}"><div><b>${esc(k.point)}</b>
        <span class="small muted"> — ${k.credit === 'full' ? 'made' : k.credit === 'partial' ? 'partly made' : 'missing'}${o.weights ? ' · weight ' + esc(k.weight) : ''}</span>
        ${k.evidence ? `<div class="ev">“${esc(k.evidence)}”</div>` : ''}${k.comment ? `<div class="small">${esc(k.comment)}</div>` : ''}</div></li>`).join('');
    const list = (title, arr) => (arr && arr.length ? `<div><b class="small">${title}</b><ul style="margin:4px 0 0;padding-left:20px">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
    return `<div class="stack" style="gap:12px">
      <div class="alac">${alac}</div>
      ${g.feedback ? `<div class="note info">${esc(g.feedback)}</div>` : ''}
      <div><b class="small">Key points from the guided answer</b><ul class="kp" style="margin-top:6px">${kps}</ul></div>
      <div class="grid2">${list('What you did well', g.strengths)}${list('How to improve', g.improvements)}</div>
      ${o.staff && g.alternativeAnswer ? '<div class="note warn">The AI thinks this may be an alternative answer: check it.</div>' : ''}
      ${o.staff && g.confidence !== null && g.confidence !== undefined ? `<div class="small muted">AI confidence: ${Math.round(g.confidence * 100)}%</div>` : ''}
    </div>`;
  }

  /** Passes in words: passText(1, 7) = "a 7-day pass", passText(2) = "2 day passes". */
  const passText = (n, days) => { days = Number(days) || 1; return !n ? '' : days > 1 ? (n === 1 ? 'a ' + days + '-day pass' : n + ' × ' + days + '-day passes') : n + ' day pass' + (n === 1 ? '' : 'es'); };
  /** All unused passes: day passes, then multi-day passes by length (e.g. "1 day pass, 2 × 7-day passes"). */
  const passesText = (dayPasses, longPasses) => {
    const by = {}; (longPasses || []).forEach((d) => { by[d] = (by[d] || 0) + 1; });
    return [passText(dayPasses, 1)].concat(Object.keys(by).map(Number).sort((a, b) => a - b).map((d) => passText(by[d], d))).filter(Boolean).join(', ');
  };
  const passCount = (w) => (w.dayPasses || 0) + ((w.longPasses || []).length);

  window.App = { passText, passesText, passCount, $, $$, esc, api, toast, dialog, confirmBox, fmtDate, toLocalInput, fromLocalInput, copyText, renderTopbar, requireRole, homeFor, displayName, avatarHtml, paintMe, shrinkImage, courseCover, pct, pts, meterClass, gradingHtml };
})();

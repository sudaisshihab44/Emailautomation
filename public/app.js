const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = n => Number(n || 0).toLocaleString();
let zone; // the business's time zone, sent by the server. All times on screen use it, also when the visitor is somewhere else.
const show = (t, o) => new Date(t).toLocaleString([], { ...o, timeZone: zone });
const dayAt = t => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t)).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
const hourNow = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
const zoneName = () => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find(x => x.type === 'timeZoneName').value;
const elsewhere = () => zone && new Date().toLocaleString('en-US', { timeZone: zone }) !== new Date().toLocaleString('en-US');
const when = t => t ? show(t, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never';
const tag = s => `<span class="tag ${esc(s)}">${esc({ test: 'test, not sent', unknown: 'delivery uncertain', auto: 'automatic reply', safe: 'checked, good', override: 'checked by you', invalid: 'bad address', disabled: 'mailbox closed', disposable: 'throwaway address', spamtrap: 'spam trap', catch_all: 'cannot confirm', role_account: 'shared inbox', inbox_full: 'inbox full' }[s] || s)}</span>`;
const head = (t, extra = '') => `<div class="head"><h1>${t}</h1><div class="row">${extra}</div></div>`;
const btn = (act, label, data = {}, cls = '') => `<button type="button" class="${cls}" data-act="${act}" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}>${label}</button>`;
const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`;
let toastTimer;
function toast(m, bad) { const t = $('#toast'); t.textContent = m; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', bad ? 8000 : 4000); }
// The app's own question box. Some browsers do not show confirm() and answer "Cancel" by themselves.
function sure(question) {
  return new Promise(done => {
    const d = document.createElement('dialog'); d.className = 'sure'; d.setAttribute('aria-labelledby', 'suretext');
    d.innerHTML = `<p id="suretext">${esc(question)}</p><form method="dialog" class="row"><button value="yes" class="primary">Yes, continue</button><button value="" autofocus>Cancel</button></form>`;
    d.addEventListener('close', () => { d.remove(); done(d.returnValue === 'yes'); });
    window.addEventListener('hashchange', () => d.close(''), { once: true });
    document.body.append(d); d.showModal();
  });
}
let version = '', outdated = false; // outdated: Social Ops was updated while this page was open
async function api(path, body) {
  const r = await fetch('/api' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { throw new Error('The app is not answering. Check that it is running, then try again.'); });
  zone = r.headers.get('X-Time-Zone') || zone;
  const v = r.headers.get('X-App-Version'); if (v) { outdated ||= !!version && v !== version; version ||= v; }
  const j = await r.json().catch(() => ({ error: 'The server did not answer properly.' }));
  if (r.status === 401 && path !== '/login') { gate(); throw new Error('Please sign in.'); }
  if (!r.ok) throw new Error(j.error);
  return j;
}

const PLANE = '<path d="M-24-15 22 0-24 15-15 0z" fill="#fff" stroke="#14193b" stroke-width="2.5" stroke-linejoin="round"/><path d="M-15 0h37" stroke="#14193b" stroke-width="2.5"/>';
const SCENE = `<svg viewBox="0 0 460 230" aria-hidden="true"><g class="whole" stroke="#14193b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round">
  <g class="letter"><path d="M226 58h176v146H226z" fill="#fff"/><path d="M246 82h70M246 100h134M246 117h108" stroke="#8b899c"/><path d="M352 74h30v22h-30z" fill="#ffb7d1"/></g>
  <path d="M208 122 314 188 420 122v96H208z" fill="#b9c4ff"/><path d="m208 218 82-58M420 218l-82-58" fill="none"/>
  <g class="stamp"><circle cx="398" cy="196" r="21" fill="#a4e5c5"/><path d="m388 196 7 8 13-15" fill="none"/></g></g>
  <path class="trail" d="M16 196C70 120 128 214 176 150S236 24 330 34"/><g class="plane">${PLANE}</g></svg>`;
const calm = () => document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
// A paper plane crosses the page when an email or campaign goes out.
function flyPlane() {
  if (calm()) return;
  const el = document.createElement('div'), W = innerWidth, H = innerHeight;
  el.className = 'sent-plane'; el.innerHTML = `<svg viewBox="-28 -20 54 40" width="84">${PLANE}</svg>`; document.body.append(el);
  const at = (x, y, r) => ({ transform: `translate(${W * x}px,${H * y}px) rotate(${r}deg)` });
  el.animate([at(.3, .85, -30), at(.52, .5, -38), at(.72, .34, -8), { transform: `translate(${W + 90}px,${H * .06}px) rotate(-34deg)` }], { duration: 1500, easing: 'cubic-bezier(.45,.05,.55,.95)' });
  setTimeout(() => el.remove(), 1500);
}
// Plays the arrival animation once, then removes it so refreshes stay still.
let shown = '', enterTimer;
function arrive(key) {
  const m = $('#main'); if (key === shown) return; shown = key;
  for (const g of [m, ...$$('.board,.bars,.list,.people tbody', m)]) [...g.children].forEach((e, i) => (e.matches('.bars a') ? e.querySelector('.pair') : e).style.setProperty('--i', i));
  m.classList.remove('enter'); void m.offsetWidth; m.classList.add('enter');
  clearTimeout(enterTimer); enterTimer = setTimeout(() => m.classList.remove('enter'), 2600);
  if (calm()) return;
  $$('[data-count]', m).forEach(e => {
    const n = Number(e.dataset.count), t0 = performance.now(), end = e.textContent; if (!(n > 1)) return;
    const step = t => { const k = Math.min(1, (t - t0) / 800); e.textContent = k < 1 ? num(Math.round(n * (1 - (1 - k) ** 3))) : end; if (k < 1 && e.isConnected) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}
function moveMarker() {
  const a = $('nav a.on'), k = $('.marker'); if (!k) return;
  k.style.cssText = a ? `width:${a.offsetWidth}px;height:${a.offsetHeight}px;transform:translate(${a.offsetLeft}px,${a.offsetTop}px)` : '';
}
addEventListener('resize', moveMarker); document.fonts?.ready.then(moveMarker);

/** The Sign in and Sign up pages. An invitation link opens Sign up, also when someone is signed in on this device. */
async function gate() {
  const [page, token] = location.hash.slice(1).split('/'), r = await fetch('/api/session'), s = await r.json(); zone = r.headers.get('X-Time-Zone') || zone;
  const link = page === 'signup' && token;
  if (s.ok && !link) { if (['signin', 'signup'].includes(page)) history.replaceState(null, '', '#today'); return shell(); }
  let inv = null, why = '';
  if (link && !s.setup) try { inv = await api('/invitation', { token }); } catch (e) { why = e.message; }
  const up = s.setup || page === 'signup', field = (label, name, type, more = '') => `<label>${label}<input name="${name}" type="${type}" required ${more}></label>`;
  const title = inv?.reset ? 'Choose a new password' : up ? 'Create your account' : 'Welcome back';
  const extra = up && s.proof ? field('Current dashboard password', 'current', 'password', 'autocomplete="off"') + '<small>The password used until now, or ADMIN_PASSWORD on a new server.</small>'
    : up && !s.setup && !inv ? field('Invitation link', 'link', 'text', 'autocomplete="off" placeholder="Paste the link from the owner"') : '';
  document.title = (up ? 'Sign up' : 'Sign in') + ' | Social Ops'; shown = ''; delete document.body.dataset.page;
  $('#app').innerHTML = `<main class="gate"><div class="scene">${SCENE}</div><form data-form="${up ? 'signup' : 'login'}" ${inv ? `data-token="${esc(token)}"` : ''}><img src="/logo.png" width="223" height="61" alt="Social Ops">
    ${s.setup ? '' : `<div class="tabs">${[['signin', 'Sign in', !up], ['signup', 'Sign up', up]].map(([k, v, on]) => `<a href="#${k}" ${on ? 'class="on" aria-current="page"' : ''}>${v}</a>`).join('')}</div>`}<h1>${title}</h1>${why ? `<div class="note bad" role="alert">${esc(why)}</div>` : ''}
    ${extra}${field('Email', 'email', 'email', `autocomplete="username" ${inv ? `readonly value="${esc(inv.email)}"` : ''}`)}${field('Password', 'password', 'password', `autocomplete="${up ? 'new-password' : 'current-password'}" ${up ? 'minlength="10" placeholder="At least 10 characters"' : ''}`)}
    <label class="check"><input type="checkbox" id="showpw">Show password</label><button class="primary">${inv?.reset ? 'Save and sign in' : up ? 'Sign up' : 'Sign in'}</button>${up ? '' : '<details class="forgot"><summary>Forgot password?</summary><p>Ask the owner for a new password link. If you are the owner, run <code>npm run reset-password</code> where the app is installed.</p></details>'}</form></main>`;
  $('.gate input:not([readonly])').focus();
}
const enter = () => { $('#toast').className = ''; history.replaceState(null, '', '#today'); shell(); };
const PAGES = { today: 'Today', inbox: 'Inbox', drafts: 'Drafts', campaigns: 'Campaigns', calendar: 'Calendar', customers: 'Customers', settings: 'Settings' };
const ICONS = { calendar: '<path d="M4 6h16v14H4zM4 10.5h16M8.5 3.5v4M15.5 3.5v4"/><path d="M8 14h2M14 14h2M8 17h2"/>', today: '<path d="M4 11.5 12 5l8 6.5V20h-5.5v-5h-5v5H4z"/>', inbox: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z"/><path d="M4 13.5h4.5l1.2 2.5h4.6l1.2-2.5H20"/>', drafts: '<path d="M5 19l1-4L16 5l3 3L9 18z"/><path d="M14 7l3 3"/>',
  campaigns: '<path d="M20 4 4 11l6 2.5L12.5 20z"/><path d="M20 4 10 13.5"/>', customers: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.4-3.3 2.6-5 5.5-5s5.1 1.7 5.5 5"/><path d="M15.5 5.7a3 3 0 0 1 0 5.6M17 14.3c2 .6 3.2 2.2 3.5 4.7"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>', logout: '<path d="M14 5H5v14h9M10 12h10M17 9l3 3-3 3"/>' };
const icon = k => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;
const CRAYONS = ['sun', 'peri', 'pink', 'mint', 'sky', 'peach'];
const face = c => `<span class="face" aria-hidden="true" style="--c:var(--${CRAYONS[[...String(c.email || c.name || '')].reduce((n, x) => n + x.codePointAt(0), 0) % 6]})">${esc([...(c.name || c.email || '?').trim()][0])}</span>`;
function shell() {
  $('#app').innerHTML = `<div class="shell"><div class="band"></div><nav aria-label="Main"><span class="marker"></span><div class="brand"><img src="/logo.png" width="223" height="61" alt="Social Ops"></div>${Object.entries(PAGES).map(([k, v]) => `<a href="#${k}" data-nav="${k}">${icon(k)}<span>${v}</span></a>`).join('')}<div class="foot"><span class="modeline" id="modeline"></span>${btn('logout', icon('logout') + 'Sign out')}</div></nav><main id="main"></main></div>`;
  route();
}
let seq = 0;
async function route() {
  if (!$('#main')) return;
  const [name = 'today', arg] = (location.hash.slice(1) || 'today').split('/'), my = ++seq;
  const fn = views[name] || views.today;
  $$('[data-nav]').forEach(a => { const on = a.dataset.nav === ({ customer: 'customers', campaign: 'campaigns', approve: 'campaigns', details: 'campaigns' }[name] || name); a.classList.toggle('on', on); on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); if (on) document.body.dataset.page = a.dataset.nav; });
  moveMarker();
  document.title = (PAGES[name] || (name === 'customer' ? 'Customer' : 'Campaign')) + ' | Social Ops';
  try { const html = await fn(arg); if (outdated) return location.reload(); if (my === seq) { $('#main').innerHTML = html; arrive(['inbox', 'calendar'].includes(name) ? name : name + '/' + (arg || '')); after[name]?.(arg); } } catch (e) { if (outdated) return location.reload(); toast(e.message, true); }
  badges();
}
async function badges() {
  try {
    const t = await api('/today');
    for (const [k, n] of [['inbox', t.unread], ['drafts', t.drafts]]) { const a = $(`[data-nav=${k}]`); if (!a) continue; $('b', a)?.remove(); if (n) a.insertAdjacentHTML('beforeend', `<b>${n > 99 ? '99+' : n}</b>`); }
    moveMarker();
    const m = $('#modeline'); if (m) { m.textContent = t.mode === 'live' ? 'Live: emails are real' : 'Test mode'; m.classList.toggle('live', t.mode === 'live'); }
  } catch {}
}
const reload = () => route();
const formData = f => Object.fromEntries(new FormData(f));

// "tomorrow at 09:00", so nobody has to work out dates.
function soon(t) {
  const days = Math.round((dateOf(dayAt(t)) - dateOf(dayAt(Date.now()))) / 864e5), at = show(t, { hour: 'numeric', minute: '2-digit' });
  return (days <= 0 ? 'today' : days === 1 ? 'tomorrow' : show(t, { weekday: 'long', day: 'numeric', month: 'short' })) + ' at ' + at;
}
const plain = s => String(s || '').replace(/\{\{\s*([^}|]+?)\s*(?:\|([^}]*))?\}\}/g, (m, k, f) => f || k.replace('_', ' '));
const campTitle = c => c.name === c.list || !c.name ? plain(c.subject) || c.name || 'Untitled campaign' : c.name; // imports get a readable title
const people = n => `${num(n)} ${Number(n) === 1 ? 'person' : 'people'}`;
/** What is happening with a campaign: [label, colour, sentence]. */
function campState(c) {
  if (c.ai_state === 'writing') return ['Being written', 'paused', 'The AI is writing the emails.'];
  if (c.ai_state) return ['Not written', 'failed', 'The emails could not be written. Open Drafts to try again.'];
  if (c.status === 'draft') return c.approved_at ? ['Ready to start', 'active', 'Approved. Press Start to begin sending.'] : ['Needs your approval', 'paused', 'Nothing is sent until you approve it.'];
  if (c.status === 'done' && c.held) return ['Needs your approval', 'paused', 'New people get nothing until you approve them.'];
  if (c.status === 'done') return ['Finished', '', c.people ? 'Everyone has had all their emails, replied or opted out.' : 'Empty: its customers were deleted.'];
  if (c.status === 'paused') return ['Paused', 'paused', c.approved_at ? 'Nothing is sent until you press Resume.' : 'Approve it again to continue.'];
  const { at, why } = c.next || {};
  if (!at) return ['Finishing', '', 'Nobody is left to email.'];
  if (c.note) return ['Trying again', 'paused', `The last email did not go out. Next try ${soon(at)}.`];
  const next = c.reached ? 'The next email' : 'The first email', hour = h => new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (why === 'safety') return ['Waiting', 'paused', `${next} goes out ${soon(at)}. The 30-minute safety wait gives you time to read or stop it.`];
  if (why === 'hours') return ['Waiting', 'paused', `${next} goes out ${soon(at)}, because this campaign only sends ${c.start_hour === 0 && c.end_hour === 24 ? 'all day' : `from ${hour(c.start_hour)} to ${c.end_hour === 24 ? 'midnight' : hour(c.end_hour)}`}${c.days.split(',').length === 7 ? '' : ` on ${c.days === '1,2,3,4,5' ? 'Monday to Friday' : c.days.split(',').map(d => new Date(2026, 1, 1 + Number(d)).toLocaleDateString([], { weekday: 'long' })).join(', ')}`} (${zoneName()}).`];
  if (why === 'followup') return ['Waiting for replies', 'active', `The next follow-up goes out ${soon(at)}, only to people who have not replied.`];
  if (why === 'limit') return ['Limit reached', 'paused', `Today's limit is used up. Sending continues ${soon(at)}.`];
  return ['Sending', 'active', at > Date.now() + 60000 ? `The next email goes out ${soon(at)}. Emails are spread over the day, so they do not look like spam.` : `${next} goes out within a minute.`];
}
const newPeople = c => c.held && c.approved_at && !c.ai_state ? `${count(c.held, 'new person waits', 'new people wait')} for your approval.` : '';
const campButtons = c => (newPeople(c) ? btn('go', 'Review and approve', { to: 'approve/' + c.id }, 'primary') : '') + (c.status === 'running' ? (mode === 'test' ? btn('simulate', 'Simulate one day', { id: c.id }) : '') + (c.next?.why === 'safety' ? btn('sendnow', 'Send now', { id: c.id }, 'primary') : '') + btn('pause', 'Pause', { id: c.id }) : '') +
  (c.ai_state ? btn('go', 'Open Drafts', { to: 'drafts' }, 'primary') : ['draft', 'paused'].includes(c.status) ? (c.approved_at ? btn('start', c.status === 'draft' ? 'Start' : 'Resume', { id: c.id }, 'primary') : btn('go', 'Review and approve', { to: 'approve/' + c.id }, 'primary')) : '');
const campCounts = c => c.status === 'draft' ? '' : `<div class="counts"><span><b>${num(c.reached)}</b> of ${num(c.people)} emailed</span><span><b>${num(c.replied)}</b> replied</span>${c.bounced ? `<span><b>${num(c.bounced)}</b> bounced</span>` : ''}</div>`;
const campaignRow = c => { const [label, colour, text] = campState(c);
  return `<div class="camp item"><div class="iteminfo"><div class="row">${picking && !c.ai_state ? `<input type="checkbox" data-pick="${c.id}" ${picked.has(c.id) ? 'checked' : ''} aria-label="Select ${esc(campTitle(c))}">` : ''}<h3><a href="#details/${c.id}">${esc(campTitle(c))}</a></h3><span class="tag ${colour}">${label}</span></div>
  <div class="soft campline">${[c.only ? esc(c.only) : people(c.people), ...(c.status === 'draft' || !c.people ? [] : [`${num(c.reached)} emailed`, `${num(c.replied)} replied`, ...(c.bounced ? [`${num(c.bounced)} bounced`] : [])])].map(x => `<span>${x}</span>`).join('')}</div><p class="next">${esc(text)}</p>${newPeople(c) ? `<p class="next"><strong>${newPeople(c)}</strong></p>` : ''}
  ${c.note && c.status !== 'done' ? `<div class="soft">Reason: ${esc(c.note.replace(/^Will retry in 15 minutes: /, ''))}</div>` : ''}</div>
  ${picking ? '' : `<div class="row">${campButtons(c)}${btn('go', 'Open', { to: 'details/' + c.id })}</div>`}</div>`; };
// Choosing several campaigns, to combine, pause or delete them together.
let picking = false, picked = new Set(), importTo = '', campList = [];
function pickBar() {
  const on = campList.filter(c => picked.has(c.id)), started = on.filter(c => c.status !== 'draft'), use = started.length ? started : on;
  const best = [...use].sort((a, b) => (b.status === 'running') - (a.status === 'running') || b.people - a.people || b.id - a.id)[0];
  return `<h2>${on.length ? `${count(on.length, 'campaign', 'campaigns')} selected` : 'Select campaigns'}</h2>${on.length > 1 ? `<label>Which emails should everyone get from now on?<select id="keepcamp">${use.map(c => opt(c.id, `${campTitle(c)} (${people(c.people)}, ${campState(c)[0].toLowerCase()})`, best.id)).join('')}</select></label>
    <p class="soft">Everyone keeps their progress. Nobody gets the first email twice, and people who replied get nothing more.</p>` : '<p class="soft">Tick two or more to put their people into one campaign.</p>'}
    <div class="row">${on.length > 1 ? btn('combine', 'Combine into one', {}, 'primary') : ''}${on.some(c => c.status === 'running') ? btn('pausepicked', 'Pause') : ''}${on.length ? btn('delpicked', 'Delete', {}, 'danger') : ''}${btn('pick', 'Cancel')}</div>`;
}
const personState = (p, steps) => p.status === 'replied' ? ['Replied', 'active'] : p.contact_status === 'unsubscribed' ? ['Unsubscribed', 'failed'] : p.contact_status === 'bounced' ? ['Address does not work', 'failed'] : p.status === 'done' ? ['All emails sent, no reply', '']
  : p.status === 'held' ? ['Waiting for your approval', 'paused'] : p.status !== 'active' ? ['Stopped', ''] : !p.ok ? ['Skipped: blocked or bad address', 'failed'] : p.next_step ? [`Email ${p.next_step} of ${steps} sent`, 'active', `Follow-up from ${soon(p.due_at)}`] : ['Waiting for the first email', 'paused'];

const autoBar = on => `<section class="card bar"><div><strong>Auto-approve</strong> <span class="tag ${on ? 'active' : ''}">${on ? 'On' : 'Off'}</span><div class="soft">${on ? 'New imports are approved for you if they pass the safety checks.' : 'You approve every campaign, and everyone you add to one, yourself.'} <a href="#settings">How it works</a></div></div>${on ? btn('auto', 'Turn off', { on: '' }) : btn('auto', 'Turn on', { on: 1 })}</section>`;
const waitRow = c => `<div class="camp head" ${c.ai_state === 'writing' ? 'data-writing' : ''}><div style="min-width:0;flex:1 1 280px"><strong class="clip">${esc(c.subject || c.name)}</strong><span class="soft clip">${newPeople(c) || `To: ${esc(c.list || 'All active customers')}`}</span>
  ${c.ai_state === 'writing' ? `<span class="soft">The AI is writing. This can take a minute.${c.ai_error ? ` Trying again soon: ${esc(c.ai_error)}` : ''}</span>` : c.ai_state ? `<span style="color:var(--bad)">Not written: ${esc(c.ai_error)}</span>` : c.note ? `<span style="color:var(--warn)">${esc(c.note)}</span>` : ''}</div>
  <div class="row">${c.ai_state === 'writing' ? '' : c.ai_state ? btn('rewrite', 'Try again', { id: c.id }, 'primary') : (newPeople(c) ? '' : btn('go', 'Edit', { to: 'campaign/' + c.id })) + btn('go', 'Review and approve', { to: 'approve/' + c.id }, 'primary')}${c.status === 'draft' ? btn('delcamp', 'Delete', { id: c.id }, 'danger') : ''}</div></div>`;
const isBad = v => ['invalid', 'disabled', 'disposable', 'spamtrap'].includes(v);
let mode = 'test';
const modeNote = () => mode === 'test' ? '<div class="note">Test mode is on. Emails are recorded here but nothing is really sent. Switch to live in Settings.</div>' : '';
let thread = null, inboxFilter = 'replies', inboxQ = '', cust = { q: '', status: '', list: '', page: 0 };

// Calendar days travel as 'YYYY-MM-DD'.
const dayOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateOf = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return dayOf(d); };
const addMonths = (k, n) => { const d = dateOf(k), day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return dayOf(d); };
const isDay = k => /^\d{4}-\d\d-\d\d$/.test(k || '') && dayOf(dateOf(k)) === k;
const say = (k, o) => dateOf(k).toLocaleDateString([], o);
const count = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const keep = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem('maildesk.' + k)); localStorage.setItem('maildesk.' + k, JSON.stringify(v)); } catch {} };

// The chart on Today. The chosen period is remembered on this computer.
const RANGES = { 7: 'Last 7 days', 14: 'Last 14 days', 30: 'Last 30 days', 90: 'Last 90 days', 365: 'Last 12 months', month: 'This month', custom: 'Choose dates' };
function period() {
  const r = keep('range') || {}, today = dayAt(Date.now()), id = RANGES[r.id] ? r.id : '14';
  if (id === 'custom' && isDay(r.from) && isDay(r.to)) return { id, from: r.from, to: r.to };
  if (id === 'month') return { id, from: today.slice(0, 8) + '01', to: today };
  if (id === '365') return { id, from: addMonths(today, -11).slice(0, 8) + '01', to: today };
  return { id, from: addDays(today, 1 - (Number(id) || 14)), to: today };
}
async function activityHtml() {
  const p = period(), a = await api('/activity?' + new URLSearchParams({ from: p.from, to: p.to })), max = Math.max(1, ...a.bars.map(b => Math.max(b.sent, b.replies))), n = a.bars.length;
  const label = b => a.unit === 'month' ? say(b.from, { month: 'short' }) : a.unit === 'week' ? say(b.from, { day: 'numeric', month: 'short' }) : say(b.from, { day: 'numeric' });
  const full = b => `${b.from === b.to ? say(b.from, { weekday: 'short', day: 'numeric', month: 'short' }) : `${say(b.from, { day: 'numeric', month: 'short' })} to ${say(b.to, { day: 'numeric', month: 'short', year: 'numeric' })}`}: ${num(b.sent)} sent, ${count(b.replies, 'reply', 'replies')}`;
  const every = Math.ceil(n / 14);
  return `<div class="chartbar"><div class="key"><span class="k-sent"><b>${num(a.sent)}</b> sent</span><span class="k-reply"><b>${num(a.replies)}</b> ${a.replies === 1 ? 'reply' : 'replies'}</span></div>
    <div class="row">${p.id === 'custom' ? `<input type="date" id="rfrom" aria-label="From" value="${p.from}" max="${p.to}"><input type="date" id="rto" aria-label="To" value="${p.to}" min="${p.from}">` : ''}<select id="range" aria-label="Period">${Object.entries(RANGES).sort((x, y) => isNaN(x[0]) - isNaN(y[0])).map(([k, v]) => opt(k, v, p.id)).join('')}</select></div></div>
    <div class="bars">${a.bars.map((b, i) => `<a href="#calendar/${b.from}" title="${full(b)}" aria-label="${full(b)}"><span class="pair"><i style="height:${b.sent / max * 105}px"></i><i class="re" style="height:${b.replies / max * 105}px"></i></span><small>${(n - 1 - i) % every ? '&nbsp;' : label(b)}</small></a>`).join('')}</div>`;
}
async function showActivity() { const html = await activityHtml(); if ($('#activity')) $('#activity').innerHTML = html; }

// Calendar
const KINDS = { sent: 'Sent', replies: 'Replies', planned: 'Planned', events: 'My dates' };
let calView = keep('calview') || 'month', calHide = keep('calhide') || [], calDay = '', remind = null, editing = null, calData = null;
const weekStart = () => { try { const l = new Intl.Locale(navigator.language); return (l.getWeekInfo?.() || l.weekInfo).firstDay % 7; } catch { return 1; } };
const startOfWeek = k => addDays(k, -((dateOf(k).getDay() - weekStart() + 7) % 7));
const clock = t => t ? new Date(2026, 0, 1, ...t.split(':')).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
const planned = d => d?.planned.reduce((n, x) => n + x.n, 0) || 0;
/** What to show for one day after the filters. */
const dayBits = d => { const on = k => !calHide.includes(k); return d ? { sent: on('sent') ? d.sent : 0, replies: on('replies') ? d.replies : 0, planned: on('planned') ? planned(d) : 0, events: on('events') ? d.events : [] } : { sent: 0, replies: 0, planned: 0, events: [] }; };
function chips(x, max = 2) {
  return (x.sent ? `<span class="chip c-sent">${num(x.sent)} sent</span>` : '') + (x.replies ? `<span class="chip c-replies">${count(x.replies, 'reply', 'replies')}</span>` : '') + (x.planned ? `<span class="chip c-planned">Up to ${num(x.planned)}</span>` : '') +
    x.events.slice(0, max).map(e => `<span class="chip c-events ${e.done ? 'done' : ''}">${e.time ? clock(e.time) + ' ' : ''}${esc(e.title)}</span>`).join('') + (x.events.length > max ? `<span class="chip">${x.events.length - max} more</span>` : '');
}
const eventRow = (e, showDay) => `<div class="ev ${e.done ? 'done' : ''}"><input type="checkbox" data-done="${e.id}" ${e.done ? 'checked' : ''} aria-label="Done: ${esc(e.title)}"><div><strong>${esc(e.title)}</strong><div class="soft">${[showDay && say(e.day, { weekday: 'short', day: 'numeric', month: 'short' }), clock(e.time), e.kind === 'meeting' ? 'Meeting' : 'Reminder'].filter(Boolean).join(', ')}${e.contact_id ? `, <a href="#customer/${e.contact_id}">${esc(e.name || e.email)}</a>` : ''}</div>${e.note ? `<p class="evnote">${esc(e.note)}</p>` : ''}</div><div class="row">${btn('editev', 'Edit', { id: e.id })}${btn('delev', 'Delete', { id: e.id }, 'danger')}</div></div>`;
function eventForm() {
  const e = editing || { email: remind || '', kind: 'reminder' };
  return `<details class="evform" ${editing || remind ? 'open' : ''}><summary class="button">${editing ? 'Edit this date' : 'Add a date'}</summary><form data-form="event" data-id="${e.id || ''}">
    <label>What is it?<input name="title" maxlength="200" required value="${esc(e.title)}" placeholder="Call about delivery"></label>
    <div class="grid"><label>Type<select name="kind">${opt('reminder', 'Reminder', e.kind)}${opt('meeting', 'Meeting', e.kind)}</select></label><label>Date<input type="date" name="day" required value="${e.day || calDay}"></label><label>Time (optional)<input type="time" name="time" value="${esc(e.time)}"></label></div>
    <label>Customer email (optional)<input type="email" name="email" value="${esc(e.email)}"></label><label>Note (optional)<textarea name="note" rows="2" style="min-height:64px">${esc(e.note)}</textarea></label>
    <div class="row"><button class="primary">Save</button>${editing || remind ? btn('cancelev', 'Cancel') : ''}</div></form></details>`;
}
function campName(id) { const c = calData.campaigns[id]; return c ? campTitle(c) : 'Campaign'; }
function dayPanel(msgs) {
  const x = dayBits(calData.days[calDay]), raw = calData.days[calDay], today = calData.today, inn = msgs.filter(m => m.direction === 'in'), out = msgs.filter(m => m.direction === 'out');
  const line = m => `<li><a href="#customer/${m.contact_id}">${esc(m.name || m.email)}</a> <span class="soft">${show(m.at, { hour: 'numeric', minute: '2-digit' })}</span>${m.status === 'bounced' ? ' ' + tag('bounced') : ''}<div class="soft clip">${esc(m.subject)}</div></li>`;
  const late = calDay === today && !calHide.includes('events') ? calData.overdue : [], wait = calDay === today ? calData.toApprove : 0;
  return `<section class="card" id="dayinfo"><h2>${say(calDay, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</h2>
    ${wait ? `<div class="note">${count(wait, 'campaign is', 'campaigns are')} waiting for approval, so not planned yet. <a href="#drafts">Open Drafts</a></div>` : ''}
    ${late.length ? `<h3>Still open from earlier</h3>${late.map(e => eventRow(e, true)).join('')}` : ''}
    ${x.events.length ? `<h3>My dates</h3>${x.events.map(e => eventRow(e)).join('')}` : ''}
    ${x.planned ? `<h3>Planned</h3><ul class="lines">${raw.planned.map(p => `<li><a href="#details/${p.id}">${esc(campName(p.id))}</a> <span class="soft">up to ${count(p.n, 'email', 'emails')}</span></li>`).join('')}</ul><p class="soft">People who reply or opt out before then are skipped.</p>` : ''}
    ${x.replies ? `<h3>${count(x.replies, 'reply', 'replies')}</h3><ul class="lines">${inn.map(line).join('')}</ul>` : ''}
    ${x.sent ? `<details class="sentlist" ${x.sent <= 8 ? 'open' : ''}><summary><h3>${num(x.sent)} sent</h3></summary><ul class="lines">${out.map(line).join('')}</ul>${raw.sent + raw.replies > msgs.length ? '<p class="soft">Only the latest 200 emails are listed.</p>' : ''}</details>` : ''}
    ${x.events.length || x.planned || x.replies || x.sent || late.length || wait ? '' : `<p class="soft">Nothing ${calDay < today ? 'happened' : 'planned'} on this day.</p>`}${eventForm()}</section>`;
}

const views = {
  async calendar(day) {
    calDay = isDay(day) ? day : dayAt(Date.now());
    const month = calDay.slice(0, 8) + '01', from = calView === 'month' ? startOfWeek(month) : calView === 'week' ? startOfWeek(calDay) : calDay;
    const cells = calView === 'month' ? Math.ceil((Math.round((dateOf(addMonths(month, 1)) - dateOf(from)) / 864e5)) / 7) * 7 : calView === 'week' ? 7 : 60, to = addDays(from, cells - 1);
    const [r, msgs] = await Promise.all([api('/calendar?' + new URLSearchParams({ from, to })), api('/calendar/' + calDay)]); calData = r; mode = r.mode;
    const keys = Array.from({ length: cells }, (_, i) => addDays(from, i));
    const title = calView === 'month' ? say(month, { month: 'long', year: 'numeric' }) : `${say(from, { day: 'numeric', month: 'short' })} to ${say(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const words = (k, x) => [say(k, { weekday: 'long', day: 'numeric', month: 'long' }), x.sent && `${x.sent} sent`, x.replies && count(x.replies, 'reply', 'replies'), x.planned && `up to ${x.planned} planned`, x.events.length && count(x.events.length, 'date', 'dates')].filter(Boolean).join(', ');
    const grid = () => `<div class="cal ${calView}">${keys.slice(0, 7).map(k => `<div class="dow" aria-hidden="true">${say(k, { weekday: 'short' })}</div>`).join('')}${keys.map(k => { const x = dayBits(r.days[k]);
      return `<a href="#calendar/${k}" data-day="${k}" class="day ${calView === 'month' && k.slice(0, 7) !== calDay.slice(0, 7) ? 'other' : ''} ${k === r.today ? 'today' : ''} ${k === calDay ? 'sel' : ''}" ${k === calDay ? 'aria-current="date"' : ''} aria-label="${esc(words(k, x))}"><time>${Number(k.slice(8))}</time>${chips(x, calView === 'week' ? 8 : 2)}</a>`; }).join('')}</div>`;
    const agenda = () => { const rows = keys.map(k => [k, dayBits(r.days[k])]).filter(([, x]) => x.sent || x.replies || x.planned || x.events.length);
      return `<div class="agenda">${rows.map(([k, x]) => `<a href="#calendar/${k}" class="${k === r.today ? 'today' : ''}"><b>${say(k, { weekday: 'short', day: 'numeric', month: 'short' })}</b><span>${chips(x, 6)}</span></a>`).join('') || '<div class="empty">Nothing in these 60 days.</div>'}</div>`; };
    return head('Calendar', `<div class="seg" role="group" aria-label="View">${[['month', 'Month'], ['week', 'Week'], ['list', 'List']].map(([k, v]) => `<button type="button" data-act="calview" data-v="${k}" aria-pressed="${calView === k}">${v}</button>`).join('')}</div>${btn('addev', 'Add a date', {}, 'primary')}`) + modeNote() +
      `<div class="calwrap"><section class="card calcard"><div class="calhead"><div class="row">${btn('calmove', '<span aria-hidden="true">←</span>', { d: -1, }).replace('<button', '<button aria-label="Earlier"')}${btn('calmove', '<span aria-hidden="true">→</span>', { d: 1 }).replace('<button', '<button aria-label="Later"')}<h2>${title}</h2></div><div class="row">${btn('caltoday', 'Today')}<input type="date" id="caljump" aria-label="Go to date" value="${calDay}"></div></div>
      <div class="row filters" role="group" aria-label="Show">${Object.entries(KINDS).map(([k, v]) => `<button type="button" data-act="calfilter" data-k="${k}" class="chip c-${k}" aria-pressed="${!calHide.includes(k)}">${v}</button>`).join('')}</div>
      ${calView === 'list' ? agenda() : grid()}</section>${dayPanel(msgs)}</div>`;
  },
  async today() {
    const [t, act] = await Promise.all([api('/today'), activityHtml()]); mode = t.mode;
    const h = hourNow(), other = t.drafts - t.toApprove;
    const todo = [[t.mailboxes ? 0 : 1, 'Connect the mailbox you will send from', 'settings/mailboxes', 'Connect'], [t.contacts.n ? 0 : 1, 'Import your customers', 'customers', 'Import'],
      [t.unread, t.unread === 1 ? 'conversation has a new reply' : 'conversations have new replies', 'inbox', 'Read'], [t.toApprove, t.toApprove === 1 ? 'campaign needs your approval' : 'campaigns need your approval', 'drafts', 'Review'], [t.dates, t.dates === 1 ? 'date in your calendar needs you' : 'dates in your calendar need you', 'calendar', 'See'],
      [other, other === 1 ? 'draft is waiting to be finished' : 'drafts are waiting to be finished', 'drafts', 'Open']].filter(x => x[0] > 0);
    return `<section class="hero"><div><h1>${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}</h1><p>${todo.length ? todo.length === 1 ? 'One thing is waiting for you.' : `${todo.length} things are waiting for you.` : 'Nothing is waiting for you.'}</p>${elsewhere() ? `<p class="soft">${show(Date.now(), { weekday: 'long', hour: 'numeric', minute: '2-digit' })}, ${zoneName()}</p>` : ''}${btn('compose', 'Write email', {}, 'primary')}</div>${SCENE}</section>` + modeNote() + (t.aiError ? `<div class="note bad">Reply drafting stopped: ${esc(t.aiError)}</div>` : '') +
      t.problems.map(p => `<div class="note bad">Cannot read ${esc(p.email)}: ${esc(p.last_error)}</div>`).join('') +
      (todo.length ? `<h2>Needs you</h2><div class="board">${todo.map(([n, text, to, go]) => `<a class="memo" href="#${to}"><b>${go === 'Connect' || go === 'Import' ? '!' : num(n)}</b><span>${text}</span><em>${go}</em></a>`).join('')}</div>` : '') + `<section class="card"><div class="pulse"><div><div class="big" data-count="${t.sentToday}">${num(t.sentToday)}</div><div>${mode === 'test' ? 'test emails recorded today' : t.sentToday === 1 ? 'email sent today' : 'emails sent today'}</div><div class="soft">${num(t.repliesToday)} ${t.repliesToday === 1 ? 'reply' : 'replies'} today</div></div>
      <div id="activity">${act}</div></div>
      <div class="facts"><span><b>${num(t.contacts.active)}</b> active customers</span><span><b>${num(t.contacts.unsubscribed)}</b> unsubscribed</span><span><b>${num(t.contacts.bad)}</b> bad addresses found</span></div></section>
      <section class="card"><h2>Campaigns in progress</h2>${t.campaigns.map(campaignRow).join('') || `<p class="soft">No campaign is running.</p>${btn('go', 'Open campaigns', { to: 'campaigns' })}`}</section>`;
  },
  async campaigns() {
    const [cs, s] = await Promise.all([api('/campaigns'), api('/settings')]); mode = s.mode; campList = cs;
    picked = new Set(cs.filter(c => picked.has(c.id)).map(c => c.id)); if (cs.length < 2) picking = false;
    const you = cs.filter(c => c.status === 'paused' || c.status === 'draft' || (c.status === 'done' && c.held)), run = cs.filter(c => c.status === 'running'), done = cs.filter(c => c.status === 'done' && !c.held);
    const part = (title, list) => list.length ? `<section class="card"><h2>${title}</h2>${list.map(campaignRow).join('')}</section>` : '';
    return head('Campaigns', (cs.length > 1 && !picking ? btn('pick', 'Combine or delete', { on: 1 }) : '') + btn('go', 'New campaign', { to: 'campaign/new' }, 'primary')) + modeNote() + (picking ? `<section class="card pickbar" id="pickbar">${pickBar()}</section>` : '') + part('Running', run) + part('Waiting for you', you) +
      (done.length ? `<details class="card" ${you.length || run.length ? '' : 'open'}><summary><strong>Finished (${num(done.length)})</strong></summary>${done.map(campaignRow).join('')}</details>` : '') + autoBar(s.auto_approve) +
      (cs.length ? '' : `<section class="card empty">A campaign sends your message to a group of customers, a few at a time. The easiest way to begin is to import them.<div style="margin-top:14px">${btn('go', 'Import customers', { to: 'customers' }, 'primary')}</div></section>`);
  },
  async details(id) {
    const [c, ps, s] = await Promise.all([api('/campaigns/' + id), api(`/campaigns/${id}/people`), api('/settings')]); mode = s.mode;
    const [label, colour, text] = campState(c), hr = (cur, a, b) => Array.from({ length: b - a + 1 }, (_, i) => opt(a + i, a + i === 24 ? 'Midnight' : new Date(2026, 0, 1, a + i).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), cur)).join('');
    return head(esc(campTitle(c)), btn('go', 'Back', { to: 'campaigns' }) + campButtons(c)) + `<section class="card"><span class="tag ${colour}">${label}</span>${c.auto === 2 ? ' <span class="tag">Approved automatically</span>' : ''}<p class="next">${esc(text)}</p>${newPeople(c) ? `<p class="next"><strong>${newPeople(c)}</strong></p>` : ''}${campCounts(c)}</section>
      ${c.status === 'done' ? '' : `<form class="card" data-form="plan" data-id="${c.id}"><h2>When it sends</h2><p class="soft">Hours are in ${zoneName()}.</p><div class="grid"><label>From<select name="start_hour">${hr(c.start_hour, 0, 23)}</select></label><label>Until<select name="end_hour">${hr(c.end_hour, 1, 24)}</select></label><label>Most emails per day<input name="daily_limit" type="number" min="10" max="100" value="${Math.min(100, c.daily_limit)}" required></label><label>Campaign name<input name="name" value="${esc(c.name)}" required></label></div>
      <div class="row" role="group" aria-label="Sending days">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<label class="check"><input type="checkbox" name="days" value="${i}" ${c.days.split(',').includes(String(i)) ? 'checked' : ''}>${d}</label>`).join('')}</div><div class="row">${btn('anytime', 'Any day, any hour')}<button class="primary">Save times</button><span class="soft">Takes effect at once. No new approval needed.</span></div></form>`}
      ${c.status === 'draft' ? '' : `<section class="card"><div class="head" style="margin-bottom:8px"><h2 style="margin:0">People</h2>${c.ai_state ? '' : btn('addpeople', 'Add people', { id: c.id })}</div><div class="scroll"><table><tbody>${ps.map(p => { const [l, k, more] = personState(p, c.steps.length); return `<tr><td><a href="#customer/${p.id}">${esc(p.name || p.email)}</a>${p.name ? `<div class="soft">${esc(p.email)}</div>` : ''}</td><td><span class="tag ${k}">${l}</span>${more && c.status === 'running' ? `<div class="soft">${esc(more)}</div>` : ''}</td><td class="num">${btn('go', 'Open chat', { to: 'customer/' + p.id })}</td></tr>`; }).join('') || '<tr><td class="empty">The customers in this campaign were deleted.</td></tr>'}</tbody></table></div>${c.people > ps.length ? `<p class="soft">Showing the first ${num(ps.length)} of ${num(c.people)}.</p>` : ''}</section>`}
      <section class="card"><h2>Emails</h2>${c.steps.map((e, i) => `<details class="camp"><summary><strong>${i ? `Follow-up ${i}` : 'First email'}</strong> <span class="soft">${i ? `${e.delay_days} days later, only without a reply` : esc(plain(e.subject))}</span></summary><pre class="body">${esc(e.body)}</pre></details>`).join('') || '<p class="soft">Not written yet.</p>'}
      <div class="row" style="margin-top:14px">${!c.ai_state && ['draft', 'paused'].includes(c.status) ? btn('go', 'Edit emails', { to: 'campaign/' + c.id }) : ''}${c.steps.length ? btn('copycamp', 'Use these emails again', { id: c.id }) : ''}${c.status !== 'running' ? btn('delcamp', 'Delete campaign', { id: c.id }, 'danger') : ''}</div>${c.status === 'running' ? '<p class="soft" style="margin:10px 0 0">Pause the campaign to edit its emails or delete it.</p>' : ''}</section>`;
  },
  async campaign(id) {
    const [boxes, k, st, c] = await Promise.all([api('/mailboxes'), api('/contacts'), api('/settings'), id === 'new' ? { daily_limit: 100, start_hour: 9, end_hour: 18, days: '1,2,3,4,5', status: 'draft', mailbox_id: '', steps: [{ subject: '', body: 'Hi {{first_name|there}},\n\n' }] } : api('/campaigns/' + id)]);
    if (id === 'new' && boxes[0]) c.mailbox_id = boxes[0].id;
    const hrs = (cur, a, b) => Array.from({ length: b - a + 1 }, (_, i) => opt(a + i, `${String(a + i).padStart(2, '0')}:00`, cur)).join(''), locked = c.status !== 'draft';
    return head(id === 'new' ? 'New campaign' : 'Edit campaign') + `<form data-form="campaign" data-id="${id === 'new' ? '' : id}" data-locked="${locked ? 1 : ''}">
      <section class="card"><h2>Who and when</h2><div class="grid"><label>Campaign name<input name="name" value="${esc(c.name)}" required></label>
      <label>Send from<select name="mailbox_id">${opt('', 'No mailbox (test mode only)', c.mailbox_id)}${boxes.map(b => opt(b.id, b.email, c.mailbox_id)).join('')}</select></label>
      <label>Send to<select name="list" ${locked ? 'disabled' : ''}>${opt('', 'All active customers', c.list)}${k.lists.map(l => opt(l.list, `${l.list} (${l.n})`, c.list)).join('')}</select></label>
      <label>Emails per day (10 to 100)<input name="daily_limit" type="number" min="10" max="100" value="${Math.min(100, c.daily_limit)}" required></label>
      <label>Start sending at (${zoneName()})<select name="start_hour">${hrs(c.start_hour, 0, 23)}</select></label><label>Stop sending at<select name="end_hour">${hrs(c.end_hour, 1, 24)}</select></label></div>
      <div class="row" role="group" aria-label="Sending days">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<label class="check"><input type="checkbox" name="days" value="${i}" ${c.days.split(',').includes(String(i)) ? 'checked' : ''}>${d}</label>`).join('')}</div>
      <label class="check"><input type="checkbox" name="ramp" ${c.ramp ? 'checked' : ''}>Warm up slowly: 20 on the first day, then 10 more each day up to the daily number</label></section>
      ${locked ? '' : `<section class="card"><h2>Write with AI</h2>${st.ai ? `<label>What are these emails for?<textarea id="goal" rows="3" placeholder="Tell past customers about our new delivery service and ask if they want to try it"></textarea></label>${btn('aiwrite', 'Write first email and 2 follow-ups')}<p class="soft" style="margin:10px 0 0">This replaces the emails below. It uses the product description from Settings.</p>` : '<p style="margin:0">Add a free Groq key in <a href="#settings/services">Settings</a> to have the emails written for you.</p>'}</section>`}
      <div id="steps">${c.steps.map(stepHtml).join('')}</div>
      <div class="row">${locked ? '' : btn('addstep', 'Add follow-up email')}<button class="primary">Save campaign</button>${btn('go', 'Cancel', { to: 'campaigns' })}</div>
      <p class="soft" style="margin-top:14px">Personalise with {{first_name|there}}, {{name}}, {{company}} or any column from your file. The word after | is used when a customer has no value. Follow-ups stop when the customer replies.</p></form><div id="preview"></div>`;
  },
  async approve(id) {
    const c = await api(`/campaigns/${id}/review`), hr = h => String(h).padStart(2, '0') + ':00'; mode = c.mode || mode; const fresh = !!newPeople(c);
    return head(fresh ? 'Approve new people' : 'Approve: ' + esc(c.name)) + `<section class="card"><h2>What will happen</h2><p>${fresh ? `You added them to <strong>${esc(campTitle(c))}</strong>. ` : ''}${count(c.count, 'customer', 'customers')} will get up to ${c.steps.length} ${c.steps.length === 1 ? 'email' : 'emails'} each from <strong>${esc(c.mailbox || 'no mailbox yet')}</strong>, at most ${c.daily_limit} a day, between ${hr(c.start_hour)} and ${hr(c.end_hour)} ${zoneName()} on ${c.days.split(',').map(d => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d]).join(', ')}.</p>
      ${(c.odd || []).map(t => `<div class="note bad">${esc(t)} <a href="#campaign/${c.id}">Edit the emails</a></div>`).join('')}
      ${c.recent ? `<div class="note">${c.recent === c.count ? c.count === 1 ? 'This person is' : 'All of these people are' : c.recent === 1 ? '1 of these people is' : `${num(c.recent)} of these people are`} in another campaign, or got a campaign email in the last 30 days. Too many emails can annoy people or land in spam.</div>` : ''}
      ${c.unchecked ? `<div class="note">${num(c.unchecked)} of these addresses have not been checked. Bad addresses hurt your sender reputation. <a href="#customers">Check addresses</a></div>` : ''}
      <div class="row">${fresh ? btn('heldyes', `Approve ${count(c.held, 'person', 'people')}`, { id: c.id, last: c.lastHeld }, 'primary') + btn('heldno', 'Leave them out', { id: c.id, last: c.lastHeld, n: c.held }, 'danger') : c.approved_at ? '<span class="tag active">Approved</span>' : btn('approve', 'Approve', { id: c.id, version: c.version }, 'primary')}${fresh ? '' : btn('go', 'Edit', { to: 'campaign/' + c.id })}${btn('go', 'Back', { to: 'campaigns' })}</div><p class="soft" style="margin:12px 0 0">${fresh ? c.status === 'paused' ? 'This campaign is paused. After you approve, press Resume to send.' : 'Sending to them begins as soon as you approve, a few minutes apart. Nobody else in the campaign is affected.' : 'Sending begins only after you approve and then press Start. Editing the emails later needs a new approval.'}</p></section>
      ${c.samples.map(s => `<details class="card" ${s === c.samples[0] ? 'open' : ''}><summary><strong>What ${esc(s.to)} will see</strong></summary>${s.emails.map((e, i) => `<div class="msg out" style="margin:14px 0 0"><span class="soft">${i ? `Follow-up ${i}, ${e.delay} days later, only if there is no reply` : 'First email'}</span><br><strong>${esc(e.subject || 'Re: ' + s.emails[0].subject)}</strong><pre>${esc(e.body)}</pre></div>`).join('')}</details>`).join('') || '<div class="note bad">There are no customers to email in this list.</div>'}`;
  },
  async customers() {
    const [r, cs] = await Promise.all([api('/contacts?' + new URLSearchParams(cust)), api('/campaigns')]), open = cs.filter(c => !c.ai_state && (c.status !== 'draft' || c.list) && (c.status !== 'done' || c.people)), pick = open.some(c => c.id == importTo) ? importTo : r.auto && open.some(c => c.status !== 'done') ? '' : 'new', pages = Math.max(1, Math.ceil(r.total / 50)), ck = r.check;
    return head('Customers', '<a class="button" href="/api/contacts/export" download>Export CSV</a>' + btn('openimport', 'Import customers', {}, 'primary')) + `<details class="card" id="importbox" ${r.total || cust.q || cust.status || cust.list ? '' : 'open'}><summary><strong>Import customers</strong></summary><form data-form="import" class="steps"><fieldset><legend><span>1</span>Who are they?</legend>
      <p class="soft">Choose an Excel (.xlsx) or CSV file with an <strong>email</strong> column. Name and company columns are used if you have them.</p>
      <div class="grid"><label>Excel or CSV file<span class="pick"><input type="file" name="file" id="importfile" aria-label="Excel or CSV file" accept=".csv,.txt,.tsv,.xlsx"><button type="button" id="nofile" data-act="nofile" aria-label="Remove the file" title="Remove the file" hidden>✕</button></span></label><label>List name (optional)<input name="list" placeholder="December customers"></label></div>
      <label>Or paste emails, one per line<textarea name="text" rows="3" style="min-height:84px"></textarea></label></fieldset><fieldset><legend><span>2</span>What should they get?</legend>
      <label>Campaign<select name="to" id="importto" required>${pick === '' ? '<option value="">Choose one</option>' : ''}${opt('new', 'New campaign, the AI writes the emails', pick)}${open.map(c => opt(c.id, `Add to: ${campTitle(c)} (${people(c.people)}, ${campState(c)[0].toLowerCase()})`, pick)).join('')}${opt('none', 'No campaign, only save the customers', pick)}</select></label>
      <p class="soft" id="joinhint" ${Number(pick) ? '' : 'hidden'}>They get the same emails as everyone in that campaign. ${r.auto ? 'If it is not running, they wait until you start it.' : 'Nothing is sent to them until you approve, because auto-approve is off.'}</p>
      ${r.auto ? `<label class="check" id="autobox" ${pick === 'new' ? '' : 'hidden'}><input type="checkbox" name="auto" checked>Approve and start automatically if the safety checks pass</label>` : ''}
      <label id="startbox" ${r.auto && (Number(pick) || pick === 'new') ? '' : 'hidden'}>When should the first email go out?<select name="start">${opt('now', 'Right away, at any hour', r.start)}${opt('wait', 'After 30 minutes, in the sending hours (time to read or stop it)', r.start)}</select></label>
      <label id="goalbox" ${pick === 'new' ? '' : 'hidden'}>What should the emails say?<textarea name="goal" rows="3" style="min-height:80px" placeholder="Offer our titanium cutting board, $79 with free shipping in the USA. Ask if they want details.">${esc(r.goal)}</textarea></label></fieldset><fieldset><legend><span>3</span>Confirm and import</legend>
      <label class="check"><input type="checkbox" name="consent" required>These people are my customers or agreed to get emails from me</label><button class="primary" style="margin-top:14px">Import</button><div id="importresult"></div></fieldset></form></details>
      <section class="card"><div class="head" style="margin:0"><div><h2 style="margin:0">Address check</h2><span class="soft">${ck?.status === 'running' ? `Checking: ${num(ck.checked)} of ${num(ck.total)} done. ${esc(ck.error)}` : `${num(r.unchecked)} active customers not checked yet.${ck?.status === 'failed' ? ' The last check failed: ' + esc(ck.error) : ''}`} Bad addresses are never emailed.</span></div>
      <div class="row">${!r.reoon ? btn('go', 'Add Reoon key', { to: 'settings/services' }) : ck?.status === 'running' ? btn('refresh', 'Refresh') : r.unchecked ? btn('checkall', 'Check addresses', {}, 'primary') : ''}</div></div></section>
      <section class="card"><form class="row" data-form="custsearch" style="margin-bottom:12px"><input name="q" type="search" aria-label="Search customers" placeholder="Search customers" value="${esc(cust.q)}"><select name="status" aria-label="Status">${opt('', 'Any status', cust.status)}${['active', 'unsubscribed', 'bounced'].map(s => opt(s, s, cust.status)).join('')}${opt('bad', 'bad address', cust.status)}</select>
      <select name="list" aria-label="List">${opt('', 'All lists', cust.list)}${r.lists.map(l => opt(l.list, `${l.list} (${l.n})`, cust.list)).join('')}</select><button>Search</button><span class="soft">${num(r.total)} customers</span>${cust.list ? btn('dellist', 'Delete everyone in this list', { list: cust.list }, 'danger') : ''}</form>
      <table class="people"><thead><tr><th>Customer</th><th>Company</th><th>Status</th><th></th></tr></thead><tbody>${r.rows.map(c => `<tr><td><div class="person">${face(c)}<div><a class="clip" href="#customer/${c.id}">${esc(c.name || c.email)}</a>${c.name ? `<span class="soft clip">${esc(c.email)}</span>` : ''}</div></div></td><td>${esc(c.company)}</td><td>${tag(c.status)} ${c.verify ? tag(c.verify) : ''}</td><td class="num"><div class="acts">${btn('go', 'Open chat', { to: 'customer/' + c.id })}${isBad(c.verify) && c.status === 'active' ? btn('override', 'Email anyway', { id: c.id }) : ''}${c.status === 'bounced' ? btn('react', 'Mark as working', { id: c.id }) : ''}<details class="more"><summary>More</summary>${c.status === 'active' ? btn('unsub', 'Unsubscribe', { id: c.id, email: c.email }) : ''}${btn('delcust', 'Delete', { id: c.id, email: c.email }, 'danger')}</details></div></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No customers found.</td></tr>'}</tbody></table>
      ${pages > 1 ? `<div class="row" style="margin-top:12px">${btn('page', 'Previous', { d: -1 }, cust.page ? '' : 'off')}<span>Page ${cust.page + 1} of ${pages}</span>${btn('page', 'Next', { d: 1 }, cust.page + 1 < pages ? '' : 'off')}</div>` : ''}</section>`;
  },
  async customer(id) {
    const [t, boxes] = await Promise.all([api(`/contacts/${id}/chat`), api('/mailboxes')]);
    await api(`/contacts/${id}/read`, {});
    thread = { ...t, boxes };
    return `<div class="mail open chat"><div class="read">${threadHtml(thread)}</div></div>`;
  },
  async inbox(id) {
    const rows = await api('/threads?' + new URLSearchParams({ filter: inboxFilter, q: inboxQ }));
    thread = id ? await api('/threads/' + id) : null;
    if (thread?.unread) { await api(`/threads/${id}/read`, {}); const x = rows.find(r => r.id == id); if (x) x.unread = 0; }
    return head('Inbox', `<form class="row" data-form="inboxsearch"><input type="search" name="q" aria-label="Search conversations" placeholder="Search" value="${esc(inboxQ)}"></form><select id="ifilter" aria-label="Show" style="width:auto">${opt('replies', 'Replies', inboxFilter)}${opt('unread', 'Unread', inboxFilter)}${opt('sent', 'All conversations', inboxFilter)}</select><a class="button" href="/api/replies/export" download>Export replies</a>${btn('sync', 'Check mail')}${btn('compose', 'Write email', {}, 'primary')}`) +
      `<div class="mail ${thread ? 'open' : ''}"><div class="list">${rows.map(t => `<button class="${t.unread ? 'unread' : ''} ${t.id == id ? 'on' : ''}" data-act="go" data-to="inbox/${t.id}">${face(t)}<span class="li"><span class="top"><strong class="clip">${esc(t.name || t.email)}</strong><span class="soft">${when(t.last_at)}</span></span><span class="clip">${esc(t.subject)}</span><span class="clip soft">${t.has_draft ? 'Draft saved. ' : ''}${esc(t.snippet)}</span></span></button>`).join('') || '<div class="empty">Nothing here yet. Customer replies will show up here.</div>'}</div>
      <div class="read">${thread ? threadHtml(thread) : '<div class="empty">Choose a conversation to read it.</div>'}</div></div>`;
  },
  async drafts() {
    const [d, cs, s] = await Promise.all([api('/drafts'), api('/campaigns'), api('/settings')]), ready = cs.filter(c => c.status === 'draft' && !c.approved_at && !c.ai_state), wait = cs.filter(c => (['draft', 'paused'].includes(c.status) && !c.approved_at) || c.held);
    return head('Drafts', btn('compose', 'Write email', {}, 'primary')) + autoBar(s.auto_approve) + (wait.length ? `<section class="card"><div class="head" style="margin-bottom:8px"><h2 style="margin:0">Campaign emails waiting for your approval</h2>${ready.length > 1 ? btn('approveall', `Approve all (${ready.length})`, { ids: ready.map(c => c.id).join() }, 'primary') : ''}</div>${wait.map(waitRow).join('')}</section>` : '') + `<section class="card"><h2>Single emails and replies</h2>${d.map(x => `<div class="camp head"><div style="min-width:0;flex:1 1 280px"><strong class="clip">${esc(x.subject || '(no subject)')}${x.ai ? ' (written by AI)' : ''}</strong><span class="soft clip">To ${esc(x.to_addr || 'nobody yet')}. ${esc(x.body.slice(0, 120))}</span></div><div class="row">${btn('go', 'Open', { to: x.thread_id ? 'inbox/' + x.thread_id : 'compose/' + x.id })}${btn('deldraft', 'Delete', { id: x.id }, 'danger')}</div></div>`).join('') || '<div class="empty">Messages you save without sending will wait here.</div>'}</section>`;
  },
  async compose(id) {
    const [boxes, ds] = await Promise.all([api('/mailboxes'), api('/drafts')]), d = ds.find(x => x.id == id) || {};
    return head('Write email') + `<form class="card" data-form="compose" data-draft="${d.id || ''}"><label>From<select name="mailbox_id">${boxes.map(b => opt(b.id, b.email, d.mailbox_id)).join('') || opt('', 'No mailbox (test mode only)')}</select></label>
      <label>To<input name="to" type="email" value="${esc(d.to_addr)}" required></label><label>Subject<input name="subject" value="${esc(d.subject)}" required></label><label>Message<textarea name="body" rows="12" required>${esc(d.body)}</textarea></label>
      <div class="row"><button class="primary">Send</button>${btn('savedraft', 'Save draft')}</div></form>`;
  },
  async settings(tab) {
    const [s, boxes, never, log, team] = await Promise.all([api('/settings'), api('/mailboxes'), api('/never'), tab === 'account' ? api('/log') : [], tab === 'people' ? api('/team') : null]);
    const keyForm = (id, name, on, help) => `<form class="camp" data-form="key" data-service="${id}"><h3>${name} ${on ? '<span class="tag active">connected</span>' : ''} ${s.ai === id ? '<span class="tag active">writes your emails</span>' : ''}</h3><p class="soft">${help}</p><div class="row"><input name="key" type="password" autocomplete="off" aria-label="${name} key" placeholder="${on ? 'Paste a new key to replace it' : 'Paste the API key'}" required><button>Save key</button>${on && id !== 'reoon' && s.ai !== id ? btn('useai', 'Use this AI', { provider: id }) : ''}${on ? btn('rmkey', 'Remove', { service: id }, 'danger') : ''}</div></form>`;
    mode = s.mode;
    const TABS = { sending: 'Sending', mailboxes: 'Mailboxes', business: 'Your business', services: 'AI and checks', blocked: 'Never email', ...(s.me.role === 'owner' ? { people: 'People' } : {}), account: 'Account' };
    if (!TABS[tab]) tab = 'sending';
    const parts = { sending: `<section class="card"><div class="head" style="margin:0"><div><h2 style="margin:0">Ready for real use?</h2><span class="soft">Checks your mailbox, domain records, backups and tests.</span></div>${btn('ready', 'Run check')}</div><div id="ready"></div></section><section class="card"><h2>Sending mode</h2>${mode === 'live' ? '<div class="note good" style="margin:0">Live mode is on. Running campaigns send real emails. To stop one, press Pause in Campaigns.</div>' : '<p>Test mode is on, so nothing is really sent. Going live clears the test emails and pauses campaigns until you start them.</p>' + btn('mode', 'Go live', { m: 'live' }, 'primary')}</section>
      <form class="card" data-form="timezone"><h2>Time zone</h2><p>Sending hours, daily limits, follow-ups and the calendar use this clock. It is now ${show(Date.now(), { weekday: 'long', hour: 'numeric', minute: '2-digit' })}, ${zoneName()}.</p><div class="row"><select name="zone" aria-label="Time zone" style="width:auto">${opt('', 'Same as the computer it runs on', s.time_zone)}${Object.entries(s.zones || {}).map(([k, v]) => opt(k, v, s.time_zone)).join('')}</select><button>Save time zone</button></div></form>
      <section class="card"><div class="row"><h2 style="margin:0">Auto-approve</h2><span class="tag ${s.auto_approve ? 'active' : ''}">${s.auto_approve ? 'On' : 'Off'}</span></div><p style="margin-top:10px">${s.auto_approve ? 'Emails the AI writes for an import are approved and started without you, right away or 30 minutes after they are written.' : 'When this is on, emails the AI writes for an import are approved and started without you. Useful when you are busy.'}</p>
      <p class="soft">They still wait for you in Drafts if a fact is missing, if the AI wrote a number or a promise that is not in your product description, if someone is already in another campaign or got a campaign email in the last 30 days, or if more than 50 addresses are unchecked. Replies to customers always wait for you.</p>${s.auto_approve ? btn('auto', 'Turn off', { on: '' }) : btn('auto', 'Turn on', { on: 1 })}</section>`,
      mailboxes: `<section class="card"><h2>Mailboxes</h2>${boxes.map(b => `<div class="camp head"><div><strong>${esc(b.email)}</strong><div class="soft">Up to ${b.daily_limit} emails a day. Last checked ${when(b.last_sync)}.</div>${b.last_error ? `<div class="note bad">${esc(b.last_error)}</div>` : ''}</div><div class="row"><form class="row" data-form="limit" data-id="${b.id}"><input type="number" name="daily_limit" min="1" max="2000" required value="${b.daily_limit}" aria-label="Most emails per day from ${esc(b.email)}" style="width:92px"><button>Save limit</button></form>${btn('check', 'Test connection', { id: b.id })}${btn('rmbox', 'Remove', { id: b.id, email: b.email }, 'danger')}</div></div>`).join('') || '<p>No mailbox connected yet.</p>'}
      <details ${boxes.length ? '' : 'open'} style="margin-top:14px"><summary><strong>Connect a mailbox</strong></summary><form data-form="mailbox" style="margin-top:14px"><div class="grid">
      <label>Type<select name="provider" id="provider">${opt('gmail', 'Gmail')}${opt('webmail', 'Webmail (your domain)')}</select></label><label>Your name<input name="name" placeholder="Shown to customers"></label><label>Email address<input name="email" type="email" required></label><label><span id="pwlabel">Gmail app password</span><input name="password" type="password" autocomplete="off" required></label><label>Most emails per day<input name="daily_limit" type="number" value="150" min="1" max="2000" required></label></div>
      <p class="soft" id="gmailhelp">Gmail needs an app password, not your normal password. Turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.</p>
      <div class="grid" id="servers" hidden><label>SMTP server<input name="smtp_host" placeholder="mail.yourdomain.com"></label><label>SMTP port<input name="smtp_port" type="number" value="465"></label><label>IMAP server<input name="imap_host" placeholder="mail.yourdomain.com"></label><label>IMAP port<input name="imap_port" type="number" value="993"></label><label>Username (if different)<input name="username"></label></div>
      <button class="primary">Connect</button></form></details></section>`,
      services: `<section class="card"><h2>AI and address checks</h2>${keyForm('reoon', 'Reoon', s.reoon, 'Checks addresses before sending. When you start a check, your customers\' email addresses go to Reoon and use your credits.')}${keyForm('groq', 'Groq (free AI)', s.groq, 'Writes emails and drafts answers with GPT-OSS 120B, within Groq\'s free daily limits. The customer\'s name, company and messages are sent to Groq.')}${keyForm('claude', 'Claude (paid AI)', s.claude, 'Writes emails and drafts answers. The customer\'s name, company and messages are sent to Claude, and usage is charged to your Claude account.')}</section>`,
      blocked: `<section class="card"><h2>Never-email list</h2><p>Nobody on this list gets any email. Add an address, or a domain such as example.com to block everyone there.</p><form class="row" data-form="never"><input name="text" aria-label="Address or domain" placeholder="name@example.com or example.com" required style="min-width:280px"><button>Add</button></form>${never.length ? `<div class="row" style="margin-top:14px;max-height:200px;overflow:auto">${never.map(n => `<span class="tag">${esc(n.pattern)} ${btn('rmnever', 'Remove', { pattern: n.pattern }, 'link')}</span>`).join('')}</div>` : ''}</section>`,
      business: `<form class="card" data-form="settings"><h2>Your business</h2><p>Shown at the bottom of every campaign email.</p><div class="grid"><label>Business name<input name="business_name" value="${esc(s.business_name)}"></label><label>Postal address<input name="address" value="${esc(s.address)}"></label></div>
      <label>About your product or service<textarea name="about" rows="9" placeholder="What you sell, who it is for, prices, delivery, opening hours. The AI only uses facts written here.">${esc(s.about)}</textarea></label>
      <label class="check"><input type="checkbox" name="ai_replies" ${s.ai_replies ? 'checked' : ''}>Draft an answer to every new customer reply. Drafts wait for you and are never sent on their own.</label>
      <label>Public web address (once on your subdomain)<input name="public_url" placeholder="https://app.yourdomain.com" value="${esc(s.public_url)}"></label><p class="soft">Until this is filled in, customers unsubscribe by replying STOP. After that, emails include an unsubscribe link.</p><button class="primary">Save</button></form>`,
      people: team && `<section class="card"><h2>Invite someone</h2><p>They can see all customers and conversations, send emails and change settings. Only you can invite or remove people.</p><form class="row" data-form="invite"><input name="email" type="email" aria-label="Their email address" placeholder="name@company.com" required style="flex:1;min-width:220px;max-width:360px"><button class="primary">Create invitation link</button></form><div id="newlink" role="status" style="margin-top:14px"></div>
      ${team.invites.length ? `<h3>Waiting for an answer</h3>${team.invites.map(i => `<div class="camp head"><div><strong>${esc(i.email)}</strong><div class="soft">The link works until ${when(i.expires)}.</div></div><div class="row">${btn('newlink', 'New link', { email: i.email })}${btn('rminvite', 'Cancel', { id: i.id, email: i.email }, 'danger')}</div></div>`).join('')}` : ''}</section>
      <section class="card"><h2>Who can sign in</h2>${team.people.map(u => `<div class="camp head"><div><strong>${esc(u.name || u.email)}</strong> ${u.role === 'owner' ? '<span class="tag active">owner</span>' : ''}<div class="soft">${esc(u.email)}. Last activity ${when(u.seen)}.</div></div>${u.role === 'owner' ? '' : `<div class="row">${btn('newlink', 'New password link', { email: u.email })}${btn('rmperson', 'Remove', { id: u.id, email: u.email }, 'danger')}</div>`}</div>`).join('')}</section>`,
      account: `<section class="card bar"><div><strong>${esc(s.me.name || s.me.email)}</strong> ${s.me.role === 'owner' ? '<span class="tag active">owner</span>' : ''}<div class="soft">Signed in as ${esc(s.me.email)}. You will need your password to come back.</div></div>${btn('logout', 'Sign out')}</section><form class="card" data-form="password"><h2>Change password</h2><div class="grid"><label>Current password<input name="current" type="password" autocomplete="current-password" required></label><label>New password, at least 10 characters<input name="next" type="password" autocomplete="new-password" minlength="10" required></label></div><button>Change password</button></form>
      <section class="card"><h2>Activity</h2><p class="soft">Sign-ins, wrong passwords and important changes. If you see something nobody here did, change your password. That signs out your other devices.</p>${log.length ? `<div class="log"><table><thead><tr><th>When</th><th>What</th><th>Who and where</th></tr></thead><tbody>${log.map(l => `<tr><td>${when(l.at)}</td><td>${l.action === 'Wrong password' ? tag('failed') + ' ' : ''}${esc(l.action)}${l.detail ? `<div class="soft">${esc(l.detail)}</div>` : ''}</td><td>${l.who ? `<div class="clip">${esc(l.who)}</div>` : ''}<span class="soft">${l.ip === 'local' ? 'This computer' : esc(l.ip)}</span></td></tr>`).join('')}</tbody></table></div>` : '<p>Nothing yet.</p>'}</section>` };
    return head('Settings') + `<div class="tabs" role="navigation" aria-label="Settings sections">${Object.entries(TABS).map(([k, v]) => `<a href="#settings/${k}" ${k === tab ? 'class="on" aria-current="page"' : ''}>${v}</a>`).join('')}</div>` + parts[tab];
  },
};
let draftTimer;
const after = { customers() { if (importTo) { importTo = ''; actions.openimport(); } }, drafts() { clearTimeout(draftTimer); if ($('[data-writing]')) draftTimer = setTimeout(() => { if (location.hash === '#drafts') reload(); }, 4000); }, inbox() { const t = $('.reply textarea'); if (t) grow(t); toNewest(); },
  settings() { $('.tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'center' }); },
  calendar() {
    if (after.fromCell) { $(`[data-day="${calDay}"]`)?.focus({ preventScroll: true }); if (innerWidth <= 1000) $('#dayinfo').scrollIntoView({ block: 'nearest' }); }
    after.fromCell = false; if (editing || remind) openEventForm();
  },
  customer() { after.inbox(); clearInterval(chatTimer); chatTimer = setInterval(() => { if (!location.hash.startsWith('#customer/')) clearInterval(chatTimer); else if (!document.hidden) refreshChat().catch(() => {}); }, 10000); } };
const stepHtml = (s, i) => `<section class="card step"><div class="head" style="margin-bottom:12px"><h2 style="margin:0">${i ? 'Follow-up ' + i : 'First email'}</h2><div class="row">${btn('preview', 'Preview')}${i && !$('[data-locked="1"]') ? btn('rmstep', 'Remove', {}, 'danger') : ''}</div></div>
  ${i ? `<label>Days to wait after the previous email<input name="delay_days" type="number" min="1" max="90" value="${s.delay_days || 3}"></label>` : ''}<label>Subject${i ? ' (leave empty to reply in the same conversation)' : ''}<input name="subject" value="${esc(s.subject)}" ${i ? '' : 'required'}></label><label>Message<textarea name="body" rows="9" required>${esc(s.body)}</textarea></label></section>`;
const readSteps = () => $$('.step').map(e => ({ delay_days: Number($('[name=delay_days]', e)?.value || 0), subject: $('[name=subject]', e).value, body: $('[name=body]', e).value }));
// Splits off the copy of older emails that mail apps add under a reply. Only when nothing new is written below it.
function splitQuote(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').trimEnd().split('\n');
  for (let i = 1; i < lines.length; i++) {
    let cut = /^-{2,} ?Original Message ?-{2,}/i.test(lines[i]) || (/^From: ./.test(lines[i]) && /^(Sent|Date): ./.test(lines[i + 1] || ''));
    if (!cut && /^On ./.test(lines[i])) {
      const end = [i, i + 1, i + 2].find(n => /wrote:\s*$/.test((lines[n] || '').slice(-40)));
      cut = end !== undefined && end < lines.length - 1 && lines.slice(end + 1).every(l => !l.trim() || l.startsWith('>'));
    }
    const now = cut && lines.slice(0, i).join('\n').trimEnd();
    if (now) return [now, lines.slice(i).join('\n')];
  }
  return [lines.join('\n'), ''];
}
const bodyHtml = text => { const [now, old] = splitQuote(text); return `<pre>${esc(now)}</pre>${old ? `<details class="quote"><summary>Show earlier email</summary><pre>${esc(old)}</pre></details>` : ''}`; };
const grow = el => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 2 + 'px'; };
const msgsHtml = t => t.messages.map((m, i) => `${t.chat && m.thread_id !== t.messages[i - 1]?.thread_id ? `<div class="subj">Subject: ${esc(m.subject || '(no subject)')}</div>` : ''}<div class="msg ${m.direction}"><div class="row soft"><strong>${esc(m.direction === 'out' ? 'You' : t.name || m.from_addr)}</strong>${when(m.at)} ${['received', 'sent'].includes(m.status) ? '' : tag(m.status)}</div>${bodyHtml(m.body)}${m.error ? `<div class="note bad">${esc(m.error)}</div>` : ''}</div>`).join('') || '<div class="empty">No messages yet. Write the first one below.</div>';
const replyHtml = t => t.contact_status === 'unsubscribed' ? '<div class="reply soft">This customer has unsubscribed, so you cannot email them.</div>'
  : t.id ? `<form class="reply" data-form="reply" data-draft="${t.draft?.id || ''}">${t.draft?.ai ? '<div class="note">Written by AI. Check the facts before you send it.</div>' : ''}<textarea name="body" aria-label="Your message" placeholder="Write a message" rows="1" required>${esc(t.draft?.body)}</textarea><div class="row"><button class="primary">Send</button>${btn('savedraft', 'Save draft')}${t.messages.some(m => m.direction === 'in') ? btn('aireply', 'Draft with AI') : ''}</div></form>`
  : `<form class="reply" data-form="first"><input type="hidden" name="to" value="${esc(t.email)}">${t.boxes.length > 1 ? `<select name="mailbox_id" aria-label="Send from" style="margin-bottom:8px">${t.boxes.map(b => opt(b.id, b.email)).join('')}</select>` : `<input type="hidden" name="mailbox_id" value="${t.boxes[0]?.id || ''}">`}<input name="subject" aria-label="Subject" placeholder="Subject" required style="margin-bottom:8px"><textarea name="body" aria-label="Your message" placeholder="Write a message" rows="1" required></textarea><div class="row"><button class="primary">Send</button>${btn('savedraft', 'Save draft')}</div></form>`;
const threadHtml = t => { const who = [t.name, t.email, t.company].filter(Boolean), title = t.chat ? who.shift() : t.subject || '(no subject)';
  return `<header>${btn('go', 'Back', { to: t.chat ? 'customers' : 'inbox' }, 'back')}${face(t)}<div class="who"><h2 class="clip" title="${esc(title)}">${esc(title)}</h2><div class="soft clip">${esc(who.join(', '))} ${t.contact_status !== 'active' ? tag(t.contact_status) : ''}</div></div><div class="row">${t.chat ? btn('remindme', 'Remind me', { email: t.email }) + btn('chatsync', 'Check mail') : btn('unread', 'Mark unread', { id: t.id })}${t.contact_status === 'active' ? btn('unsub', 'Unsubscribe', { id: t.contact_id, email: t.email }) : ''}</div></header>
  <div class="msgs" tabindex="0" aria-label="Messages">${msgsHtml(t)}</div>
  ${replyHtml(t)}`; };
const toNewest = () => { const m = $('.msgs'), last = m?.lastElementChild; if (last) m.scrollTop = last.offsetTop - m.offsetTop - 12; }; // start of the newest message
// Adds new messages to an open customer chat and leaves the text being typed alone.
let chatTimer;
async function refreshChat() {
  const id = location.hash.match(/^#customer\/(\d+)$/)?.[1]; if (!id) return;
  const t = await api(`/contacts/${id}/chat`), key = x => x.messages.map(m => m.id + m.status).join();
  if (location.hash !== '#customer/' + id || !thread?.chat || thread.contact_id !== t.contact_id || key(t) === key(thread)) return;
  if (!thread.id || t.id !== thread.id || t.contact_status !== thread.contact_status) { if (!$('.reply textarea')?.value.trim()) return reload(); }
  thread.messages = t.messages; $('.msgs').innerHTML = msgsHtml(t); toNewest();
  if (t.messages.some(m => m.direction === 'in') && !$('[data-act=aireply]')) $('[data-form=reply] .row')?.insertAdjacentHTML('beforeend', btn('aireply', 'Draft with AI')); await api(`/contacts/${id}/read`, {}); badges();
}

function openEventForm() { const f = $('.evform'); if (!f) return; f.open = true; f.scrollIntoView({ block: 'nearest' }); $('[name=title]', f).focus(); }
const goDay = k => { if (location.hash === '#calendar/' + k) reload(); else location.hash = 'calendar/' + k; };
const findEvent = id => [...Object.values(calData.days).flatMap(d => d.events), ...calData.overdue].find(e => e.id == id);
// After an import: says what the emails are waiting for, and keeps it up to date while the page is open.
let watchTimer;
function whyWaiting(c) {
  const [label, colour, text] = campState(c), at = c.next?.at;
  if (c.ai_state === 'writing') return ['Writing the emails', 'paused', `The AI is writing the emails. This can take a minute.${c.ai_error ? ` It is trying again: ${c.ai_error}` : ''}`];
  if (c.ai_state) return ['Not sent', 'failed', `The emails could not be written: ${c.ai_error}`];
  if (c.status === 'draft' && !c.approved_at) return ['Not sent yet', 'paused', c.note ? `It was not approved automatically. ${c.note.replace(/^Needs a look\. /, '')}` : 'The emails are written and wait for your approval.'];
  if (newPeople(c)) return ['Needs your approval', 'paused', `${newPeople(c)} Nothing is sent to ${c.held === 1 ? 'them' : 'these people'} until you approve.`];
  return [c.status === 'running' && !c.reached && at > Date.now() + 60000 ? 'Not sent yet' : label, colour, (c.reached ? `${num(c.reached)} of ${people(c.people)} emailed. ` : '') + text + (c.note && c.status !== 'done' ? ` Reason: ${c.note.replace(/^Will retry in 15 minutes: /, '')}` : '')];
}
async function watchImport(id, last = '') {
  clearTimeout(watchTimer);
  const c = await api('/campaigns/' + id).catch(() => null), el = $('#importstatus'); if (!c || !el) return;
  const [label, colour, text] = whyWaiting(c), to = c.ai_state ? 'drafts' : c.status === 'draft' || newPeople(c) ? 'approve/' + id : 'details/' + id;
  if (last !== text) {
    el.innerHTML = `<div class="why"><span class="tag ${colour}">${esc(label)}</span><p>${esc(text)}</p>${c.ai_state === 'writing' ? '' : btn('go', c.ai_state ? 'Open Drafts' : to.startsWith('approve') ? 'Review and approve' : 'Open campaign', { to })}</div>`;
    if (last) toast(text, colour === 'failed');
  }
  watchTimer = setTimeout(() => watchImport(id, text), c.ai_state === 'writing' ? 3000 : c.next?.at < Date.now() + 90000 ? 4000 : 15000);
}

const actions = {
  calview({ v }) { calView = v; keep('calview', v); reload(); },
  calfilter({ k }) { calHide = calHide.includes(k) ? calHide.filter(x => x !== k) : [...calHide, k]; keep('calhide', calHide); reload(); },
  calmove({ d }) { goDay(calView === 'month' ? addMonths(calDay, Number(d)) : addDays(calDay, d * (calView === 'week' ? 7 : 60))); },
  caltoday() { goDay(calData.today); },
  addev() { if (editing) { editing = null; $('.evform').outerHTML = eventForm(); } openEventForm(); },
  editev({ id }) { editing = findEvent(id); remind = null; $('.evform').outerHTML = eventForm(); openEventForm(); },
  cancelev() { editing = remind = null; reload(); },
  async delev({ id }) { if (!await sure('Delete this date?')) return; await api(`/events/${id}/delete`, {}); editing = null; toast('Deleted.'); reload(); },
  remindme({ email }) { remind = email; editing = null; location.hash = 'calendar/' + addDays(dayAt(Date.now()), 1); },
  nofile() { const f = $('#importfile'); f.value = ''; $('#nofile').hidden = true; f.focus(); },
  openimport() { const d = $('#importbox'); d.open = true; d.scrollIntoView({ block: 'start' }); $('[name=file]', d).focus(); },
  go: d => { location.hash = d.to; }, compose: () => { location.hash = 'compose'; },
  async logout() { await api('/logout', {}); history.replaceState(null, '', '#signin'); gate(); },
  async newlink({ email }) { const r = await api('/invites', { email }); await route(); showLink(r); },
  async copylink() { const i = $('#invitelink'); i.select(); try { await navigator.clipboard.writeText(i.value); } catch { document.execCommand('copy'); } toast('Link copied.'); },
  async rminvite({ id, email }) { if (await sure(`Cancel the invitation for ${email}? The link stops working.`)) { await api(`/invites/${id}/remove`, {}); reload(); } },
  async rmperson({ id, email }) { if (await sure(`Remove ${email}? They are signed out at once and cannot come back without a new invitation. Customers and campaigns stay.`)) { await api(`/team/${id}/remove`, {}); toast('Removed.'); reload(); } },
  async start({ id }) { if (mode === 'live' && !await sure('Start sending real emails to your customers?')) return; const r = await api(`/campaigns/${id}/start`, {}); flyPlane(); toast(`Started. ${num(r.people)} customers to email.`); reload(); },
  async sendnow({ id }) { if (mode === 'live' && !await sure('Send without waiting? Real emails start going out now, a few minutes apart.')) return; await api(`/campaigns/${id}/send-now`, {}); flyPlane(); toast('The first email goes out within a minute.'); reload(); },
  async pause({ id }) { await api(`/campaigns/${id}/pause`, {}); toast('Paused.'); reload(); },
  async simulate({ id }) { const r = await api(`/campaigns/${id}/simulate`, {}); toast(r.sent ? `${r.sent} test emails recorded. Nothing was really sent.` : "Today's limit is already used."); reload(); },
  addstep() { $('#steps').insertAdjacentHTML('beforeend', stepHtml({}, $$('.step').length)); },
  rmstep(d, el) { const s = readSteps(); s.splice($$('.step').indexOf(el.closest('.step')), 1); $('#steps').innerHTML = s.map(stepHtml).join(''); },
  async preview(d, el) {
    const i = $$('.step').indexOf(el.closest('.step')), s = readSteps()[i];
    const p = await api('/preview', { ...s, list: $('[data-form=campaign] [name=list]').value }), gaps = Object.entries(p.gaps);
    $('#preview').innerHTML = `<section class="card" style="margin-top:16px"><h2>Preview for ${esc(p.to)}</h2>${gaps.map(([k, n]) => `<div class="note bad">${num(n)} of ${num(p.people)} customers have no "${esc(k)}". Add a fallback, for example {{${esc(k)}|there}}.</div>`).join('')}<strong>${esc(p.subject || 'Re: (previous subject)')}</strong><pre class="body">${esc(p.body)}</pre></section>`;
    $('#preview').scrollIntoView({ block: 'nearest' });
  },
  async heldyes({ id, last }) { const r = await api(`/campaigns/${id}/held`, { yes: true, last }); if (r.status === 'running') flyPlane(); toast(r.status === 'running' ? 'Approved. The first email goes out soon, in the sending hours.' : 'Approved. Press Resume when you are ready.'); location.hash = 'details/' + id; },
  async heldno({ id, last, n }) { if (!await sure(`Leave ${count(Number(n), 'person', 'people')} out of this campaign? They get nothing from it. They stay in Customers.`)) return; await api(`/campaigns/${id}/held`, { yes: false, last }); toast('Left out. Nothing was sent.'); location.hash = 'details/' + id; },
  async approve({ id, version }) { await api(`/campaigns/${id}/approve`, { version }); toast('Approved. Press Start when you are ready.'); location.hash = 'details/' + id; },
  async aiwrite() {
    if (readSteps().some(s => s.subject) && !await sure('Replace the emails below?')) return;
    toast('Writing. This can take a minute.');
    const r = await api('/ai/campaign', { goal: $('#goal').value });
    if (!$('#steps')) return;
    $('#steps').innerHTML = r.steps.map(stepHtml).join(''); toast('Done. Read each email and change anything you like.');
  },
  async aireply(d, el) {
    const box = $('textarea', el.closest('form')); if (box.value.trim() && !await sure('Replace what you have written?')) return;
    toast('Writing a draft.'); const r = await api('/ai/reply', { thread_id: thread.id }); box.value = r.body; grow(box); toast('Check the facts before you send it.');
  },
  refresh: () => reload(),
  async checkall() {
    const b = await api('/check/balance');
    if (!await sure(`Send ${num(b.unchecked)} email addresses to Reoon to be checked? You have ${num(b.daily)} daily and ${num(b.instant)} instant credits.`)) return;
    await api('/check', {}); toast('Check started. Large lists take a while.'); reload();
  },
  async override({ id }) { if (!await sure('This address was reported as bad. Email it anyway?')) return; await api(`/contacts/${id}/status`, { status: 'override' }); reload(); },
  async rmnever({ pattern }) { if (await sure(`Allow emails to ${pattern} again?`)) { await api('/never/remove', { pattern }); reload(); } },
  async ready() {
    const r = await api('/readiness');
    $('#ready').innerHTML = `<table style="margin-top:12px"><tbody>${r.checks.map(c => `<tr><td><span class="tag ${c.ok ? 'active' : c.ok === null ? 'paused' : 'failed'}">${c.ok ? 'OK' : c.ok === null ? 'Check yourself' : 'To do'}</span></td><td>${esc(c.label)}${c.fix ? `<div class="soft">${esc(c.fix)}</div>` : ''}</td></tr>`).join('')}</tbody></table><p class="soft" style="margin:10px 0 0">Clock on this computer: ${esc(r.time)}, ${esc(r.zone)}. Sending hours use this time.</p>`;
  },
  async delcust({ id, email }) { if (!await sure(`Delete ${email} and all their messages? This cannot be undone.`)) return; await api(`/contacts/${id}/delete`, {}); reload(); },
  async dellist({ list }) { if (!await sure(`Delete everyone in "${list}" and all their messages? This cannot be undone.`)) return; const r = await api('/lists/delete', { list }); cust = { q: '', status: '', list: '', page: 0 }; toast(`${num(r.deleted)} customers deleted.`); reload(); },
  async useai({ provider }) { await api('/ai/use', { provider }); reload(); },
  async rmkey({ service }) { if (await sure('Remove this key?')) { await api('/keys', { service, key: '' }); reload(); } },
  page({ d }) { cust.page += Number(d); reload(); },
  async unsub({ id, email }) { if (!await sure(`Stop all emails to ${email}? This cannot be undone here.`)) return; await api(`/contacts/${id}/status`, { status: 'unsubscribed' }); reload(); },
  async react({ id }) { await api(`/contacts/${id}/status`, { status: 'active' }); reload(); },
  async sync() { await api('/sync', {}); toast('Mail checked.'); reload(); },
  async chatsync() { await api('/sync', {}); await refreshChat(); toast('Mail checked.'); },
  async unread({ id }) { await api(`/threads/${id}/read`, { unread: true }); location.hash = 'inbox'; },
  async rewrite({ id }) { await api(`/campaigns/${id}/write`, {}); reload(); },
  async delcamp({ id }) { if (!await sure('Delete this campaign? Your customers and the messages already sent stay.')) return; await api(`/campaigns/${id}/delete`, {}); toast('Deleted.'); location.hash.startsWith('#details/') ? location.hash = 'campaigns' : reload(); },
  pick({ on }) { picking = !!on; picked = new Set(); reload(); scrollTo(0, 0); },
  async combine() {
    const keep = Number($('#keepcamp').value), all = campList.filter(c => picked.has(c.id)), c = all.find(c => c.id === keep);
    const goes = c.status === 'running' && all.every(x => ['running', 'done'].includes(x.status));
    if (!await sure(`Put these ${all.length} campaigns into "${campTitle(c)}"? This cannot be undone. ${goes ? 'It keeps running.' : 'Nothing is sent until you start or resume it.'}`)) return;
    const r = await api('/campaigns/combine', { ids: all.map(x => x.id), keep }); picking = false; picked = new Set();
    toast({ running: 'Combined. It keeps running.', paused: 'Combined and paused. Press Resume when you are ready.', draft: 'Combined. Review and approve it next.' }[r.status] || 'Combined.'); location.hash = 'details/' + keep;
  },
  async pausepicked() { for (const c of campList) if (picked.has(c.id) && c.status === 'running') await api(`/campaigns/${c.id}/pause`, {}); toast('Paused.'); reload(); },
  async delpicked() {
    const on = campList.filter(c => picked.has(c.id));
    if (!await sure(`Delete ${count(on.length, 'campaign', 'campaigns')}? No more emails are sent from them. Your customers and the messages already sent stay.`)) return;
    for (const c of on) { if (c.status === 'running') await api(`/campaigns/${c.id}/pause`, {}); await api(`/campaigns/${c.id}/delete`, {}); }
    picking = false; picked = new Set(); toast('Deleted.'); reload();
  },
  addpeople({ id }) { importTo = id; location.hash = 'customers'; },
  async copycamp({ id }) { const r = await api(`/campaigns/${id}/copy`, {}); toast('Copied. Choose who gets it, then save.'); location.hash = 'campaign/' + r.id; },
  anytime(d, el) { const f = el.closest('form'); f.start_hour.value = 0; f.end_hour.value = 24; $$('[name=days]', f).forEach(x => { x.checked = true; }); toast('Press Save times to apply this.'); },
  async deldraft({ id }) { if (!await sure('Delete this draft?')) return; await api(`/drafts/${id}/delete`, {}); reload(); },
  async savedraft(d, el) { const f = el.closest('form'), reply = f.dataset.form === 'reply', r = await api('/drafts', { ...formData(f), id: f.dataset.draft, ...(reply ? { thread_id: thread.id, to: thread.email, subject: 'Re: ' + thread.subject.replace(/^re:\s*/i, '') } : {}) }); f.dataset.draft = r.id; toast('Draft saved.'); badges(); },
  async approveall({ ids }) {
    const n = ids.split(',').length;
    if (!await sure(`Approve and start these ${n} campaigns without reading them? In live mode, real emails go out after 30 minutes. Any that fail the safety checks stay here.`)) return;
    const r = await api('/campaigns/approve-all', { ids: ids.split(',') }); reload();
    if (r.started) flyPlane();
    toast([r.started && `${num(r.started)} started. The first emails go out in 30 minutes or later.`, r.held && `${num(r.held)} held back. See the reason below.`].filter(Boolean).join(' ') || 'Nothing to approve.');
  },
  async auto({ on }) { if (on && !await sure('Turn on auto-approve? In live mode, AI-written emails for new imports will be sent to customers without you reading them first.')) return; await api('/auto', { on: !!on }); toast(on ? 'Auto-approve is on for new imports.' : 'Auto-approve is off.'); reload(); },
  async mode({ m }) { if (m === 'live' && !await sure('Go live? Campaigns you start after this will send real emails.')) return; await api('/mode', { mode: m }); reload(); },
  async check({ id }) { await api(`/mailboxes/${id}/check`, {}); toast('Sending and reading both work.'); },
  async rmbox({ id, email }) { if (await sure(`Remove ${email}? Your conversations stay.`)) { await api(`/mailboxes/${id}/remove`, {}); reload(); } },
};
function showLink({ token, email, reset }) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  $('#newlink').innerHTML = `<div class="note good"><strong>${reset ? 'New password link' : 'Invitation'} for ${esc(email)}</strong><div class="row" style="margin:10px 0"><input id="invitelink" readonly aria-label="Link" value="${esc(location.origin + '/#signup/' + token)}" style="flex:1;min-width:200px">${btn('copylink', 'Copy link', {}, 'primary')}</div>Send it to them yourself. It works once, for 7 days, and is not shown again.${local ? ' <strong>For now it only opens on this computer.</strong> Once the dashboard is on your web address, make the link there.' : ''}</div>`;
}
const base64 = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(new Error('The file could not be read. If it changed after you chose it, choose it again.')); r.readAsDataURL(file); });
const forms = {
  async login(f) { await api('/login', formData(f)); enter(); },
  async signup(f) { const { link, ...d } = formData(f); await api('/signup', { ...d, token: f.dataset.token || (/([\w-]{43})\/?\s*$/.exec(link || '') || [])[1] }); enter(); },
  async invite(f) { const r = await api('/invites', formData(f)); await route(); showLink(r); },
  async import(f) {
    const file = f.file.files[0];
    if (!file && !f.text.value.trim()) throw new Error('Choose a file or paste the emails first.');
    if (file && /\.xls$/i.test(file.name)) throw new Error('This is an old Excel file. In Excel choose Save As, then Excel Workbook (.xlsx).');
    if (file && !/\.(csv|txt|tsv|xlsx)$/i.test(file.name)) throw new Error('Choose an Excel (.xlsx) or CSV file.');
    if (file && !file.size) throw new Error('This file is empty. Add the emails, save it and choose it again.');
    if (file && file.size > 10e6) throw new Error('This file is over 10 MB. Split it into smaller files.');
    const r = await api('/contacts/import', { ...(file ? { file: await base64(file) } : { text: f.text.value }), list: f.list.value, consent: f.consent.checked, write: f.to.value === 'new', add_to: Number(f.to.value) || '', goal: f.goal.value, start: f.start.value, auto: !!f.auto?.checked });
    if (r.auto_on === false && (r.campaign || r.joined?.added || r.joined?.already)) { // it waits for the owner, so show it where they approve it
      importTo = ''; location.hash = 'drafts';
      const left = r.invalid + (r.joined ? r.joined.blocked : 0);
      return toast((r.again ? 'They already have the emails of that campaign, so the AI is writing new ones.' : r.campaign ? 'Imported. The AI is writing the emails.' : 'Imported.') + ' Nothing is sent until you approve it here.' + (left ? ` ${count(left, 'address was', 'addresses were')} left out: not valid or not allowed.` : ''));
    }
    const joinTo = Number(f.to.value) || 0, startNow = f.start.value === 'now'; importTo = ''; await route(); $('#importbox').open = true; const j = r.joined;
    $('#importresult').innerHTML = `<div class="note good" style="margin:14px 0 0">${num(r.added)} added, ${num(r.updated)} already here and updated, ${num(r.duplicates)} repeated in the file, ${num(r.invalid)} not valid${r.invalid ? ` (for example ${r.invalidExamples.map(esc).join(', ')})` : ''}.</div>` +
      (j ? `<div class="note" style="margin:10px 0 0">${count(j.added, 'person', 'people')} added to the campaign.${j.added && r.auto_on !== false ? { running: startNow ? '' : ' Their first email goes out after 30 minutes or later, so you have time to stop it.', paused: ' It is paused. Press Resume when you are ready.', draft: ' It still needs to be approved and started.' }[j.status] || '' : ''}${j.already ? ` ${j.already === 1 ? '1 is' : num(j.already) + ' are'} already in it, so nothing new is sent to them. To write to them again, import them with <strong>New campaign</strong>.` : ''}${j.busy ? ` ${num(j.busy)} left out, because they are in another campaign or got a campaign email in the last 30 days.` : ''}${j.blocked ? ` ${num(j.blocked)} left out, because they cannot be emailed.` : ''} <a href="#campaigns">Open Campaigns</a></div>` : '') + (r.campaign ? (r.emailedBefore ? `<div class="note" style="margin:10px 0 0">${num(r.emailedBefore)} of ${people(r.toEmail)} already got an email from you before.</div>` : '') : r.toEmail === 0 ? '<div class="note bad" style="margin:10px 0 0">No emails were written, because nobody in this file can be emailed.</div>' : !r.joined ? '<div class="note" style="margin:10px 0 0">Only saved. No email was written, because you chose "No campaign".' + (r.savedIn ? ` They are in the list <strong>${esc(r.savedIn)}</strong>, so they do not mix with a campaign draft that uses the other list.` : '') + '</div>' : '') + '<div id="importstatus" role="status"></div>';
    if (r.campaign || j?.added) watchImport(r.campaign || joinTo);
  },
  async plan(f) { const r = await api(`/campaigns/${f.dataset.id}/plan`, { ...formData(f), days: $$('[name=days]:checked', f).map(x => x.value) }); toast(r.released ? 'Times saved. The people who were waiting are emailed now, a few minutes apart.' : 'Times saved.'); reload(); },
  custsearch(f) { cust = { ...formData(f), page: 0 }; reload(); },
  inboxsearch(f) { inboxQ = f.q.value; reload(); },
  async campaign(f) { const d = formData(f), r = await api('/campaigns', { ...d, id: f.dataset.id, ramp: f.ramp.checked, days: $$('[name=days]:checked', f).map(x => x.value), steps: readSteps() }); toast('Campaign saved.'); location.hash = 'approve/' + r.id; },
  async reply(f) { const r = await api('/send', { body: f.body.value, thread_id: thread.id, draft_id: f.dataset.draft, mailbox_id: thread.mailbox_id }); flyPlane(); toast(r.test ? 'Recorded in test mode, not sent.' : 'Sent.'); reload(); },
  async first(f) { const r = await api('/send', formData(f)); flyPlane(); toast(r.test ? 'Recorded in test mode, not sent.' : 'Email sent.'); reload(); },
  async compose(f) { const r = await api('/send', { ...formData(f), draft_id: f.dataset.draft }); flyPlane(); toast(r.test ? 'Recorded in test mode, not sent.' : 'Email sent.'); inboxFilter = 'sent'; location.hash = 'inbox/' + r.thread_id; },
  async mailbox(f) { await api('/mailboxes', formData(f)); toast('Mailbox connected.'); reload(); },
  async limit(f) { await api(`/mailboxes/${f.dataset.id}/limit`, formData(f)); toast('Limit saved.'); reload(); },
  async timezone(f) { await api('/timezone', { zone: f.zone.value }); toast('Saved. Running campaigns use this time zone from now on.'); reload(); },
  async event(f) { const d = formData(f); await api('/events', { ...d, id: f.dataset.id }); editing = remind = null; toast('Saved.'); goDay(d.day); },
  async never(f) { await api('/never', { text: f.text.value }); toast('Added.'); reload(); },
  async key(f) { await api('/keys', { service: f.dataset.service, key: f.key.value }); toast('Connected.'); reload(); },
  async password(f) { await api('/password', formData(f)); f.reset(); toast('Password changed. Your other devices are signed out.'); },
  async settings(f) { await api('/settings', formData(f)); toast('Saved.'); },
};
async function guard(el, fn) { if (el?.disabled) return; if (el) el.disabled = true; try { await fn(); } catch (e) { toast(e.message, true); } finally { if (el) el.disabled = false; } }
document.addEventListener('click', e => { if (e.target.closest('.day')) after.fromCell = true; const b = e.target.closest('[data-act]'); if (b && !b.classList.contains('off')) guard(b, () => actions[b.dataset.act](b.dataset, b)); });
document.addEventListener('submit', e => { const f = e.target; if (!f.dataset.form) return; e.preventDefault(); guard(e.submitter, () => forms[f.dataset.form](f)); });
document.addEventListener('change', e => {
  const x = e.target, say = p => p.catch(err => toast(err.message, true));
  if (x.id === 'range') { const p = period(); keep('range', { id: x.value, from: p.from, to: p.to }); say(showActivity()); }
  if ((x.id === 'rfrom' || x.id === 'rto') && isDay(x.value)) { const p = period(); p[x.id.slice(1)] = x.value; if (p.from <= p.to) { keep('range', p); say(showActivity()); } else toast('The first date must be before the last date.', true); }
  if (x.id === 'caljump' && isDay(x.value)) goDay(x.value);
  if (x.dataset.done) say(api(`/events/${x.dataset.done}/done`, { done: x.checked }).then(reload));
  if (x.id === 'showpw') $$('.gate input[name=password], .gate input[name=current]').forEach(i => i.type = x.checked ? 'text' : 'password');
  if (x.id === 'importfile') $('#nofile').hidden = !x.files.length;
  if (x.id === 'importto') { $('#goalbox').hidden = x.value !== 'new'; $('#joinhint').hidden = !Number(x.value); const a = $('#autobox'); if (a) a.hidden = x.value !== 'new'; $('#startbox').hidden = !(a && (Number(x.value) || x.value === 'new')); }
  if (x.dataset.pick) { picked[x.checked ? 'add' : 'delete'](Number(x.dataset.pick)); $('#pickbar').innerHTML = pickBar(); }
  if (e.target.id === 'ifilter') { inboxFilter = e.target.value; reload(); }
  if (e.target.id === 'provider') { const g = e.target.value === 'gmail'; $('#servers').hidden = g; $('#gmailhelp').hidden = !g; $('#pwlabel').textContent = g ? 'Gmail app password' : 'Mailbox password'; }
});
window.addEventListener('hashchange', () => { if (!$('.shell') || location.hash.startsWith('#signup/')) return gate(); if (!location.hash.startsWith('#calendar')) editing = remind = null; route(); });
gate();
document.addEventListener('input', e => { if (e.target.matches('.reply textarea')) grow(e.target); });

import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { all, get, run, tx, setting, setSetting, isLive, unseal } from './db.js';
import { render, stopContact, isBlocked, ALLOWED, FILE_ORDER } from './contacts.js';

export const DAY = 86400000;
const COUNTED = "('sent','sending','unknown','bounced')";
export const startOfDay = now => new Date(now).setHours(0, 0, 0, 0);
export class UserError extends Error {}

export function transport(m) {
  const local = ['127.0.0.1', 'localhost'].includes(m.smtp_host);
  return nodemailer.createTransport({
    host: m.smtp_host, port: m.smtp_port, secure: m.smtp_port === 465, requireTLS: m.smtp_port !== 465 && !local,
    auth: { user: m.username, pass: unseal(m.secret) },
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000, disableFileAccess: true, disableUrlAccess: true,
  });
}

const sentSince = (col, id, since, live) => get(
  `SELECT COUNT(*) n FROM messages WHERE direction='out' AND at>=? AND ${col}=? AND status ${live ? 'IN ' + COUNTED : "='test'"}`, since, id).n;

export function allowance(c, now, live = isLive()) {
  let limit = Math.min(100, c.daily_limit);
  if (c.ramp) {
    const days = get(`SELECT COUNT(DISTINCT localday(at)) n FROM messages
      WHERE campaign_id=? AND at<? AND status ${live ? 'IN ' + COUNTED : "='test'"}`, c.id, startOfDay(now)).n;
    limit = Math.min(limit, 20 + 10 * days);
  }
  let left = limit - sentSince('campaign_id', c.id, startOfDay(now), live);
  if (live && c.mailbox_id) {
    const m = get('SELECT daily_limit FROM mailboxes WHERE id=?', c.mailbox_id);
    left = Math.min(left, m.daily_limit - sentSince('mailbox_id', c.mailbox_id, startOfDay(now), true));
  }
  return Math.max(0, left);
}

export function inWindow(c, now) {
  const d = new Date(now);
  return c.days.split(',').includes(String(d.getDay())) && d.getHours() >= c.start_hour && d.getHours() < c.end_hour;
}

/** When a running campaign sends next, and what it is waiting for: '' (nothing), 'hours', 'followup', 'limit' or 'pace'. */
export function nextSend(c, now = Date.now()) {
  const first = get(`SELECT e.due_at d, e.next_step s FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? AND e.status='active' AND ${ALLOWED} ORDER BY e.due_at, e.next_step LIMIT 1`, c.id);
  if (!first) return { at: null, why: '' };
  const due = first.d;
  let at = Math.max(now, due, c.next_send_at), why = at === now ? '' : due >= c.next_send_at ? (first.s ? 'followup' : 'safety')
    : get('SELECT 1 x FROM messages WHERE campaign_id=? LIMIT 1', c.id) ? 'pace' : 'safety'; // before its first email, only the wait after an automatic approval holds it back
  if (startOfDay(at) === startOfDay(now) && !allowance(c, now)) { at = new Date(now).setHours(24, 0, 0, 0); why = 'limit'; }
  for (let i = 0; i < 9 && !inWindow(c, at); i++) { // move to today's opening time, or else to the next day
    const open = new Date(at).setHours(c.start_hour, 0, 0, 0);
    at = at < open && inWindow(c, open) ? open : new Date(at).setHours(24, 0, 0, 0);
    if (['', 'pace', 'safety'].includes(why)) why = 'hours';
  }
  return { at, why };
}

const nextEnrollment = (c, now) => get(`SELECT e.* FROM enrollments e JOIN contacts k ON k.id=e.contact_id
  WHERE e.campaign_id=? AND e.status='active' AND e.due_at<=? AND ${ALLOWED}
  ORDER BY e.next_step DESC, e.id LIMIT 1`, c.id, now);

export function footer(contact) {
  const base = setting('public_url').replace(/\/+$/, '');
  const who = [setting('business_name'), setting('address')].filter(Boolean).join(', ');
  return `\n\n--\n${who ? who + '\n' : ''}` + (base ? `Unsubscribe: ${base}/u/${contact.token}` : 'To stop these emails, reply STOP.');
}

function newMessageId(from) { return `<${crypto.randomUUID()}@${from.split('@')[1] || 'maildesk.test'}>`; }

/** What did a failed SMTP attempt mean? Decides between bounce, retry and pausing. */
export function classify(e) {
  const code = e.responseCode, text = `${e.response || ''} ${e.message}`;
  if (e.code === 'EAUTH') return 'pause';
  if (!code) return e.command === 'DATA' ? 'unknown' : 'retry'; // lost connection mid-message: may have been delivered
  if (code < 500) return 'retry';
  if (e.command === 'RCPT TO' && /5\.1\.[0-36]|user unknown|no such user|does not exist|mailbox (unavailable|not found)|invalid recipient/i.test(text)) return 'bounce';
  return 'pause';
}

async function deliver(m, msg, headers = {}) {
  const t = transport(m);
  try {
    await t.sendMail({ from: { name: m.name || '', address: m.email }, to: { name: '', address: msg.to_addr }, subject: msg.subject, text: msg.body,
      messageId: msg.message_id, inReplyTo: msg.refs ? msg.refs.split(' ').at(-1) : undefined, references: msg.refs || undefined, headers });
  } finally { t.close(); }
}

function threadRefs(threadId) {
  return all("SELECT message_id FROM messages WHERE thread_id=? AND message_id IS NOT NULL AND status NOT IN ('failed','test') ORDER BY at, id", threadId)
    .map(r => r.message_id).slice(-20).join(' ');
}

function insertOut(x) {
  const r = run(`INSERT INTO messages(thread_id,mailbox_id,campaign_id,enrollment_id,step,direction,message_id,refs,from_addr,to_addr,subject,body,status,at)
    VALUES(?,?,?,?,?,'out',?,?,?,?,?,?,?,?)`, x.thread_id, x.mailbox_id ?? null, x.campaign_id ?? null, x.enrollment_id ?? null, x.step ?? null,
    x.message_id, x.refs, x.from_addr, x.to_addr, x.subject, x.body, x.status, x.at);
  run('UPDATE threads SET last_at=? WHERE id=?', x.at, x.thread_id);
  return Number(r.lastInsertRowid);
}

async function sendStep(c, e, now, live) {
  const steps = all('SELECT * FROM steps WHERE campaign_id=? ORDER BY position', c.id);
  const step = steps[e.next_step], next = steps[e.next_step + 1];
  const contact = get('SELECT * FROM contacts WHERE id=?', e.contact_id);
  const m = c.mailbox_id ? get('SELECT * FROM mailboxes WHERE id=?', c.mailbox_id) : null;
  // The database is advanced before the network call, so a crash can never send the same step twice.
  const { id, msg } = tx(() => {
    let thread = e.thread_id && get('SELECT * FROM threads WHERE id=?', e.thread_id);
    let subject = render(step.subject, contact).replace(/\s+/g, ' ').trim();
    if (thread && !subject) subject = 'Re: ' + thread.subject;
    if (!thread) {
      const r = run('INSERT INTO threads(contact_id,mailbox_id,subject,last_at) VALUES(?,?,?,?)', contact.id, c.mailbox_id, subject, now);
      thread = { id: Number(r.lastInsertRowid) };
    }
    const from = m?.email || 'test@maildesk.test';
    const msg = { thread_id: thread.id, mailbox_id: c.mailbox_id, campaign_id: c.id, enrollment_id: e.id, step: e.next_step,
      message_id: newMessageId(from), refs: threadRefs(thread.id), from_addr: from, to_addr: contact.email, subject,
      body: render(step.body, contact) + footer(contact), status: live ? 'sending' : 'test', at: now };
    const id = insertOut(msg);
    run('UPDATE enrollments SET thread_id=?, next_step=next_step+1, status=?, due_at=? WHERE id=?',
      thread.id, next ? 'active' : 'done', next ? now + next.delay_days * DAY : 0, e.id);
    return { id, msg };
  });
  if (!live) return 'test';

  const base = setting('public_url').replace(/\/+$/, '');
  const headers = { 'List-Unsubscribe': (base ? `<${base}/u/${contact.token}>, ` : '') + `<mailto:${m.email}?subject=unsubscribe>` };
  if (base) headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  try {
    await deliver(m, msg, headers);
    run("UPDATE messages SET status='sent' WHERE id=?", id);
    run("UPDATE campaigns SET note='' WHERE id=?", c.id);
    return 'sent';
  } catch (err) {
    const kind = classify(err), text = String(err.message).slice(0, 300);
    run('UPDATE messages SET status=?, error=? WHERE id=?', kind === 'unknown' ? 'unknown' : kind === 'bounce' ? 'bounced' : 'failed', text, id);
    if (kind === 'bounce') stopContact(contact.id, 'bounced');
    if (kind === 'retry' || kind === 'pause') {
      run("UPDATE enrollments SET next_step=?, due_at=?, status='active' WHERE id=? AND status IN ('active','done')", e.next_step, now + 15 * 60000, e.id);
      // A retry keeps the status: the owner may have pressed Pause while this email was being sent.
      run("UPDATE campaigns SET status=CASE ? WHEN 'pause' THEN 'paused' ELSE status END, note=?, next_send_at=? WHERE id=?", kind,
        (kind === 'pause' ? 'Paused because the mail server refused: ' : 'Will retry in 15 minutes: ') + text, now + 15 * 60000, c.id);
    }
    return kind;
  }
}

function guardBounces(c) {
  const r = get(`SELECT COUNT(*) n, SUM(status='bounced') b FROM messages WHERE campaign_id=? AND id>? AND direction='out' AND status IN ${COUNTED}`, c.id, c.bounce_from);
  if (r.n >= 50 && r.b / r.n > 0.05) {
    run("UPDATE campaigns SET status='paused', note=? WHERE id=?", `Paused to protect your sender reputation: ${r.b} of ${r.n} emails bounced. Clean the list before resuming.`, c.id);
    return true;
  }
}

function finishIfDone(c) {
  if (get(`SELECT 1 x FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? AND e.status='active' AND ${ALLOWED} LIMIT 1`, c.id)) return false;
  run("UPDATE campaigns SET status='done', note='' WHERE id=?", c.id);
  return true;
}

// Addresses reserved for examples. Real mail to them always bounces.
const FAKE = /[@.](example\.(com|org|net)|example|test|invalid|localhost)$/i;

let busy = false, stopping = false;
export const isBusy = () => busy;
/** Lets the email being sent finish, then stops. */
export async function stop() { stopping = true; for (let i = 0; i < 800 && busy; i++) await new Promise(r => setTimeout(r, 100)); }
export async function tick(now = Date.now()) {
  if (busy || stopping) return;
  busy = true;
  try {
    for (const { id } of all("SELECT id FROM campaigns WHERE status='running'")) {
      if (stopping) break;
      // Read again each time: it may have been paused or edited while another campaign was sending.
      const c = get("SELECT * FROM campaigns WHERE id=? AND status='running' AND approved_at IS NOT NULL", id);
      if (!c) continue;
      const live = isLive();
      if (finishIfDone(c) || (live && guardBounces(c))) continue;
      if (!inWindow(c, now) || c.next_send_at > now) continue;
      const left = allowance(c, now, live);
      if (!left) continue;
      const e = nextEnrollment(c, now);
      if (!e) continue;
      const step = get('SELECT subject,body FROM steps WHERE campaign_id=? AND position=?', c.id, e.next_step), hole = step && missingWords(step);
      if (hole) { run("UPDATE campaigns SET status='paused', approved_at=NULL, note=? WHERE id=?", hole, c.id); continue; }
      // Spread what is left of today's quota over what is left of today's window.
      const end = new Date(now).setHours(c.end_hour, 0, 0, 0);
      const gap = Math.max(60000, (end - now) / left * (0.6 + Math.random() * 0.5));
      run('UPDATE campaigns SET next_send_at=? WHERE id=?', Math.round(now + gap), c.id);
      await sendStep(c, e, now, live);
    }
  } finally { busy = false; }
}

/** Test mode only: record one full day's sending immediately. */
export async function simulateDay(id, now = Date.now()) {
  if (isLive()) throw new UserError('Simulation is only available in test mode.');
  if (busy) throw new UserError('Busy, please try again.');
  busy = true;
  try {
    const c = get('SELECT * FROM campaigns WHERE id=?', id);
    if (c?.status !== 'running') throw new UserError('Start the campaign first.');
    let n = 0, e;
    for (let left = allowance(c, now, false); left > 0 && (e = nextEnrollment(c, now)); left--) { await sendStep(c, e, now, false); n++; }
    finishIfDone(c);
    return n;
  } finally { busy = false; }
}

// Left by the AI where it did not know a fact. Must never reach a customer.
export const GAP = /\[(ADD|write)\b/i;
// What stays behind when only the [ADD: ...] part is deleted: "arrives in  days", "measures\ and".
const HOLE = /[a-z,] {2,}[a-z]|[a-z]\\(?=\s)/i;
// The same with the spaces tidied up. These can also be normal English, so they are only pointed out.
const ODD = /\b(?:within|measures|policy of|policy is|costs|size of) (?:and|or|if|but|so)\b|\barrives? in days\b|\bcomes in a size\b/i;
const near = (s, re) => { for (const t of [s.subject, s.body]) { const m = re.exec(t || ''); if (m) return t.slice(Math.max(0, m.index - 25), m.index + 30).replace(/\n/g, ' ').trim(); } return ''; };
/** Says where words are missing in an email, or ''. */
export function missingWords(s) { const x = near(s, HOLE); return x && `Words are missing near "${x}". Edit that sentence.`; }
export function oddWords(s) { const x = near(s, HOLE) || near(s, ODD); return x && `Words may be missing near "${x}".`; }

/** Records the owner's approval of exactly the version they were shown. */
export function approveCampaign(id, version) {
  const c = get('SELECT * FROM campaigns WHERE id=?', id);
  if (!c || !['draft', 'paused'].includes(c.status)) throw new UserError('This campaign cannot be approved now.');
  if (c.version !== version) throw new UserError('This campaign was changed after you opened it. Reload and check it again.');
  const steps = all('SELECT subject,body FROM steps WHERE campaign_id=?', id);
  if (c.ai_state === 'writing') throw new UserError('The emails are still being written. Please wait a moment.');
  if (!steps.length) throw new UserError('This campaign has no emails yet.');
  if (steps.some(s => GAP.test(s.subject + s.body))) throw new UserError('Fill in the [ADD: ...] parts before approving.');
  const hole = steps.map(missingWords).find(Boolean);
  if (hole) throw new UserError(hole);
  run("UPDATE campaigns SET approved_at=?, note=CASE status WHEN 'paused' THEN '' ELSE note END WHERE id=?", Date.now(), id);
}

export function startCampaign(id) {
  const c = get('SELECT * FROM campaigns WHERE id=?', id);
  if (!c) throw new UserError('Campaign not found.');
  if (!c.approved_at) throw new UserError('Approve this campaign first.');
  const hole = all('SELECT subject,body FROM steps WHERE campaign_id=?', id).map(missingWords).find(Boolean);
  if (hole) throw new UserError(hole);
  if (isLive()) {
    if (!c.mailbox_id) throw new UserError('Choose a sending mailbox for this campaign first.');
    if (!setting('business_name') || !setting('address')) throw new UserError('Add your business name and address in Settings first. They go in the email footer.');
  }
  return tx(() => {
    if (c.status === 'draft') {
      run(`INSERT OR IGNORE INTO enrollments(campaign_id,contact_id) SELECT ?, k.id FROM contacts k WHERE ${ALLOWED}
        AND (?='' OR k.id IN (SELECT contact_id FROM contact_lists WHERE list=?)) ORDER BY ${FILE_ORDER}`, id, c.list, c.list, c.list);
    }
    const n = get(`SELECT COUNT(*) n FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? AND e.status='active' AND ${ALLOWED}`, id).n;
    if (!n) throw new UserError('There are no customers left to email in this campaign.');
    if (isLive() && all("SELECT k.email FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? AND e.status='active'", id).some(r => FAKE.test(r.email)))
      throw new UserError('This list contains sample addresses such as example.com. Delete them before sending real emails.');
    run("UPDATE campaigns SET status='running', note='', next_send_at=0, bounce_from=(SELECT COALESCE(MAX(id),0) FROM messages) WHERE id=?", id);
    return n;
  });
}

const AUTO_DELAY = 30 * 60000; // time for the owner to read or stop it
const figures = t => (t.match(/\d[\d.,]*/g) || []).map(n => n.replace(/,/g, '').replace(/\.0*$/, ''));
/** SQL: this person (k) is in another campaign, or got a campaign email lately. Its values: this campaign's id, and since when. */
export const RECENT = `(EXISTS(SELECT 1 FROM enrollments x JOIN campaigns o ON o.id=x.campaign_id WHERE x.contact_id=k.id AND (x.status='held' OR (x.status='active' AND o.status IN ('running','paused'))) AND o.id<>?)
    OR EXISTS(SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id WHERE t.contact_id=k.id AND m.campaign_id IS NOT NULL AND m.status IN ${COUNTED} AND m.at>?))`;
/** A reason to leave AI-written emails for the owner, or '' when they may go out unread. */
function doubt(c) {
  const steps = all('SELECT subject,body FROM steps WHERE campaign_id=?', c.id), text = steps.map(s => s.subject + '\n' + s.body).join('\n');
  const facts = [setting('about'), c.ai_goal, setting('business_name'), setting('address')].join('\n'), known = new Set(figures(facts));
  if (GAP.test(text)) return 'A fact is missing. Fill in the [ADD: ...] parts.';
  const words = steps.map(oddWords).find(Boolean);
  if (words) return words;
  const odd = figures(text).find(n => !known.has(n));
  if (odd) return `The emails contain the number ${odd}, which is not in your product description.`;
  const claim = ['free', 'guarantee', 'discount', 'refund', 'warranty', 'cure', 'certified'].find(w => new RegExp('\\b' + w, 'i').test(text) && !new RegExp('\\b' + w, 'i').test(facts));
  if (claim) return `The emails say "${claim}", which is not in your product description.`;
  const who = `FROM contacts k JOIN contact_lists l ON l.contact_id=k.id WHERE l.list=? AND ${ALLOWED}`;
  if (!c.list) return 'It goes to all customers, not to one list.';
  const again = get(`SELECT COUNT(*) n ${who} AND ${RECENT}`, c.list, c.id, Date.now() - 30 * DAY).n;
  if (again) return `${again} of these people are already in another campaign, or got a campaign email in the last 30 days.`;
  const unchecked = get(`SELECT COUNT(*) n ${who} AND k.verify=''`, c.list).n;
  if (unchecked > 50) return `${unchecked} addresses have not been checked yet. Check them in Customers first.`;
  return '';
}
/** Approves and starts a draft unless something is doubtful; then the reason is kept for the owner. The first email waits 30 minutes, unless the owner chose to send right away. */
function startIfSafe(c, wait = AUTO_DELAY) {
  let why = doubt(c);
  if (!why) try { approveCampaign(c.id, c.version); startCampaign(c.id); } catch (e) { if (!(e instanceof UserError)) throw e; why = e.message; }
  if (why) run('UPDATE campaigns SET approved_at=NULL, note=? WHERE id=?', 'Needs a look. ' + why, c.id);
  else run('UPDATE campaigns SET next_send_at=? WHERE id=?', wait && Date.now() + wait, c.id);
  return !why;
}
/** For an owner who switched auto-approve on: runs as soon as the AI has written the emails of an import. */
export function autoApprove(id) {
  const c = get('SELECT * FROM campaigns WHERE id=?', id);
  if (setting('auto_approve') !== '1' || c?.auto !== 1 || c.status !== 'draft' || c.ai_state || !startIfSafe(c, c.start_now ? 0 : AUTO_DELAY)) return false;
  run('UPDATE campaigns SET auto=2 WHERE id=?', id);
  return true;
}
/** The "Approve all" button: only the drafts the owner had on screen. */
export function approveAll(ids) {
  const out = { started: 0, held: 0 };
  for (const id of new Set(ids)) {
    const c = get("SELECT * FROM campaigns WHERE id=? AND status='draft' AND approved_at IS NULL AND ai_state=''", id);
    if (c) out[startIfSafe(c) ? 'started' : 'held']++;
  }
  return out;
}

/** Ends the wait of everyone who has not had the first email yet. Follow-ups keep their days, and a mail server problem keeps its pause. */
export function releaseWaiting(id) {
  if (get('SELECT status s FROM campaigns WHERE id=?', id)?.s !== 'running') throw new UserError('Start or resume this campaign first.');
  tx(() => {
    run("UPDATE enrollments SET due_at=0 WHERE campaign_id=? AND status='active' AND next_step=0", id);
    run("UPDATE campaigns SET next_send_at=0 WHERE id=? AND note=''", id);
  });
}
/** True when these new sending times open a campaign that is closed right now. */
export const opensNow = (old, now = Date.now()) => { const c = get('SELECT * FROM campaigns WHERE id=?', old.id); return c.status === 'running' && !inWindow(old, now) && inWindow(c, now); };

/** A campaign that can take more people. */
export function openCampaign(id) {
  const c = get('SELECT * FROM campaigns WHERE id=?', id);
  if (!c) throw new UserError('Campaign not found.');
  if (c.ai_state) throw new UserError('The emails of this campaign are not written yet. Please wait a moment.');
  return c;
}
/** Adds people to a campaign, so they get the same emails. Anyone it would be too much for is left out. With hold, they get nothing until the owner approves them. */
export function addPeople(id, ids, now = Date.now(), wait = AUTO_DELAY, hold = false) {
  const c = openCampaign(id), out = { added: 0, already: 0, busy: 0, blocked: 0 };
  tx(() => {
    for (const k of new Set(ids)) {
      const p = get(`SELECT k.id, k.email, (${ALLOWED}) ok FROM contacts k WHERE k.id=?`, k);
      if (!p?.ok || (isLive() && FAKE.test(p.email))) { out.blocked++; continue; }
      if (c.status === 'draft' ? !c.list || get('SELECT 1 x FROM contact_lists WHERE contact_id=? AND list=?', k, c.list) : get('SELECT 1 x FROM enrollments WHERE campaign_id=? AND contact_id=?', id, k)) { out.already++; continue; }
      // With hold, the owner sees a warning and decides.
      if (!hold && get(`SELECT 1 x FROM enrollments e JOIN campaigns o ON o.id=e.campaign_id WHERE e.contact_id=? AND (e.status='held' OR (e.status='active' AND o.status IN ('running','paused')))
        UNION SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id WHERE t.contact_id=? AND m.campaign_id IS NOT NULL AND m.status IN ${COUNTED} AND m.at>?`, k, k, now - 30 * DAY)) { out.busy++; continue; }
      if (c.status === 'draft') run('INSERT INTO contact_lists VALUES(?,?)', k, c.list);
      else run('INSERT INTO enrollments(campaign_id,contact_id,due_at,status) VALUES(?,?,?,?)', id, k, hold || !wait ? 0 : now + wait, hold ? 'held' : 'active');
      out.added++;
    }
    if (out.added && hold) { // the approval did not cover these people
      if (c.status === 'draft') run('UPDATE campaigns SET approved_at=NULL, version=version+1 WHERE id=?', id);
      return;
    }
    // Sending right away also skips the pause between two emails, but not the one after a mail server problem.
    if (out.added && !wait) run("UPDATE campaigns SET next_send_at=0 WHERE id=? AND status='running' AND note=''", id);
    // A finished campaign waits for the owner to press Resume.
    if (out.added && c.status === 'done') run("UPDATE campaigns SET status='paused', next_send_at=0, note='' WHERE id=?", id);
  });
  return { ...out, status: get('SELECT status s FROM campaigns WHERE id=?', id).s };
}

/** The owner's answer about people added while auto-approve was off. `last` is the newest one on the page the owner read, so nobody added later slips through. */
export function answerHeld(id, last, yes) {
  const c = openCampaign(id), who = "campaign_id=? AND status='held' AND id<=?";
  if (!yes) return { people: run(`DELETE FROM enrollments WHERE ${who}`, id, last).changes, status: c.status };
  if (!c.approved_at) throw new UserError('The emails of this campaign were changed. Approve them first.');
  const people = tx(() => {
    const n = run(`UPDATE enrollments SET status='active', due_at=0 WHERE ${who}`, id, last).changes;
    if (!n) throw new UserError('These people were already approved or left out.');
    run("UPDATE campaigns SET next_send_at=0 WHERE id=? AND status='running' AND note=''", id);
    if (c.status === 'done') run("UPDATE campaigns SET status='paused', note='' WHERE id=?", id);
    return n;
  });
  if (c.status === 'done') startCampaign(id); // it had only stopped because nobody was left
  return { people, status: get('SELECT status s FROM campaigns WHERE id=?', id).s };
}

/** Puts the people of several campaigns into one. They keep their progress, get its emails from now on, and nobody is in it twice. */
export function combine(ids, keep) {
  if (busy) throw new UserError('An email is being sent. Please try again in a moment.');
  const k = openCampaign(keep), others = [...new Set(ids)].filter(id => id !== keep).map(openCampaign);
  if (!others.length) throw new UserError('Choose at least two campaigns.');
  if ([k, ...others].some(c => c.status === 'draft' && !c.list)) throw new UserError('A draft for all customers cannot be combined with other campaigns.');
  if (k.status === 'draft' && others.some(c => c.status !== 'draft')) throw new UserError('Use the emails of a campaign that has already started, not of a draft.');
  const steps = get('SELECT COUNT(*) n FROM steps WHERE campaign_id=?', keep).n;
  if (!steps) throw new UserError('This campaign has no emails yet.');
  return tx(() => {
    for (const c of others) {
      if (k.status === 'draft') run('INSERT OR IGNORE INTO contact_lists SELECT contact_id, ? FROM contact_lists WHERE list=? ORDER BY rowid', k.list, c.list);
      else if (c.status === 'draft') run(`INSERT OR IGNORE INTO enrollments(campaign_id,contact_id) SELECT ?, k.id FROM contacts k JOIN contact_lists l ON l.contact_id=k.id WHERE l.list=? AND ${ALLOWED} ORDER BY l.rowid`, keep, c.list);
      for (const e of all('SELECT * FROM enrollments WHERE campaign_id=?', c.id)) {
        const same = get('SELECT * FROM enrollments WHERE campaign_id=? AND contact_id=?', keep, e.contact_id);
        if (!same) run('UPDATE enrollments SET campaign_id=? WHERE id=?', keep, e.id);
        else {
          const far = e.next_step > same.next_step ? e : same, ended = ['replied', 'stopped', 'done'].find(s => s === e.status || s === same.status);
          run('UPDATE enrollments SET thread_id=?, next_step=?, due_at=?, status=? WHERE id=?', far.thread_id, far.next_step, Math.max(e.due_at, same.due_at), ended || ([e, same].some(x => x.status === 'active') ? 'active' : 'held'), same.id);
          run('UPDATE messages SET enrollment_id=? WHERE enrollment_id=?', same.id, e.id);
          run('DELETE FROM enrollments WHERE id=?', e.id);
        }
      }
      run('UPDATE messages SET campaign_id=? WHERE campaign_id=?', keep, c.id);
      run('DELETE FROM campaigns WHERE id=?', c.id);
    }
    if (k.status === 'draft') { run("UPDATE campaigns SET approved_at=NULL, auto=0, note='', version=version+1 WHERE id=?", keep); return { status: 'draft' }; }
    run("UPDATE enrollments SET status='done', due_at=0 WHERE campaign_id=? AND status='active' AND next_step>=?", keep, steps);
    // It keeps running only if all of them were: people from a paused campaign must not get emails by surprise.
    const active = get("SELECT COUNT(*) n FROM enrollments WHERE campaign_id=? AND status='active'", keep).n, still = [k, ...others].every(c => c.status === 'running' || c.status === 'done') && k.status === 'running';
    const status = !active ? 'done' : still ? 'running' : 'paused';
    // The latest start time counts, so the 30 minutes after an automatic approval are kept.
    run('UPDATE campaigns SET status=?, next_send_at=?, version=version+1 WHERE id=?', status, Math.max(...[k, ...others].map(c => c.next_send_at)), keep);
    return { status };
  });
}

/** Changing mode pauses everything, and going live discards test sends so those customers get the real email. */
export function setMode(mode) {
  if (busy) throw new UserError('An email is being sent. Please try again in a moment.');
  tx(() => {
    run("UPDATE campaigns SET status='paused' WHERE status='running'");
    if (mode === 'live') {
      for (const r of all("SELECT enrollment_id id, MIN(step) step FROM messages WHERE status='test' AND enrollment_id IS NOT NULL GROUP BY enrollment_id")) {
        run("UPDATE enrollments SET next_step=?, due_at=0, status='active' WHERE id=? AND status IN ('active','done')", r.step, r.id);
        run("UPDATE campaigns SET status='paused' WHERE status='done' AND id=(SELECT campaign_id FROM enrollments WHERE id=?)", r.id);
      }
      run("DELETE FROM messages WHERE status='test'");
      run('UPDATE enrollments SET thread_id=NULL WHERE thread_id NOT IN (SELECT thread_id FROM messages)');
      run('DELETE FROM drafts WHERE thread_id IS NOT NULL AND thread_id NOT IN (SELECT thread_id FROM messages)');
      run('DELETE FROM threads WHERE id NOT IN (SELECT thread_id FROM messages)');
    }
    setSetting('mode', mode);
  });
}

/** One email written by hand: a reply in a thread, or a new conversation. */
export async function sendManual({ thread_id, contact, mailbox_id, subject, body }) {
  const live = isLive(), now = Date.now();
  // A conversation whose mailbox was removed continues from the first one that is still connected.
  const m = (mailbox_id && get('SELECT * FROM mailboxes WHERE id=?', mailbox_id)) || (thread_id && get('SELECT * FROM mailboxes ORDER BY id LIMIT 1')) || null;
  if (live && !m) throw new UserError('Choose a mailbox to send from.');
  if (contact.status === 'unsubscribed') throw new UserError('This customer has unsubscribed, so the email was not sent.');
  if (live && FAKE.test(contact.email)) throw new UserError('This is a sample address, so the email was not sent.');
  if (isBlocked(contact.email)) throw new UserError('This address is on your never-email list, so the email was not sent.');
  if (GAP.test(subject + body)) throw new UserError('Fill in the [ADD: ...] parts before sending.');
  if (live && sentSince('mailbox_id', m.id, startOfDay(now), true) >= m.daily_limit) throw new UserError("This mailbox has reached today's limit.");
  const { id, msg } = tx(() => {
    if (!thread_id) thread_id = Number(run('INSERT INTO threads(contact_id,mailbox_id,subject,last_at) VALUES(?,?,?,?)', contact.id, m?.id ?? null, subject, now).lastInsertRowid);
    if (m) run('UPDATE threads SET mailbox_id=? WHERE id=?', m.id, thread_id);
    const from = m?.email || 'test@maildesk.test';
    const msg = { thread_id, mailbox_id: m?.id, message_id: newMessageId(from), refs: threadRefs(thread_id), from_addr: from,
      to_addr: contact.email, subject, body, status: live ? 'sending' : 'test', at: now };
    return { id: insertOut(msg), msg };
  });
  if (live) {
    try { await deliver(m, msg); run("UPDATE messages SET status='sent' WHERE id=?", id); }
    catch (e) {
      run('UPDATE messages SET status=?, error=? WHERE id=?', classify(e) === 'unknown' ? 'unknown' : 'failed', String(e.message).slice(0, 300), id);
      throw new UserError('Not sent: ' + e.message);
    }
  }
  return thread_id;
}

/** Sends interrupted by a crash may or may not have gone out: flag them, never repeat them. */
export function recover() {
  run("UPDATE campaigns SET status='paused', note='Please approve this campaign to continue.' WHERE status='running' AND approved_at IS NULL");
  run("UPDATE messages SET status='unknown', error='The app stopped while sending. Check your Sent folder.' WHERE status='sending'");
}

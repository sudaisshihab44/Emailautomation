// Dates: what was sent, what is planned, and the owner's own meetings and reminders.
import { all, get, run, isLive } from './db.js';
import { ALLOWED } from './contacts.js';
import { allowance, startOfDay, UserError } from './engine.js';

const pad = n => String(n).padStart(2, '0');
export const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** Midnight of a YYYY-MM-DD day on the business's clock. */
export function dayStart(key) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(key)), d = m && new Date(+m[1], m[2] - 1, +m[3]);
  if (!d || dayKey(d) !== key) throw new UserError('Choose a valid date.');
  return d.getTime();
}
const plus = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); }; // safe when clocks change
function range(from, to, max) {
  const a = dayStart(from), b = dayStart(to);
  if (a > b) throw new UserError('The first date must be before the last date.');
  if (plus(a, max) <= b) throw new UserError(`Choose at most ${max} days.`);
  return [a, plus(b, 1)];
}
const OUT = () => isLive() ? "('sent','sending','unknown','bounced')" : "('test')";
/** Emails sent and replies received per day: { '2026-12-30': { sent, replies } } */
function history(a, z) {
  const out = {};
  for (const r of all(`SELECT localday(at) day, SUM(direction='out') sent, SUM(direction='in') replies FROM messages
    WHERE at>=? AND at<? AND ((direction='out' AND status IN ${OUT()}) OR (direction='in' AND status='received')) GROUP BY day`, a, z)) out[r.day] = { sent: r.sent, replies: r.replies };
  return out;
}

/** The chart on Today: single days up to a month, then weeks, then months. */
export function activity(from, to) {
  const [a, z] = range(from, to, 731), h = history(a, z), days = Math.round((z - a) / 864e5), unit = days <= 31 ? 'day' : days <= 190 ? 'week' : 'month', bars = [];
  for (let t = a, i = 0; t < z; t = plus(t, 1), i++) {
    const key = dayKey(t), x = h[key];
    if (!bars.length || unit === 'day' || (unit === 'week' && i % 7 === 0) || (unit === 'month' && key.endsWith('-01'))) bars.push({ from: key, to: key, sent: 0, replies: 0 });
    const b = bars.at(-1); b.to = key; b.sent += x?.sent || 0; b.replies += x?.replies || 0;
  }
  return { unit, bars, sent: bars.reduce((n, b) => n + b.sent, 0), replies: bars.reduce((n, b) => n + b.replies, 0) };
}

/**
 * The most each running campaign will send per day until `z`, using the same rules as the sender:
 * sending days and hours, daily limits, warm-up, the mailbox limit, and follow-ups before first emails.
 * People who reply or opt out drop out, so real numbers can be lower.
 */
export function forecast(z, now = Date.now()) {
  const plan = {}, live = isLive(), today = startOfDay(now), last = Math.min(z, plus(today, 400));
  const boxes = Object.fromEntries(all('SELECT id, daily_limit FROM mailboxes').map(m => [m.id, m.daily_limit]));
  const camps = all("SELECT * FROM campaigns WHERE status='running' AND approved_at IS NOT NULL ORDER BY id").map(c => ({ c,
    delays: all('SELECT delay_days FROM steps WHERE campaign_id=? ORDER BY position', c.id).map(s => s.delay_days),
    // people waiting, grouped by which email is next and the day it is due
    wait: all(`SELECT e.next_step step, MAX(e.due_at, ?) due, COUNT(*) n FROM enrollments e JOIN contacts k ON k.id=e.contact_id
      WHERE e.campaign_id=? AND e.status='active' AND ${ALLOWED} GROUP BY e.next_step, localday(MAX(e.due_at, ?))`, now, c.id, now).map(g => ({ step: g.step, day: startOfDay(g.due), n: g.n })),
    sentDays: c.ramp ? get(`SELECT COUNT(DISTINCT localday(at)) n FROM messages WHERE campaign_id=? AND at<? AND status IN ${OUT()}`, c.id, today).n : 0,
    sentToday: get(`SELECT COUNT(*) n FROM messages WHERE campaign_id=? AND direction='out' AND at>=? AND status IN ${OUT()}`, c.id, today).n }));
  for (let day = today; day < last && camps.some(x => x.wait.length); day = plus(day, 1)) {
    const box = { ...boxes }, first = day === today;
    for (const x of camps) {
      const { c } = x, open = Math.max(new Date(day).setHours(c.start_hour, 0, 0, 0), first ? now : 0, c.next_send_at), close = new Date(day).setHours(c.end_hour, 0, 0, 0);
      let sent = 0;
      if (c.days.split(',').includes(String(new Date(day).getDay())) && open < close) {
        let left = first ? allowance(c, now, live) : Math.min(100, c.daily_limit, c.ramp ? 20 + 10 * x.sentDays : 100);
        left = Math.min(left, Math.ceil((close - open) / 60000)); // at most one a minute
        if (live && !first && c.mailbox_id) left = Math.min(left, box[c.mailbox_id] ?? 0);
        x.wait.sort((p, q) => q.step - p.step || p.day - q.day);
        for (const g of [...x.wait]) {
          const n = g.day <= day ? Math.min(left, g.n) : 0; if (!n) continue;
          g.n -= n; left -= n; sent += n;
          if (g.step + 1 < x.delays.length) x.wait.push({ step: g.step + 1, day: plus(day, x.delays[g.step + 1]), n });
        }
        x.wait = x.wait.filter(g => g.n);
        if (sent) { (plan[dayKey(day)] ||= []).push({ id: c.id, n: sent }); if (c.mailbox_id in box) box[c.mailbox_id] -= sent; }
      }
      if (sent || (first && x.sentToday)) x.sentDays++;
    }
  }
  return plan;
}

const EVENTS = `SELECT v.*, k.email, k.name FROM events v LEFT JOIN contacts k ON k.id=v.contact_id`;
export function calendar(from, to) {
  const [a, z] = range(from, to, 100), h = history(a, z), plan = forecast(z), days = {};
  const at = k => days[k] ||= { sent: 0, replies: 0, planned: [], events: [] };
  for (const [k, x] of Object.entries(h)) Object.assign(at(k), x);
  for (const [k, x] of Object.entries(plan)) if (k >= from) at(k).planned = x;
  for (const e of all(`${EVENTS} WHERE v.day>=? AND v.day<=? ORDER BY v.day, v.time='', v.time, v.id`, from, to)) at(e.day).events.push(e);
  return { today: dayKey(Date.now()), days };
}
export function dayMessages(key) {
  const a = dayStart(key);
  return all(`SELECT m.id, m.direction, m.subject, m.at, m.status, m.campaign_id, k.id contact_id, k.name, k.email FROM messages m JOIN threads t ON t.id=m.thread_id JOIN contacts k ON k.id=t.contact_id
    WHERE m.at>=? AND m.at<? AND ((m.direction='out' AND m.status IN ${OUT()}) OR (m.direction='in' AND m.status='received')) ORDER BY m.direction='out', m.at DESC LIMIT 200`, a, plus(a, 1));
}
/** Today's dates and reminders still open from earlier days. */
export const dueCount = () => { const t = dayKey(Date.now()); return get("SELECT COUNT(*) n FROM events WHERE done=0 AND (day=? OR (day<? AND kind='reminder'))", t, t).n; };
export const overdue = () => { const t = dayKey(Date.now()); return all(`${EVENTS} WHERE v.done=0 AND v.kind='reminder' AND v.day<? ORDER BY v.day LIMIT 50`, t); };
export function saveEvent(b) {
  const text = v => typeof v === 'string' ? v : '';
  const title = text(b.title).trim().slice(0, 200), time = text(b.time), email = text(b.email).trim().toLowerCase(), id = Number(b.id) || 0;
  if (!title) throw new UserError('Say what this date is for.');
  dayStart(text(b.day));
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserError('Choose a valid time.');
  const k = email ? get('SELECT id FROM contacts WHERE email=?', email) : null;
  if (email && !k) throw new UserError('No customer has that email address.');
  const v = [title, b.day, time, b.kind === 'meeting' ? 'meeting' : 'reminder', k?.id ?? null, text(b.note).trim().slice(0, 2000)];
  if (!id) return Number(run('INSERT INTO events(title,day,time,kind,contact_id,note,created) VALUES(?,?,?,?,?,?,?)', ...v, Date.now()).lastInsertRowid);
  if (!run('UPDATE events SET title=?, day=?, time=?, kind=?, contact_id=?, note=? WHERE id=?', ...v, id).changes) throw new UserError('That date no longer exists.');
  return id;
}

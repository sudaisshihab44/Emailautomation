// CSV files the owner can open in Excel.
import { all } from './db.js';

// A leading quote stops spreadsheet programs from running a cell as a formula.
const cell = v => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
export const toCsv = rows => '\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n');

const pad = n => String(n).padStart(2, '0');
const time = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** What the customer typed, without the copy of our email that mail apps add below it. */
export function newText(body) {
  const lines = String(body || '').replace(/\r\n/g, '\n').trim().split('\n');
  const quote = i => /^-{2,} ?Original Message ?-{2,}/i.test(lines[i]) || (/^From: ./.test(lines[i]) && /^(Sent|Date): ./.test(lines[i + 1] || ''))
    || (/^On ./.test(lines[i]) && lines.slice(i, i + 3).some(l => /wrote:\s*$/.test(l)));
  const end = lines.findIndex((l, i) => i && quote(i));
  return (end > 0 ? lines.slice(0, end) : lines).filter(l => !l.startsWith('>')).join('\n').trim();
}

/** Everyone who answered, newest reply first, with the whole conversation. Automatic replies do not count. */
export function repliesCsv() {
  const people = all(`SELECT k.id, k.email, k.name, k.company, k.status, COUNT(*) replies, MIN(m.at) first, MAX(m.at) last FROM messages m JOIN threads t ON t.id=m.thread_id JOIN contacts k ON k.id=t.contact_id
    WHERE m.direction='in' AND m.status='received' GROUP BY k.id ORDER BY last DESC, k.id`);
  return toCsv([['email', 'name', 'company', 'status', 'replies', 'first_reply', 'last_reply', 'campaigns', 'last_message', 'conversation'], ...people.map(p => {
    const msgs = all(`SELECT m.direction, m.status, m.at, m.body, m.subject, c.name campaign FROM messages m JOIN threads t ON t.id=m.thread_id LEFT JOIN campaigns c ON c.id=m.campaign_id
      WHERE t.contact_id=? AND m.status NOT IN ('failed','bounced') ORDER BY m.at, m.id`, p.id);
    const talk = msgs.map(m => `[${time(m.at)}] ${m.direction === 'in' ? 'Customer' : 'You'}: ${newText(m.body)}`).join('\n\n');
    return [p.email, p.name, p.company, p.status, p.replies, time(p.first), time(p.last), [...new Set(msgs.map(m => m.campaign).filter(Boolean))].join('; '),
      newText(msgs.findLast(m => m.direction === 'in' && m.status === 'received')?.body), talk.length > 32000 ? '(earlier messages left out)\n' + talk.slice(-31900) : talk]; // Excel allows 32,767 characters in a cell
  })]);
}

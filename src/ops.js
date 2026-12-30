import { DatabaseSync } from 'node:sqlite';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import { inUSA } from './timezone.js';
import { DATA_DIR, db, all, get, setting, isLive } from './db.js';

/** Two copies on the same data could email people twice. The system frees this lock if the app crashes. */
let lock;
export function lockData() {
  lock = new DatabaseSync(path.join(DATA_DIR, 'lock.db'));
  try { lock.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE'); }
  catch { console.error('Social Ops is already running with this data folder. Stop the other copy first.'); process.exit(1); }
}

const BACKUPS = path.join(DATA_DIR, 'backups');
const list = () => fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter(f => /^maildesk-\d{4}-\d\d-\d\d\.db$/.test(f)).sort() : [];
/** One backup a day, newest 14 kept. */
export function backup(now = new Date()) {
  const p = n => String(n).padStart(2, '0'), name = `maildesk-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.db`;
  if (list().includes(name)) return false;
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const file = path.join(BACKUPS, name), tmp = file + '.tmp';
  fs.rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  fs.renameSync(tmp, file); // only complete backups get the real name
  for (const old of list().slice(0, -14)) fs.rmSync(path.join(BACKUPS, old));
  return true;
}

const PUBLIC_MAIL = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com'];
// Some computers name a DNS server Node cannot use, so public ones are asked when the normal one gives no answer.
const publicDns = ['1.1.1.1', '8.8.8.8'].map(ip => { const r = new dns.Resolver({ timeout: 4000, tries: 2 }); r.setServers([ip]); return r; });
/** TXT records of a name: a list, empty when there are none, or null when nobody could answer. */
export async function txt(name, servers = [dns, ...publicDns]) {
  for (const s of servers)
    try { return (await s.resolveTxt(name)).map(r => r.join('')); }
    catch (e) { if (['ENODATA', 'ENOTFOUND'].includes(e.code)) return []; }
  return null;
}

/** What still stands between this installation and real use. ok: true, false, or null when it cannot be known. */
export async function readiness() {
  const out = [], add = (label, ok, fix) => out.push({ label, ok, fix: ok === true ? '' : fix });
  const boxes = all('SELECT email,last_sync,last_error FROM mailboxes'), url = setting('public_url');
  add('Mailbox connected', boxes.length > 0, 'Connect one under Mailboxes.');
  for (const b of boxes) add(`Reading mail from ${b.email}`, !b.last_error && b.last_sync > Date.now() - 10 * 60000, b.last_error || 'Mail has not been checked in the last 10 minutes.');
  for (const d of new Set(boxes.map(b => b.email.split('@')[1]).filter(d => !PUBLIC_MAIL.includes(d)))) {
    const [root, dm] = await Promise.all([txt(d), txt('_dmarc.' + d)]);
    const spf = root?.filter(r => /^v=spf1(\s|$)/i.test(r));
    add(`SPF record for ${d}`, spf ? spf.length === 1 : null, !spf ? 'Could not look this up. Try again.' : spf.length ? 'There is more than one SPF record. Merge them into one.' : 'Add the SPF record from your email host.');
    add(`DMARC record for ${d}`, dm ? dm.some(r => /^v=DMARC1/i.test(r)) : null, dm ? `Add a TXT record named _dmarc, for example: v=DMARC1; p=none; rua=mailto:you@${d}` : 'Could not look this up. Try again.');
    add(`DKIM signature for ${d}`, null, 'Cannot be seen from here. Send yourself an email in Gmail, open Show original, and check that DKIM says PASS.');
  }
  add('Business name and postal address', !!setting('business_name') && !!setting('address'), 'Fill these in under Your business. They go in every campaign email.');
  add('Time zone chosen', !!setting('time_zone'), 'Choose the business\'s time zone under Sending, so emails go out during its working hours.');
  add('Public web address with HTTPS', !!url, 'Put the app on your subdomain, then save the address under Your business. Unsubscribe links need it.');
  add('Recent backup', list().length > 0 && fs.statSync(path.join(BACKUPS, list().at(-1))).mtimeMs > Date.now() - 2 * 86400000, 'No backup in the last two days. Check the server log and free disk space.');
  add('A real email has been sent', !!get("SELECT 1 x FROM messages WHERE direction='out' AND status='sent' LIMIT 1"), 'Go live with a small list of your own addresses first.');
  add('A real reply has been received', !!get("SELECT 1 x FROM messages WHERE direction='in' LIMIT 1"), 'Reply to one of those emails and press Check mail.');
  return { checks: out, live: isLive(), time: new Date().toLocaleString(inUSA() ? 'en-US' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }), zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

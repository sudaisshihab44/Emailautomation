import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, all, get, run, tx, setting, setSetting, isLive, seal } from './db.js';
import { importContacts, addContact, validEmail, render, stopContact, deleteContacts, ALLOWED, FILE_ORDER, BAD } from './contacts.js';
import { toCsv, repliesCsv } from './exports.js';
import * as reoon from './reoon.js';
import * as ai from './ai.js';
import * as ops from './ops.js';
import * as engine from './engine.js';
import * as cal from './calendar.js';
import * as sec from './security.js';
import * as accounts from './accounts.js';
import * as tz from './timezone.js';
import { imapClient, syncAll } from './inbox.js';
const { UserError } = engine, { isLocal, visitor } = sec;

ops.lockData();
const app = express();
app.disable('x-powered-by');
app.use(sec.headers, sec.httpsOnly);

app.get('/healthz', (req, res) => { get('SELECT 1 x'); res.json({ ok: true }); }); // for uptime monitors

// ---------- Public unsubscribe page. GET only asks, because mail scanners open every link. ----------
const page = html => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Unsubscribe</title><link rel="stylesheet" href="/style.css"><main class="gate"><div class="card">${html}</div></main>`;
app.use('/u', sec.limit(60));
app.get('/u/:token', (req, res) => {
  if (!get('SELECT 1 x FROM contacts WHERE token=?', req.params.token)) return res.status(404).send(page('<h1>Link not recognised</h1>'));
  res.send(page('<h1>Stop these emails?</h1><p>You will not receive any more emails from us.</p><form method="post"><button class="primary">Unsubscribe</button></form>'));
});
app.post('/u/:token', (req, res) => {
  const c = get('SELECT id FROM contacts WHERE token=?', req.params.token);
  if (c) stopContact(c.id, 'unsubscribed');
  res.send(page('<h1>You are unsubscribed</h1><p>We will not email you again.</p>'));
});

// ---------- Sign in and sign up ----------
// ADMIN_PASSWORD proves who may make the owner's account on a new server.
if (process.env.ADMIN_PASSWORD && !accounts.anyone() && !setting('password')) {
  if (process.env.ADMIN_PASSWORD.length < 10 || process.env.ADMIN_PASSWORD === 'change-this-to-a-long-password') { console.error('ADMIN_PASSWORD must be your own password of at least 10 characters. Change it and start again.'); process.exit(1); }
  setSetting('password', accounts.hash(process.env.ADMIN_PASSWORD));
}
const cookie = req => /(?:^|;\s*)md=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
// Failed logins are counted per visitor, so a stranger cannot lock the owner out.
const failsByIp = new Map();

app.use('/api', sec.limit(600), sec.sameSiteOnly, (req, res, next) => {
  // Requiring JSON stops other websites from submitting forms to this app.
  if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'JSON required' });
  next();
});
app.use('/api', (req, res, next) => { res.set('X-Time-Zone', tz.current()); next(); }); // the browser shows times on the same clock
app.get('/api/session', (req, res) => { const setup = !accounts.anyone(); res.json({ ok: !!accounts.byToken(cookie(req)), setup, proof: setup && accounts.hasOldPassword() }); });
const small = express.json({ limit: '10kb' });
/** Ten wrong tries block this visitor for 15 minutes. Returns a function that counts one, or nothing when blocked. */
function tries(req, res) {
  const now = Date.now(), ip = visitor(req);
  for (const [k, t] of failsByIp) { const keep = t.filter(x => x > now - 15 * 60000); keep.length ? failsByIp.set(k, keep) : failsByIp.delete(k); }
  const fails = failsByIp.get(ip) || [];
  if (fails.length >= 10) return void res.status(429).json({ error: 'Too many attempts. Wait 15 minutes.' });
  return () => failsByIp.set(ip, [...fails, now]);
}
function welcome(req, res, user, action) {
  res.cookie('md', accounts.open(user.id), { httpOnly: true, sameSite: 'strict', secure: !isLocal(req), maxAge: 7 * engine.DAY });
  sec.log(visitor(req), action, '', user.email);
  res.json({ ok: true });
}
app.post('/api/login', small, (req, res) => {
  const wrong = tries(req, res); if (!wrong) return;
  const email = plain(req.body?.email), user = accounts.check(email, plain(req.body?.password));
  if (!user) { wrong(); sec.log(visitor(req), 'Wrong password', accounts.known(email) || ''); return res.status(401).json({ error: 'Wrong email or password.' }); }
  welcome(req, res, user, 'Signed in');
});
// The invitation travels in the body and after the # of the link, so it never lands in a server log.
app.post('/api/invitation', small, (req, res) => {
  const wrong = tries(req, res); if (!wrong) return;
  const i = accounts.readInvite(plain(req.body?.token));
  if (!i) { wrong(); return res.status(404).json({ error: 'This invitation has expired or was already used. Ask the owner for a new one.' }); }
  res.json({ email: i.email, reset: i.reset });
});
app.post('/api/signup', small, (req, res) => {
  const wrong = tries(req, res); if (!wrong) return;
  const b = req.body || {}, pw = plain(b.password);
  if (accounts.anyone()) {
    if (!accounts.readInvite(plain(b.token))) { wrong(); return res.status(403).json({ error: 'You need an invitation to sign up. Ask the owner for a link.' }); }
    if (b.email != null && plain(b.email).trim().toLowerCase() !== accounts.readInvite(plain(b.token)).email) { wrong(); return res.status(403).json({ error: 'This invitation is for another email address.' }); }
    const user = accounts.useInvite(plain(b.token), plain(b.name), pw);
    return welcome(req, res, user, user.reset ? 'Chose a new password' : 'Signed up');
  }
  if (accounts.hasOldPassword()) {
    if (!accounts.same(plain(b.current), setting('password'))) { wrong(); sec.log(visitor(req), 'Wrong password'); return res.status(403).json({ error: 'The current dashboard password is wrong.' }); }
  } else if (!isLocal(req)) return res.status(403).json({ error: 'Set ADMIN_PASSWORD on the server and restart to finish setup.' });
  welcome(req, res, accounts.createOwner(plain(b.email), plain(b.name), pw), 'Created the owner account');
});
// Tells pages left open during an update that they are out of date (see route() in app.js).
const VERSION = crypto.createHash('sha256').update(fs.readFileSync(path.resolve(import.meta.dirname, '../public/app.js'))).update(fs.readFileSync(import.meta.filename)).digest('hex').slice(0, 12);
app.use('/api', (req, res, next) => { res.set('X-App-Version', VERSION); next(); });
app.use('/api', (req, res, next) => (req.user = accounts.byToken(cookie(req))) ? next() : res.status(401).json({ error: 'Please sign in.' }));
// These cost money, send email or connect to other servers.
app.post(/^\/api\/(ai\/(campaign|reply)|send|sync|keys|check|password|invites|mailboxes(\/\d+\/check)?|campaigns\/\d+\/(write|simulate))\/?$/i, sec.limit(30));
app.use('/api/contacts/import', express.json({ limit: '15mb' }));
app.use('/api', express.json({ limit: '1mb' }), sec.cleanBody, sec.record);

const api = express.Router();
app.use('/api', api);
api.param('id', (req, res, next, id) => /^\d{1,15}$/.test(id) ? next() : res.status(400).json({ error: 'That request is not valid.' }));
const plain = v => v == null || typeof v === 'object' ? '' : String(v), number = v => Number(plain(v)); // objects and lists count as empty
const int = (v, lo, hi, label) => { const n = number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new UserError(`${label} must be a whole number from ${lo} to ${hi}.`); return n; };
const str = (v, max = 500) => plain(v).trim().slice(0, max);
const oneLine = (v, max) => str(v, max).replace(/[\r\n]+/g, ' ');

api.post('/logout', (req, res) => { run('DELETE FROM sessions WHERE token=?', sec.fingerprint(cookie(req))); res.clearCookie('md').json({ ok: true }); });

api.post('/password', (req, res) => { accounts.changePassword(req.user.id, plain(req.body.current), plain(req.body.next), cookie(req)); res.json({ ok: true }); });
// Only the owner decides who gets in.
const ownerOnly = (req, res, next) => req.user.role === 'owner' ? next() : res.status(403).json({ error: 'Only the owner can do this.' });
api.get('/team', ownerOnly, (req, res) => res.json(accounts.team()));
api.post('/invites', ownerOnly, (req, res) => res.json(accounts.invite(plain(req.body.email))));
api.post('/invites/:id/remove', ownerOnly, (req, res) => { run('DELETE FROM invites WHERE id=?', req.params.id); res.json({ ok: true }); });
api.post('/team/:id/remove', ownerOnly, (req, res) => { accounts.removePerson(Number(req.params.id)); res.json({ ok: true }); });
api.get('/log', (req, res) => res.json(all('SELECT at,ip,action,detail,who FROM audit ORDER BY id DESC LIMIT 200')));
api.get('/readiness', async (req, res) => res.json(await ops.readiness()));

// Emails to approve, or people added to a campaign while auto-approve was off.
const TO_APPROVE = "((c.approved_at IS NULL AND c.status IN ('draft','paused')) OR EXISTS(SELECT 1 FROM enrollments e WHERE e.campaign_id=c.id AND e.status='held'))";
// ---------- Today ----------
api.get('/today', (req, res) => {
  const now = Date.now(), sod = engine.startOfDay(now);
  res.json({ mode: setting('mode', 'test'), today: cal.dayKey(now), dates: cal.dueCount(),
    sentToday: get(`SELECT COUNT(*) n FROM messages WHERE direction='out' AND status IN ${isLive() ? "('sent','sending','unknown','bounced')" : "('test')"} AND at>=?`, sod).n,
    repliesToday: get("SELECT COUNT(*) n FROM messages WHERE direction='in' AND status='received' AND at>=?", sod).n,
    unread: get('SELECT COUNT(*) n FROM threads WHERE unread=1').n, drafts: get(`SELECT (SELECT COUNT(*) FROM drafts) + (SELECT COUNT(*) FROM campaigns c WHERE ${TO_APPROVE}) n`).n,
    contacts: get(`SELECT COUNT(*) n, SUM(status='active') active, SUM(status='unsubscribed') unsubscribed, SUM(status='bounced') bounced, SUM(verify IN ${BAD}) bad FROM contacts`),
    campaigns: campaigns().filter(c => ['running', 'paused'].includes(c.status)).slice(0, 6),
    toApprove: get(`SELECT COUNT(*) n FROM campaigns c WHERE ${TO_APPROVE} AND ai_state=''`).n, aiError: setting('ai_error'),
    mailboxes: get('SELECT COUNT(*) n FROM mailboxes').n,
    problems: all("SELECT email, last_error FROM mailboxes WHERE last_error IS NOT NULL") });
});

// ---------- Customers ----------
const sendCsv = (res, name, text) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(text);
api.get('/contacts', (req, res) => {
  const q = `%${str(req.query.q).replace(/[\\%_]/g, '\\$&')}%`, st = str(req.query.status), li = str(req.query.list), pageNo = Math.max(0, Number(req.query.page) | 0);
  const where = `WHERE (email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\') AND (?='' OR status=? OR (?='bad' AND verify IN ${BAD})) AND (?='' OR id IN (SELECT contact_id FROM contact_lists WHERE list=?))`;
  const p = [q, q, q, st, st, st, li, li];
  res.json({ total: get(`SELECT COUNT(*) n FROM contacts ${where}`, ...p).n,
    rows: all(`SELECT id,email,name,company,status,verify FROM contacts ${where} ORDER BY id LIMIT 50 OFFSET ?`, ...p, pageNo * 50),
    lists: all('SELECT list, COUNT(*) n FROM contact_lists GROUP BY list ORDER BY list'),
    check: reoon.lastCheck(), unchecked: reoon.uncheckedCount(), reoon: !!setting('reoon_key'), goal: setting('import_goal'), start: setting('import_start') === 'now' ? 'now' : 'wait', auto: setting('auto_approve') === '1' });
});
api.post('/contacts/import', (req, res) => {
  if (!req.body.consent) throw new UserError('Please confirm these people are your customers or agreed to hear from you.');
  // The emails must reach only the people in this file, so each import that writes emails gets a list of its own.
  let write = !!req.body.write; const taken = n => get('SELECT 1 x FROM contact_lists WHERE list=? LIMIT 1', n) || get('SELECT 1 x FROM campaigns WHERE list=? LIMIT 1', n);
  const list = oneLine(req.body.list, 60), base = list.slice(0, 35) || 'Import';
  let own = list;
  const ownList = () => {
    if (list && !taken(list)) return;
    const day = new Date().toLocaleDateString(tz.inUSA() ? 'en-US' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    own = `${base}, ${day}`;
    for (let i = 2; taken(own); i++) own = `${base}, ${day} (${i})`;
  };
  // A draft emails everyone in its list, so people from another file must not be put in that list.
  const shared = list && !!get("SELECT 1 x FROM campaigns WHERE list=? AND status='draft' LIMIT 1", list);
  if (write || shared) ownList();
  const to = !write && req.body.add_to ? engine.openCampaign(Number(req.body.add_to)) : null; // checked before anything is imported
  let r; try { r = importContacts(req.body.file ? Buffer.from(plain(req.body.file), 'base64') : plain(req.body.text), shared ? own : [...new Set([list, own])]); }
  catch (e) { throw new UserError('Could not read that file: ' + e.message); }
  if (!r.rows) throw new UserError('No emails found. Choose a file with an email column, or paste the emails.');
  const { ids } = r; delete r.ids; if (shared && !write) r.savedIn = own;
  const now = req.body.start === 'now';
  if (write || to) setSetting('import_start', now ? 'now' : 'wait');
  r.auto_on = setting('auto_approve') === '1';
  if (to) r.joined = engine.addPeople(to.id, ids, Date.now(), now ? 0 : undefined, setting('auto_approve') !== '1');
  // Everyone is in that campaign already and has its emails. With auto-approve off, new ones are drafted for the owner to approve, so an import never ends in nothing.
  if (to && !r.auto_on && to.status !== 'draft' && !r.joined.added && r.joined.already && !ids.some(k => get("SELECT 1 x FROM enrollments WHERE campaign_id=? AND contact_id=? AND status='held'", to.id, k))) {
    ownList(); for (const k of ids) run('INSERT OR IGNORE INTO contact_lists VALUES(?,?)', k, own);
    write = r.again = true;
  }
  if (write) {
    const goal = str(req.body.goal, 3000), who = `FROM contacts k JOIN contact_lists l ON l.contact_id=k.id WHERE l.list=? AND ${ALLOWED}`;
    setSetting('import_goal', goal);
    r.toEmail = get('SELECT COUNT(*) n ' + who, own).n;
    r.emailedBefore = get(`SELECT COUNT(*) n ${who} AND EXISTS(SELECT 1 FROM threads t JOIN messages m ON m.thread_id=t.id WHERE t.contact_id=k.id AND m.direction='out' AND m.status='sent')`, own).n;
    if (r.toEmail) {
      r.campaign = Number(run("INSERT INTO campaigns(name,mailbox_id,list,ai_state,ai_goal,created,auto) VALUES(?,?,?,'writing',?,?,?)", own, get('SELECT id FROM mailboxes ORDER BY id LIMIT 1')?.id ?? null, own,
        goal || 'Introduce our product to these customers and ask if they would like more details.', Date.now(), r.auto = setting('auto_approve') === '1' && req.body.auto !== false ? 1 : 0).lastInsertRowid);
      if (now) run("UPDATE campaigns SET start_now=1, start_hour=0, end_hour=24, days='0,1,2,3,4,5,6' WHERE id=?", r.campaign);
      ai.writeWaitingCampaigns();
    }
  }
  res.json(r);
});
// Everything exchanged with one customer, over all conversations. Replies go into the newest one.
api.get('/contacts/:id/chat', (req, res) => {
  const k = get('SELECT id,email,name,company,status FROM contacts WHERE id=?', req.params.id);
  if (!k) throw new UserError('Customer not found.');
  const t = get('SELECT * FROM threads WHERE contact_id=? ORDER BY last_at DESC, id DESC LIMIT 1', k.id);
  res.json({ id: t?.id ?? null, mailbox_id: t?.mailbox_id ?? null, subject: t?.subject || '', email: k.email, name: k.name, company: k.company, contact_id: k.id, contact_status: k.status, chat: true,
    messages: all('SELECT m.id,m.thread_id,m.direction,m.from_addr,m.body,m.status,m.error,m.at,t.subject FROM messages m JOIN threads t ON t.id=m.thread_id WHERE t.contact_id=? ORDER BY m.at, m.id', k.id),
    draft: t ? get('SELECT * FROM drafts WHERE thread_id=? ORDER BY updated DESC LIMIT 1', t.id) : null });
});
api.post('/contacts/:id/read', (req, res) => { run('UPDATE threads SET unread=0 WHERE contact_id=?', req.params.id); res.json({ ok: true }); });
api.post('/contacts/:id/status', (req, res) => {
  const c = get('SELECT * FROM contacts WHERE id=?', req.params.id);
  if (!c) throw new UserError('Customer not found.');
  if (req.body.status === 'unsubscribed') stopContact(c.id, 'unsubscribed');
  else if (req.body.status === 'active' && c.status === 'bounced') run("UPDATE contacts SET status='active' WHERE id=?", c.id);
  else if (req.body.status === 'override') run("UPDATE contacts SET verify='override' WHERE id=?", c.id);
  else throw new UserError('That change is not allowed.');
  res.json({ ok: true });
});

api.post('/contacts/:id/delete', (req, res) => { deleteContacts([Number(req.params.id)]); res.json({ ok: true }); });
api.post('/lists/delete', (req, res) => {
  const list = str(req.body.list, 60), ids = all('SELECT contact_id id FROM contact_lists WHERE list=?', list).map(r => r.id);
  if (!list || !ids.length) throw new UserError('That list is empty.');
  if (get("SELECT 1 x FROM campaigns c JOIN enrollments e ON e.campaign_id=c.id JOIN contact_lists l ON l.contact_id=e.contact_id WHERE c.status='running' AND l.list=? LIMIT 1", list)) throw new UserError('A running campaign uses these customers. Pause it first.');
  deleteContacts(ids);
  res.json({ deleted: ids.length });
});
api.get('/contacts/export', (req, res) => {
  const rows = all("SELECT k.*, (SELECT group_concat(list, '; ') FROM contact_lists WHERE contact_id=k.id) lists FROM contacts k ORDER BY id").map(r => ({ ...r, f: JSON.parse(r.fields) }));
  const base = ['email', 'name', 'company', 'status', 'address_check', 'lists'], extra = [...new Set(rows.flatMap(r => Object.keys(r.f)))].filter(k => !base.includes(k));
  sendCsv(res, 'customers.csv', toCsv([[...base, ...extra], ...rows.map(r => [r.email, r.name, r.company, r.status, r.verify, r.lists, ...extra.map(k => r.f[k])])]));
});
api.get('/replies/export', (req, res) => sendCsv(res, 'replies.csv', repliesCsv()));
api.get('/check/balance', async (req, res) => res.json({ ...await reoon.balance(), unchecked: reoon.uncheckedCount() }));
api.post('/check', async (req, res) => res.json({ total: await reoon.startCheck() }));

// ---------- Never-email list ----------
api.get('/never', (req, res) => res.json(all('SELECT pattern FROM never_email ORDER BY pattern')));
api.post('/never', (req, res) => {
  const items = [...new Set(plain(req.body.text).toLowerCase().split(/[\s,;]+/).filter(Boolean).map(x => x.replace(/^@/, '')))];
  const bad = items.filter(x => !validEmail(x) && !validEmail('a@' + x));
  if (!items.length || bad.length) throw new UserError(bad.length ? `Not an email or domain: ${bad.slice(0, 3).join(', ')}` : 'Enter an email address or a domain.');
  tx(() => items.forEach(x => run('INSERT OR IGNORE INTO never_email VALUES(?,?)', x, Date.now())));
  res.json({ added: items.length });
});
api.post('/never/remove', (req, res) => { run('DELETE FROM never_email WHERE pattern=?', str(req.body.pattern)); res.json({ ok: true }); });

// ---------- Mailboxes ----------
const PRESETS = { gmail: ['smtp.gmail.com', 465, 'imap.gmail.com', 993] };
const boxes = () => all('SELECT id,name,email,username,smtp_host,smtp_port,imap_host,imap_port,daily_limit,last_sync,last_error FROM mailboxes');
const box = id => { const m = get('SELECT * FROM mailboxes WHERE id=?', id); if (!m) throw new UserError('Mailbox not found.'); return m; };
async function check(m) {
  const t = engine.transport(m);
  try { await t.verify(); } catch (e) { throw new UserError('Sending (SMTP) failed: ' + e.message); } finally { t.close(); }
  const c = imapClient(m);
  try { await c.connect(); } catch (e) { throw new UserError('Reading (IMAP) failed: ' + (e.responseText || e.message)); } finally { c.close(); }
}
api.get('/mailboxes', (req, res) => res.json(boxes()));
api.post('/mailboxes', async (req, res) => {
  const b = req.body, email = str(b.email).toLowerCase(), p = b.provider === 'gmail' ? PRESETS.gmail : null;
  if (!validEmail(email)) throw new UserError('Enter a valid email address.');
  if (get('SELECT 1 x FROM mailboxes WHERE email=?', email)) throw new UserError('That mailbox is already connected.');
  if (!plain(b.password)) throw new UserError('Enter the mailbox password.');
  const m = { name: oneLine(b.name, 100), email, username: str(b.username) || email, secret: seal(p ? String(b.password).replace(/\s/g, '') : String(b.password)),
    smtp_host: p?.[0] ?? str(b.smtp_host), smtp_port: p?.[1] ?? int(b.smtp_port, 1, 65535, 'SMTP port'),
    imap_host: p?.[2] ?? str(b.imap_host), imap_port: p?.[3] ?? int(b.imap_port, 1, 65535, 'IMAP port'), daily_limit: int(b.daily_limit, 1, 2000, 'Daily limit') };
  await check(m);
  const k = Object.keys(m);
  db.prepare(`INSERT INTO mailboxes(${k}) VALUES(${k.map(() => '?')})`).run(...Object.values(m));
  syncAll();
  res.json({ ok: true });
});
api.post('/mailboxes/:id/limit', (req, res) => { run('UPDATE mailboxes SET daily_limit=? WHERE id=?', int(req.body.daily_limit, 1, 2000, 'Daily limit'), box(req.params.id).id); res.json({ ok: true }); });
api.post('/mailboxes/:id/check', async (req, res) => { await check(box(req.params.id)); res.json({ ok: true }); });
api.post('/mailboxes/:id/remove', (req, res) => {
  const m = box(req.params.id);
  if (get("SELECT 1 x FROM campaigns WHERE mailbox_id=? AND status='running'", m.id)) throw new UserError('Pause the campaigns using this mailbox first.');
  tx(() => { run('UPDATE campaigns SET mailbox_id=NULL WHERE mailbox_id=?', m.id); run('DELETE FROM mailboxes WHERE id=?', m.id); });
  res.json({ ok: true });
});
api.post('/sync', async (req, res) => { await syncAll(); ai.draftNewReplies(); res.json({ ok: true }); });

// ---------- Campaigns ----------
function campaigns() {
  return all(`SELECT c.*, (SELECT email FROM mailboxes WHERE id=c.mailbox_id) mailbox,
    (SELECT COUNT(*) FROM enrollments WHERE campaign_id=c.id) people,
    (SELECT COUNT(*) FROM enrollments WHERE campaign_id=c.id AND next_step>0) reached,
    (SELECT COUNT(*) FROM enrollments WHERE campaign_id=c.id AND status='held') held,
    (SELECT COUNT(*) FROM enrollments WHERE campaign_id=c.id AND status='replied') replied,
    (SELECT COUNT(*) FROM messages WHERE campaign_id=c.id AND status='bounced') bounced
    , (SELECT subject FROM steps WHERE campaign_id=c.id AND position=0) subject
    FROM campaigns c ORDER BY c.id DESC`).map(c => {
    const n = c.status === 'draft' ? all(`SELECT k.email FROM contacts k WHERE ${ALLOWED} AND (?='' OR k.id IN (SELECT contact_id FROM contact_lists WHERE list=?))`, c.list, c.list)
      : all('SELECT k.email FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? LIMIT 2', c.id);
    return { ...c, people: c.status === 'draft' ? n.length : c.people, only: n.length === 1 ? n[0].email : '', leftToday: engine.allowance(c, Date.now()), next: c.status === 'running' ? engine.nextSend(c) : null };
  });
}
api.get('/activity', (req, res) => res.json(cal.activity(str(req.query.from), str(req.query.to))));
api.get('/calendar', (req, res) => {
  const names = Object.fromEntries(all("SELECT c.id, c.name, c.list, (SELECT subject FROM steps WHERE campaign_id=c.id AND position=0) subject FROM campaigns c WHERE status='running'").map(c => [c.id, c]));
  res.json({ ...cal.calendar(str(req.query.from), str(req.query.to)), campaigns: names, overdue: cal.overdue(), mode: setting('mode', 'test'),
    toApprove: get(`SELECT COUNT(*) n FROM campaigns c WHERE ${TO_APPROVE} AND ai_state=''`).n });
});
api.get('/calendar/:day', (req, res) => res.json(cal.dayMessages(req.params.day)));
api.post('/events', (req, res) => res.json({ id: cal.saveEvent(req.body) }));
api.post('/events/:id/done', (req, res) => { run('UPDATE events SET done=? WHERE id=?', req.body.done ? 1 : 0, req.params.id); res.json({ ok: true }); });
api.post('/events/:id/delete', (req, res) => { run('DELETE FROM events WHERE id=?', req.params.id); res.json({ ok: true }); });
api.get('/campaigns', (req, res) => res.json(campaigns()));
api.get('/campaigns/:id', (req, res) => {
  const c = campaigns().find(c => c.id === Number(req.params.id));
  if (!c) throw new UserError('Campaign not found.');
  res.json({ ...c, steps: all('SELECT * FROM steps WHERE campaign_id=? ORDER BY position', c.id) });
});
api.post('/campaigns', (req, res) => {
  const b = req.body, old = b.id ? get('SELECT * FROM campaigns WHERE id=?', b.id) : null;
  if (old && !['draft', 'paused'].includes(old.status)) throw new UserError('Pause the campaign before editing it.');
  const days = [...new Set([].concat(b.days || []).filter(d => plain(d) !== '').map(Number).filter(d => d >= 0 && d <= 6))].sort();
  const v = { name: oneLine(b.name, 100) || 'Untitled campaign', mailbox_id: b.mailbox_id ? box(b.mailbox_id).id : null,
    list: old && old.status !== 'draft' ? old.list : str(b.list, 60), daily_limit: int(b.daily_limit, 10, 100, 'Emails per day'),
    start_hour: int(b.start_hour, 0, 23, 'Start hour'), end_hour: int(b.end_hour, 1, 24, 'End hour'), days: days.join(','), ramp: b.ramp ? 1 : 0 };
  if (v.end_hour <= v.start_hour) throw new UserError('The end time must be after the start time.');
  if (!days.length) throw new UserError('Choose at least one sending day.');
  const steps = [].concat(b.steps || []).filter(s => s && typeof s === 'object').slice(0, 10).map((s, i) => ({ delay: i ? int(s.delay_days, 1, 90, 'Days to wait') : 0, subject: oneLine(s.subject, 300), body: str(s.body, 50000) }));
  if (!steps.length || !steps[0].subject) throw new UserError('The first email needs a subject.');
  if (steps.some(s => !s.body)) throw new UserError('Every email needs a message.');
  const id = tx(() => {
    let id = old?.id;
    if (old) {
      if (old.status !== 'draft' && steps.length !== get('SELECT COUNT(*) n FROM steps WHERE campaign_id=?', id).n) throw new UserError('You cannot add or remove emails after a campaign has started.');
      db.prepare(`UPDATE campaigns SET ${Object.keys(v).map(k => k + '=?')}, next_send_at=0, approved_at=NULL, auto=0, note=CASE status WHEN 'draft' THEN '' ELSE note END, ai_state='', ai_error='', version=version+1 WHERE id=?`).run(...Object.values(v), id);
      run('DELETE FROM steps WHERE campaign_id=?', id);
    } else id = Number(db.prepare(`INSERT INTO campaigns(${Object.keys(v)},created) VALUES(${Object.keys(v).map(() => '?')},?)`).run(...Object.values(v), Date.now()).lastInsertRowid);
    steps.forEach((s, i) => run('INSERT INTO steps VALUES(?,?,?,?,?)', id, i, s.delay, s.subject, s.body));
    return id;
  });
  res.json({ id });
});
api.post('/preview', (req, res) => {
  const list = str(req.body.list, 60);
  const people = all(`SELECT * FROM contacts k WHERE ${ALLOWED} AND (?='' OR id IN (SELECT contact_id FROM contact_lists WHERE list=?)) ORDER BY ${FILE_ORDER}`, list, list, list);
  if (!people.length) throw new UserError('Import customers first to see a preview.');
  const tpl = str(req.body.subject) + '\n' + str(req.body.body, 50000), gaps = {};
  for (const p of people) { const miss = new Set(); render(tpl, p, miss); for (const k of miss) gaps[k] = (gaps[k] || 0) + 1; }
  res.json({ to: people[0].email, people: people.length, gaps, subject: render(str(req.body.subject), people[0]), body: render(str(req.body.body, 50000), people[0]) + engine.footer(people[0]) });
});
api.get('/campaigns/:id/review', (req, res) => {
  const c = campaigns().find(c => c.id === Number(req.params.id));
  if (!c) throw new UserError('Campaign not found.');
  const who = c.status === 'draft' ? [`FROM contacts k WHERE ${ALLOWED} AND (?='' OR k.id IN (SELECT contact_id FROM contact_lists WHERE list=?))`, c.list, c.list]
    : [`FROM contacts k JOIN enrollments e ON e.contact_id=k.id WHERE ${ALLOWED} AND e.status='${c.held && c.approved_at ? 'held' : 'active'}' AND e.campaign_id=?`, c.id];
  const steps = all('SELECT * FROM steps WHERE campaign_id=? ORDER BY position', c.id), people = all('SELECT k.* ' + who[0] + ` ORDER BY ${c.status === 'draft' ? FILE_ORDER : 'e.id'} LIMIT 3`, ...who.slice(1), ...(c.status === 'draft' ? [c.list] : []));
  const recent = c.approved_at && !c.held ? 0 : get(`SELECT COUNT(*) n ${who[0]} AND ${engine.RECENT}`, ...who.slice(1), c.id, Date.now() - 30 * 86400000).n;
  res.json({ ...c, recent, lastHeld: get("SELECT MAX(id) n FROM enrollments WHERE campaign_id=? AND status='held'", c.id).n, odd: steps.map(engine.oddWords).filter(Boolean), count: get('SELECT COUNT(*) n ' + who[0], ...who.slice(1)).n, unchecked: get("SELECT COUNT(*) n " + who[0] + " AND k.verify=''", ...who.slice(1)).n, steps,
    samples: people.map(p => ({ to: p.email, emails: steps.map(s => ({ delay: s.delay_days, subject: render(s.subject, p), body: render(s.body, p) + engine.footer(p) })) })) });
});
api.post('/campaigns/:id/approve', (req, res) => { engine.approveCampaign(Number(req.params.id), number(req.body.version)); res.json({ ok: true }); });
api.post('/ai/campaign', async (req, res) => {
  const goal = str(req.body.goal, 3000);
  if (!goal) throw new UserError('Say what the emails are for.');
  res.json({ steps: await ai.writeCampaign(goal) });
});
api.post('/ai/reply', async (req, res) => res.json({ body: await ai.draftReply(Number(req.body.thread_id)) }));
// Name and timing can change at any time. They do not change what customers read, so the approval stays.
api.post('/campaigns/:id/plan', (req, res) => {
  const c = get('SELECT * FROM campaigns WHERE id=?', req.params.id), b = req.body;
  if (!c) throw new UserError('Campaign not found.');
  const days = [...new Set([].concat(b.days || []).filter(d => plain(d) !== '').map(Number).filter(d => d >= 0 && d <= 6))].sort(), a = int(b.start_hour, 0, 23, 'Start hour'), z = int(b.end_hour, 1, 24, 'End hour');
  if (z <= a) throw new UserError('The end time must be after the start time.');
  if (!days.length) throw new UserError('Choose at least one sending day.');
  run('UPDATE campaigns SET name=?, start_hour=?, end_hour=?, days=?, daily_limit=?, version=version+1 WHERE id=?', oneLine(b.name, 100) || c.name, a, z, days.join(','), int(b.daily_limit, 10, 100, 'Emails per day'), c.id);
  const released = engine.opensNow(c); // the owner opened it, so the people in the queue go out too
  if (released) engine.releaseWaiting(c.id);
  res.json({ ok: true, released });
});
api.post('/campaigns/:id/copy', (req, res) => {
  const c = get('SELECT * FROM campaigns WHERE id=?', req.params.id);
  if (!c) throw new UserError('Campaign not found.');
  res.json({ id: tx(() => {
    const id = Number(run('INSERT INTO campaigns(name,mailbox_id,list,daily_limit,start_hour,end_hour,days,ramp,created) VALUES(?,?,?,?,?,?,?,?,?)', ('Copy of ' + c.name).slice(0, 100), c.mailbox_id, c.list, c.daily_limit, c.start_hour, c.end_hour, c.days, c.ramp, Date.now()).lastInsertRowid);
    run('INSERT INTO steps SELECT ?,position,delay_days,subject,body FROM steps WHERE campaign_id=?', id, c.id);
    return id;
  }) });
});
api.get('/campaigns/:id/people', (req, res) => res.json(all(`SELECT k.id,k.email,k.name,k.status contact_status,e.status,e.next_step,e.due_at,(${ALLOWED}) ok
  FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? ORDER BY e.status='replied' DESC, e.next_step DESC, e.id LIMIT 200`, req.params.id)));
api.post('/campaigns/:id/write', (req, res) => {
  if (!run("UPDATE campaigns SET ai_state='writing', ai_error='' WHERE id=? AND status='draft' AND ai_state='failed'", req.params.id).changes) throw new UserError('This campaign does not need writing.');
  ai.writeWaitingCampaigns(); res.json({ ok: true });
});
api.post('/campaigns/combine', (req, res) => res.json(engine.combine([].concat(req.body.ids || []).map(number).filter(Number.isInteger).slice(0, 200), number(req.body.keep))));
api.post('/campaigns/:id/delete', (req, res) => { // its emails and progress go with it; customers and sent messages stay
  if (!run("DELETE FROM campaigns WHERE id=? AND status<>'running'", req.params.id).changes) throw new UserError('Pause this campaign before deleting it.');
  res.json({ ok: true });
});
api.post('/campaigns/:id/start', (req, res) => {
  const c = get('SELECT status FROM campaigns WHERE id=?', req.params.id);
  if (!['draft', 'paused'].includes(c?.status)) throw new UserError('This campaign cannot be started.');
  res.json({ people: engine.startCampaign(Number(req.params.id)) });
});
api.post('/campaigns/:id/held', (req, res) => res.json(engine.answerHeld(Number(req.params.id), number(req.body.last), req.body.yes === true)));
api.post('/campaigns/:id/send-now', (req, res) => { engine.releaseWaiting(Number(req.params.id)); res.json({ ok: true }); });
api.post('/campaigns/:id/pause', (req, res) => { run("UPDATE campaigns SET status='paused' WHERE id=? AND status='running'", req.params.id); res.json({ ok: true }); });
api.post('/campaigns/:id/simulate', async (req, res) => res.json({ sent: await engine.simulateDay(Number(req.params.id)) }));

// ---------- Inbox, drafts, sending ----------
api.get('/threads', (req, res) => {
  const f = str(req.query.filter) || 'replies', q = `%${str(req.query.q).replace(/[\\%_]/g, '\\$&')}%`;
  const cond = f === 'replies' ? 't.has_reply=1' : f === 'unread' ? 't.unread=1' : '1=1';
  res.json(all(`SELECT t.*, k.email, k.name, k.status contact_status, (SELECT substr(body,1,140) FROM messages WHERE thread_id=t.id ORDER BY at DESC, id DESC LIMIT 1) snippet,
    EXISTS(SELECT 1 FROM drafts WHERE thread_id=t.id) has_draft FROM threads t JOIN contacts k ON k.id=t.contact_id
    WHERE ${cond} AND (k.email LIKE ? ESCAPE '\\' OR k.name LIKE ? ESCAPE '\\' OR t.subject LIKE ? ESCAPE '\\') ORDER BY t.last_at DESC, t.id DESC LIMIT 100`, q, q, q));
});
api.get('/threads/:id', (req, res) => {
  const t = get('SELECT t.*, k.email, k.name, k.company, k.status contact_status, k.id contact_id FROM threads t JOIN contacts k ON k.id=t.contact_id WHERE t.id=?', req.params.id);
  if (!t) throw new UserError('Conversation not found.');
  res.json({ ...t, messages: all('SELECT id,direction,from_addr,to_addr,subject,body,status,error,at FROM messages WHERE thread_id=? ORDER BY at, id', t.id),
    draft: get('SELECT * FROM drafts WHERE thread_id=? ORDER BY updated DESC LIMIT 1', t.id) });
});
api.post('/threads/:id/read', (req, res) => { run('UPDATE threads SET unread=? WHERE id=?', req.body.unread ? 1 : 0, req.params.id); res.json({ ok: true }); });

api.get('/drafts', (req, res) => res.json(all('SELECT * FROM drafts ORDER BY updated DESC')));
api.post('/drafts', (req, res) => {
  const b = req.body, v = [b.thread_id || null, b.mailbox_id || null, oneLine(b.to, 254), oneLine(b.subject, 300), plain(b.body).slice(0, 50000), Date.now()];
  let id = Number(b.id) || 0;
  if (id && get('SELECT 1 x FROM drafts WHERE id=?', id)) run('UPDATE drafts SET thread_id=?,mailbox_id=?,to_addr=?,subject=?,body=?,updated=? WHERE id=?', ...v, id);
  else id = Number(run('INSERT INTO drafts(thread_id,mailbox_id,to_addr,subject,body,updated) VALUES(?,?,?,?,?,?)', ...v).lastInsertRowid);
  res.json({ id });
});
api.post('/drafts/:id/delete', (req, res) => { run('DELETE FROM drafts WHERE id=?', req.params.id); res.json({ ok: true }); });

api.post('/send', async (req, res) => {
  const b = req.body, body = str(b.body, 50000);
  if (!body) throw new UserError('Write a message first.');
  let contact, subject = oneLine(b.subject, 300), mailbox_id = b.mailbox_id || null, thread_id = null;
  if (b.thread_id) {
    const t = get('SELECT * FROM threads WHERE id=?', b.thread_id);
    if (!t) throw new UserError('Conversation not found.');
    thread_id = t.id; mailbox_id = t.mailbox_id && get('SELECT 1 x FROM mailboxes WHERE id=?', t.mailbox_id) ? t.mailbox_id : mailbox_id;
    contact = get('SELECT * FROM contacts WHERE id=?', t.contact_id);
    subject = /^re:/i.test(t.subject) ? t.subject : 'Re: ' + t.subject;
  } else {
    const to = str(b.to).toLowerCase();
    if (!validEmail(to)) throw new UserError('Enter a valid email address.');
    if (!subject) throw new UserError('Add a subject.');
    contact = get('SELECT * FROM contacts WHERE email=?', to) || addContact({ email: to });
  }
  const id = await engine.sendManual({ thread_id, contact, mailbox_id, subject, body });
  if (b.draft_id) run('DELETE FROM drafts WHERE id=?', b.draft_id);
  res.json({ thread_id: id, test: !isLive() });
});

// ---------- Settings ----------
api.get('/settings', (req, res) => res.json({ me: req.user, mode: setting('mode', 'test'), time_zone: setting('time_zone'), zones: tz.ZONES, business_name: setting('business_name'), address: setting('address'), public_url: setting('public_url'),
  about: setting('about'), ai_replies: setting('ai_replies') === '1', auto_approve: setting('auto_approve') === '1', reoon: !!setting('reoon_key'), claude: !!setting('claude_key'), groq: !!setting('groq_key'), ai: ai.provider() }));
api.post('/settings', (req, res) => {
  const u = str(req.body.public_url);
  if (u && !/^https:\/\/[^\s/]+\/?$/.test(u)) throw new UserError('The public address must look like https://app.yourdomain.com');
  setSetting('business_name', oneLine(req.body.business_name, 200)); setSetting('address', oneLine(req.body.address, 300)); setSetting('public_url', u);
  setSetting('about', str(req.body.about, 6000)); setSetting('ai_replies', req.body.ai_replies ? 1 : 0);
  res.json({ ok: true });
});
api.post('/timezone', (req, res) => {
  const z = plain(req.body.zone);
  if (z && !Object.hasOwn(tz.ZONES, z)) throw new UserError('Choose a time zone from the list.');
  tz.setZone(z);
  res.json({ ok: true });
});
// Keys are checked, stored encrypted and never sent back to the browser.
api.post('/keys', async (req, res) => {
  const { service } = req.body, k = str(req.body.key, 500);
  if (!['reoon', 'claude', 'groq'].includes(service)) throw new UserError('Unknown service.');
  if (!k) run('DELETE FROM settings WHERE key=?', service + '_key');
  else { await (service === 'reoon' ? reoon.balance(k) : ai.checkKey(service, k)); setSetting(service + '_key', seal(k)); if (service !== 'reoon') setSetting('ai_provider', service); }
  run("DELETE FROM settings WHERE key='ai_error'");
  res.json({ ok: true });
});
api.post('/ai/use', (req, res) => {
  const p = req.body.provider;
  if (!['groq', 'claude'].includes(p) || !setting(p + '_key')) throw new UserError('Add that key first.');
  setSetting('ai_provider', p); run("DELETE FROM settings WHERE key='ai_error'");
  res.json({ ok: true });
});
api.post('/campaigns/approve-all', (req, res) => res.json(engine.approveAll([].concat(req.body.ids || []).map(number).filter(Number.isInteger).slice(0, 200))));
api.post('/auto', (req, res) => {
  const on = req.body.on === true;
  setSetting('auto_approve', on ? 1 : 0);
  if (!on) run('UPDATE campaigns SET auto=0 WHERE auto=1'); // nothing already imported is approved later by surprise
  res.json({ ok: true });
});
api.post('/mode', (req, res) => {
  if (!['test', 'live'].includes(req.body.mode)) throw new UserError('Unknown mode.');
  if (req.body.mode !== setting('mode', 'test')) engine.setMode(req.body.mode);
  res.json({ ok: true });
});
api.use((req, res) => res.status(404).json({ error: 'Not found' }));

app.use(express.static(path.resolve(import.meta.dirname, '../public')));
app.use((e, req, res, next) => {
  const known = e instanceof UserError || (e.status >= 400 && e.status < 500);
  if (!known) console.error(e);
  res.status(known ? e.status || 400 : 500).json({ error: known ? e.message : 'Something went wrong. See the server window for details.' });
});

engine.recover();
const port = Number(process.env.PORT) || 4300, host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, err => { if (err) throw err; console.log(`Social Ops is running: http://localhost:${port}  (${setting('mode', 'test')} mode)`); });
setInterval(() => engine.tick().catch(e => console.error('Send error:', e)), 15000);
const checkMail = () => syncAll().then(ai.draftNewReplies).catch(e => console.error('Sync error:', e));
setInterval(checkMail, 120000);
setInterval(ai.writeWaitingCampaigns, 60000); ai.writeWaitingCampaigns(); // also picks up work cut off by a restart
setInterval(() => reoon.pollChecks().catch(e => console.error('Address check error:', e)), 15000);
checkMail();
const safeBackup = () => { try { ops.backup(); } catch (e) { console.error('Backup failed:', e.message); } };
safeBackup();
setInterval(safeBackup, 3600000);

let ending = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (ending) return;
  ending = true;
  server.close();
  await engine.stop(); // finish the email in progress, so it is never left uncertain
  process.exit(0);
});

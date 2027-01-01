import crypto from 'node:crypto';
import net from 'node:net';
import { all, get, run } from './db.js';

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const proxied = req => LOOPBACK.includes(req.socket.remoteAddress); // only a proxy on this machine may say who the visitor is
/** Someone at this computer. The Host check keeps out other websites that point their own name at 127.0.0.1. */
export const isLocal = req => proxied(req) && !req.headers['x-forwarded-for'] && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
export function visitor(req) {
  if (isLocal(req)) return 'local';
  const ip = String(proxied(req) && req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').at(-1).trim().slice(0, 64);
  return net.isIPv6(ip) && !ip.startsWith('::') ? ip.split(':').slice(0, 4).join(':') + '::/64' : ip; // one IPv6 customer owns a whole /64
}

export function headers(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()', 'X-Robots-Tag': 'noindex, nofollow' });
  if (req.path.startsWith('/api') || req.path.startsWith('/u/')) res.set('Cache-Control', 'no-store');
  if (!isLocal(req)) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

/** Passwords must never cross the internet unencrypted. */
export function httpsOnly(req, res, next) {
  const plain = proxied(req) ? req.headers['x-forwarded-proto'] === 'http' : true; // the app itself never speaks HTTPS, so a direct visitor is unencrypted
  if (!plain || req.path === '/healthz') return next();
  if (proxied(req) && req.method === 'GET' && /^[\w.-]+(:\d+)?$/.test(req.headers.host || '')) return res.redirect(308, `https://${req.headers.host.replace(/:\d+$/, '')}${req.originalUrl}`);
  res.status(403).json({ error: 'Open Social Ops through its https:// address.' });
}

/** Browsers say where a request comes from. Only our own pages may use the API. */
export const sameSiteOnly = (req, res, next) => ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) ? res.status(403).json({ error: 'Requests from other websites are not allowed.' }) : next();

/** At most `max` requests a minute per visitor. */
export function limit(max) {
  let hits = new Map(), ends = 0;
  return (req, res, next) => {
    const now = Date.now(), who = visitor(req);
    if (now > ends) { hits = new Map(); ends = now + 60000; }
    const n = (hits.get(who) || 0) + 1; hits.set(who, n);
    if (n <= max) return next();
    res.set('Retry-After', String(Math.ceil((ends - now) / 1000))).status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  };
}

const ID = v => v == null || v === '' || (['number', 'string'].includes(typeof v) && /^\d{1,15}$/.test(v));
/** The body must be a plain object, and ids in it must be numbers. */
export function cleanBody(req, res, next) {
  const b = req.body ??= {};
  if (typeof b !== 'object' || Array.isArray(b) || !['id', 'thread_id', 'mailbox_id', 'draft_id'].every(k => ID(b[k]))) return res.status(400).json({ error: 'That request is not valid.' });
  next();
}

// Only a fingerprint of each login is stored, so a copy of the database cannot be used to log in.
export const fingerprint = token => crypto.createHash('sha256').update(token).digest('hex');
for (const s of all('SELECT token FROM sessions WHERE length(token)=43')) run('UPDATE sessions SET token=? WHERE token=?', fingerprint(s.token), s.token);

// ---------- Activity log. Never holds passwords, keys or message text. ----------
export function log(ip, action, detail = '', who = '') {
  run('INSERT INTO audit(at,ip,action,detail,who) VALUES(?,?,?,?,?)', Date.now(), ip, action, String(detail ?? '').slice(0, 200), who);
  // Counted apart, so someone hammering the login cannot push out the real history.
  const bad = action === 'Wrong password';
  run(`DELETE FROM audit WHERE (action='Wrong password')=? AND id <= (SELECT id FROM audit WHERE (action='Wrong password')=? ORDER BY id DESC LIMIT 1 OFFSET ?)`, +bad, +bad, bad ? 1000 : 10000);
}
const camp = r => { const c = get('SELECT name,list FROM campaigns WHERE id=?', r.params.id); return c ? c.name || c.list : 'Campaign ' + r.params.id; };
const mailbox = r => get('SELECT email FROM mailboxes WHERE id=?', r.params.id)?.email;
const person = r => get('SELECT email FROM contacts WHERE id=?', r.params.id)?.email;
const txt = v => typeof v === 'string' ? v : '';
const NAMES = { reoon: 'Reoon', groq: 'Groq', claude: 'Claude' };
const ACTIONS = {
  '/logout': () => ['Signed out'], '/invites': r => ['Made an invitation link', txt(r.body.email)], '/invites/:id/remove': r => ['Cancelled an invitation', get('SELECT email FROM invites WHERE id=?', r.params.id)?.email], '/team/:id/remove': r => ['Removed a person', get('SELECT email FROM users WHERE id=?', r.params.id)?.email], '/password': () => ['Changed the password'], '/mode': r => [r.body.mode === 'live' ? 'Went live' : 'Switched to test mode'],
  '/keys': r => [r.body.key ? 'Saved a key' : 'Removed a key', NAMES[txt(r.body.service)]], '/ai/use': r => ['Changed the AI', NAMES[txt(r.body.provider)]],
  '/auto': r => [`Turned auto-approve ${r.body.on === true ? 'on' : 'off'}`], '/settings': () => ['Changed business settings'], '/timezone': r => ['Changed the time zone', txt(r.body.zone) || 'Clock of the computer'],
  '/mailboxes': r => ['Connected a mailbox', txt(r.body.email)], '/mailboxes/:id/remove': r => ['Removed a mailbox', mailbox(r)], '/mailboxes/:id/limit': r => ['Changed a mailbox limit', mailbox(r)],
  '/contacts/import': r => ['Imported customers', txt(r.body.list)], '/contacts/:id/delete': r => ['Deleted a customer', person(r)], '/lists/delete': r => ['Deleted all customers in a list', txt(r.body.list)],
  '/contacts/:id/status': r => [{ unsubscribed: 'Unsubscribed a customer', active: 'Allowed a customer again', override: 'Accepted an address' }[txt(r.body.status)], person(r)],
  '/check': () => ['Started an address check'], '/never': r => ['Added to never-email', txt(r.body.text)], '/never/remove': r => ['Removed from never-email', txt(r.body.pattern)],
  '/campaigns': r => ['Saved a campaign', txt(r.body.name)], '/campaigns/approve-all': () => ['Approved campaigns together'], '/campaigns/combine': r => ['Combined campaigns into one', camp({ params: { id: Number(r.body.keep) || 0 } })], '/campaigns/:id/approve': r => ['Approved a campaign', camp(r)], '/campaigns/:id/start': r => ['Started a campaign', camp(r)],
  '/campaigns/:id/pause': r => ['Paused a campaign', camp(r)], '/campaigns/:id/held': r => [r.body.yes === true ? 'Approved new people' : 'Left new people out', camp(r)], '/campaigns/:id/send-now': r => ['Sent without waiting', camp(r)], '/campaigns/:id/plan': r => ['Changed campaign times', camp(r)], '/campaigns/:id/delete': r => ['Deleted a campaign', camp(r)],
  '/send': r => ['Sent an email by hand', txt(r.body.to) || get('SELECT k.email FROM threads t JOIN contacts k ON k.id=t.contact_id WHERE t.id=?', r.body.thread_id ?? null)?.email],
};
/** Writes down what was done, once it has worked. Details are read first, because a delete removes them. */
export function record(req, res, next) {
  const path = req.path.replace(/\/+$/, '').toLowerCase(), id = /^\/\w+\/(\d+)(?=\/|$)/.exec(path)?.[1];
  const make = path === '/contacts/export' && req.method === 'GET' ? () => ['Downloaded all customers'] : path === '/replies/export' && req.method === 'GET' ? () => ['Downloaded all replies'] : req.method === 'POST' && ACTIONS[id ? path.replace(/\/\d+/, '/:id') : path];
  if (make) {
    const [action, detail] = make({ params: { id }, body: req.body });
    res.on('finish', () => { if (res.statusCode < 400 && action) try { log(visitor(req), action, detail, req.user?.email); } catch (e) { console.error('Activity log:', e.message); } });
  }
  next();
}

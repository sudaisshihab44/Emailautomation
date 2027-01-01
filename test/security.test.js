import { dir } from './helpers.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict'; import { spawn } from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import { DatabaseSync } from 'node:sqlite';
const port = 41000 + process.pid % 9000, base = `http://127.0.0.1:${port}`, PW = 'long-enough-1', ME = 'boss@shop.test';
let errors = '';
const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], { env: { ...process.env, NODE_ENV: 'production', DATA_DIR: dir, PORT: port }, stdio: ['ignore', 'pipe', 'pipe'] });
p.stderr.on('data', d => errors += d); after(() => p.kill()); await new Promise(r => p.stdout.once('data', r));
let ck = '';
// Raw requests, because fetch does not allow setting Host or Sec-Fetch-Site.
const call = (u, { body, method = body === undefined ? 'GET' : 'POST', cookie = ck, ...h } = {}) => new Promise((ok, no) => {
  const b = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const q = http.request({ port, host: '127.0.0.1', path: u, method, headers: { cookie, ...(b !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) } : {}), ...h } }, r => { let t = ''; r.on('data', d => t += d); r.on('end', () => { let j; try { j = JSON.parse(t); } catch {} ok({ s: r.statusCode, h: r.headers, t, j }); }); });
  q.on('error', no); q.end(b);
});
const ROUTES = [...fs.readFileSync('src/server.js', 'utf8').matchAll(/^api\.(get|post)\('([^']+)'/gm)].map(m => [m[1].toUpperCase(), '/api' + m[2]]);

test('first password: only at this computer, not through a name pointed at it', async () => {
  assert.equal((await call('/api/signup', { body: { email: ME, password: PW }, host: 'evil.example' })).s, 403);
  assert.equal((await call('/api/signup', { body: { email: ME, password: PW }, 'x-forwarded-for': '1.2.3.4' })).s, 403);
  const r = await call('/api/signup', { body: { email: ME, password: PW } }); assert.equal(r.s, 200); ck = r.h['set-cookie'][0].split(';')[0];
  assert.match((await call('/api/login', { body: { email: ME, password: PW }, 'x-forwarded-for': '1.2.3.4', 'x-forwarded-proto': 'https' })).h['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/);
});
test('every data route needs a login', async () => {
  assert.ok(ROUTES.length > 55, `found ${ROUTES.length}`);
  for (const [m, u] of ROUTES) for (const cookie of ['', 'md=forged-token']) { const r = await call(u.replace(':id', '1').replace(':day', '2026-01-01'), { method: m, cookie, 'x-forwarded-for': '6.6.6.' + (ROUTES.findIndex(x => x[1] === u) % 9), ...(m === 'POST' ? { body: {} } : {}) }); assert.equal(r.s, 401, m + ' ' + u); assert.deepEqual(Object.keys(r.j), ['error']); }
});
test('other websites cannot use the API', async () => {
  for (const s of ['cross-site', 'same-site']) { assert.equal((await call('/api/contacts/export', { 'sec-fetch-site': s })).s, 403); assert.equal((await call('/api/mode', { body: { mode: 'live' }, 'sec-fetch-site': s })).s, 403); }
  assert.equal((await call('/api/today', { 'sec-fetch-site': 'same-origin' })).s, 200);
  for (const m of ['GET', 'OPTIONS']) { const r = await call('/api/today', { method: m, origin: 'https://evil.example' }); assert.ok(!Object.keys(r.h).some(k => k.startsWith('access-control'))); }
  assert.equal((await call('/api/mode', { body: 'mode=live', 'content-type': 'application/x-www-form-urlencoded' })).s, 415);
});
test('HTTPS is required away from this computer', async () => {
  const f = { 'x-forwarded-for': '7.7.7.7', 'x-forwarded-proto': 'http', host: 'app.example.com' };
  const r = await call('/?a=1', f); assert.equal(r.s, 308); assert.equal(r.h.location, 'https://app.example.com/?a=1');
  assert.equal((await call('/api/login', { ...f, body: { email: ME, password: PW } })).s, 403); assert.equal((await call('/healthz', f)).s, 200);
  assert.match((await call('/', { ...f, 'x-forwarded-proto': 'https' })).h['strict-transport-security'], /max-age=31536000/); assert.equal((await call('/')).h['strict-transport-security'], undefined);
});
test('security headers', async () => {
  for (const u of ['/', '/app.js', '/api/today', '/u/none']) { const { h } = await call(u);
    assert.match(h['content-security-policy'], /default-src 'self'.*object-src 'none'.*frame-ancestors 'none'/); assert.ok(!/script-src/.test(h['content-security-policy'])); assert.equal(h['x-frame-options'], 'DENY'); assert.equal(h['x-content-type-options'], 'nosniff'); assert.match(h['x-robots-tag'], /noindex/); assert.equal(h['x-powered-by'], undefined); }
  assert.equal((await call('/api/today')).h['cache-control'], 'no-store');
});
test('private files are not served', async () => {
  for (const u of ['/data/maildesk.db', '/data/secret.key', '/../data/secret.key', '/..%2fdata%2fsecret.key', '/%2e%2e/data/secret.key', '/..%5cdata%5csecret.key', '/src/server.js', '/package.json', '/.env', '/.gitignore', '/%ff', '/%00']) { const r = await call(u); assert.ok([400, 403, 404].includes(r.s), u + ' ' + r.s); assert.ok(!/SQLite|import |node_modules|[A-Z]:\\/.test(r.t), u); }
});
test('odd input is refused, never crashes and never shows inside details', async () => {
  const odd = ['[]', '5', 'null', '{"a":', { id: { a: 1 } }, { id: [1], thread_id: 'x' }, ...[{ toString: 1 }, [null], ['a', { b: 1 }], -1, 1e99, true, "' OR 1=1 --", '\u0000', null].map(v => Object.fromEntries(['password', 'current', 'next', 'status', 'list', 'text', 'pattern', 'email', 'provider', 'smtp_host', 'smtp_port', 'daily_limit', 'name', 'days', 'steps', 'subject', 'body', 'goal', 'version', 'title', 'day', 'time', 'kind', 'note', 'to', 'service', 'key', 'ids', 'on', 'mode', 'done', 'unread', 'start_hour', 'end_hour', 'consent', 'business_name', 'public_url', 'about'].map(k => [k, v])))];
  const skip = ['/api/logout', '/api/readiness', '/api/sync'], bad = []; let n = 0;
  for (const [m, u] of ROUTES.filter(r => !skip.includes(r[1]))) {
    const say = r => { n++; if (r.s >= 500 || /SQLITE|node:|\.js:\d|[A-Z]:\\\\/.test(r.t)) bad.push(`${m} ${u} ${r.s} ${r.t.slice(0, 120)}`); };
    const from = () => ({ 'x-forwarded-for': `5.${n >> 8 & 255}.${n & 255}.1` }); // a new visitor each time, so the request limit does not hide a problem
    for (const id of ['1', 'abc', "1'--", '../1', '99999999999999999999']) say(await call(u.replace(/:id|:day/, encodeURIComponent(id)) + (m === 'GET' ? "?q='%22%25&q=2&from=x&to[a]=1&page=-1&list=%00&filter=constructor" : ''), { method: m, ...from(), ...(m === 'POST' ? { body: {} } : {}) }));
    if (m === 'POST') for (const body of odd) say(await call(u.replace(':id', '1'), { body, ...from() }));
  }
  assert.deepEqual([...new Set(bad)], []); assert.ok(n > 500, `${n} requests`); assert.equal(errors.replace(/^(Reading mail failed|Writing campaign).*$/gm, '').trim(), '');
  assert.equal((await call('/api/today')).s, 200, 'still logged in and running');
});
test('SQL in a search is only text', async () => {
  await call('/api/contacts/import', { body: { consent: true, text: 'email\nann@shop.test\nbob@shop.test' } });
  const n = async q => (await call('/api/contacts?' + new URLSearchParams(q))).j.total;
  assert.equal(await n({ q: "' OR 1=1 --" }), 0); assert.equal(await n({ q: '%' }), 0); assert.equal(await n({ status: "x' OR '1'='1" }), 0); assert.equal(await n({ q: "'; DROP TABLE contacts; --" }), 0); assert.ok(await n({ q: 'shop.test' }) === 2);
});
test('uploaded files must be plain CSV of a sensible size', async () => {
  const up = async text => (await call('/api/contacts/import', { body: { consent: true, text } }));
  for (const t of ['PK\u0003\u0004zip', '%PDF-1.7', 'email\n\u0000\u0001@x.com']) assert.match((await up(t)).j.error, /not a plain CSV/);
  assert.match((await up('email\n' + 'a@b.co\n'.repeat(50001))).j.error, /50,000/); assert.match((await up('email' + ',x'.repeat(100) + '\na@b.co')).j.error, /100 columns/);
  assert.equal((await call('/api/never', { body: { text: 'x'.repeat(1.1e6) } })).s, 413);
  await up('email,name\nlong@shop.test,' + 'n'.repeat(5000)); assert.equal((await call('/api/contacts?q=long@shop')).j.rows[0].name.length, 1000);
});
test('request limits', async () => {
  const many = async (n, u, o) => { const out = []; for (let i = 0; i < n; i++) out.push((await call(u, o)).s); return out; };
  const a = await many(601, '/api/session', { 'x-forwarded-for': '2.2.2.2' }); assert.equal(a.filter(s => s === 429).length, 1); assert.equal((await call('/api/session', { 'x-forwarded-for': '2.2.2.3' })).s, 200);
  assert.equal((await many(31, '/api/send', { body: {}, 'x-forwarded-for': '2.2.2.4' })).at(-1), 429); assert.equal((await many(61, '/u/guess', { 'x-forwarded-for': '2.2.2.5' })).at(-1), 429);
  // Someone switching between addresses of one IPv6 network is still one visitor.
  for (let i = 0; i < 10; i++) await call('/api/login', { body: { email: ME, password: 'bad' }, 'x-forwarded-for': `2001:db8:1:2::${i + 1}` });
  assert.equal((await call('/api/login', { body: { email: ME, password: PW }, 'x-forwarded-for': '2001:db8:1:2::ff' })).s, 429);
});
test('activity log says what happened, without secrets; logins are stored as fingerprints', async () => {
  const id = (await call('/api/contacts?q=ann@shop')).j.rows[0].id;
  await call(`/api/contacts/${id}/delete`, { body: {} }); assert.equal((await fetch(base + '/api/replies/export')).status, 401); await call('/api/contacts/export'); await call('/api/password', { body: { current: 'nope-nope-nope', next: 'secret-new-password' } }); await call('/api/password', { body: { current: PW, next: 'secret-new-password' } });
  const l = (await call('/api/log')).j, has = (a, d) => l.some(x => x.action === a && (d === undefined || x.detail === d));
  assert.ok(has('Deleted a customer', 'ann@shop.test')); assert.ok(has('Downloaded all customers')); assert.equal(l.filter(x => x.action === 'Changed the password').length, 1); assert.ok(l.some(x => x.action === 'Wrong password' && x.ip === '2001:db8:1:2::/64'));
  assert.ok(!/secret-new-password|long-enough-1/.test(JSON.stringify(l)));
  const db = new DatabaseSync(path.join(dir, 'maildesk.db'), { readOnly: true }), s = db.prepare('SELECT token FROM sessions').all(); db.close();
  assert.ok(s.length && s.every(x => /^[0-9a-f]{64}$/.test(x.token) && x.token !== ck.slice(3)));
});
test('a server refuses the example password', async () => {
  const { mkdtempSync } = fs, d = mkdtempSync(dir + '-b');
  for (const ADMIN_PASSWORD of ['short', 'change-this-to-a-long-password']) assert.equal(await new Promise(r => spawn(process.execPath, ['src/server.js'], { env: { ...process.env, DATA_DIR: d, PORT: port + 1, ADMIN_PASSWORD }, stdio: 'ignore' }).on('exit', r)), 1);
});

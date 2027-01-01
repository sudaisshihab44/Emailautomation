import { dir } from './helpers.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict'; import { spawn, execFileSync } from 'node:child_process'; import { DatabaseSync } from 'node:sqlite'; import path from 'node:path';
// A dashboard from before accounts: one shared password, and a device signed in with it.
const { setSetting, run } = await import('../src/db.js'), { hash } = await import('../src/accounts.js'), { fingerprint } = await import('../src/security.js');
setSetting('password', hash('the-old-password')); run("INSERT INTO contacts(email,token) VALUES('kept@shop.test','t')"); run('INSERT INTO sessions(token,expires) VALUES(?,?)', fingerprint('old-device'), Date.now() + 1e9);
const port = 51000 + process.pid % 9000, base = `http://127.0.0.1:${port}`, env = { ...process.env, DATA_DIR: dir, PORT: port };
const p = spawn(process.execPath, ['src/server.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] }); after(() => p.kill()); await new Promise(r => p.stdout.once('data', r));
let n = 0; const call = async (ck, u, body, ip) => { const r = await fetch(base + '/api' + u, { method: body ? 'POST' : 'GET', headers: { cookie: ck || '', ...(ip ? { 'x-forwarded-for': ip } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }); return { s: r.status, j: await r.json(), ck: r.headers.get('set-cookie')?.split(';')[0] }; };
const far = () => `8.8.${++n >> 8}.${n & 255}`, PW = 'my-own-password', db = () => new DatabaseSync(path.join(dir, 'maildesk.db'));
let boss, ann, link;
test('the owner account needs the old password, and then the old password and its devices end', async () => {
  assert.deepEqual((await call('', '/session')).j, { ok: false, setup: true, proof: true }); assert.equal((await call('md=old-device', '/today')).s, 401);
  const me = { email: ' Boss@Shop.test ', name: 'Boss', password: PW };
  for (const current of [undefined, 'wrong', { a: 1 }]) assert.equal((await call('', '/signup', { ...me, current }, far())).s, 403);
  assert.equal((await call('', '/signup', { ...me, current: 'the-old-password', password: 'short' }, far())).s, 400); assert.equal((await call('', '/signup', { ...me, current: 'the-old-password', email: 'nope' }, far())).s, 400);
  const r = await call('', '/signup', { ...me, current: 'the-old-password' }, far()); assert.equal(r.s, 200); boss = r.ck;
  assert.equal((await call(boss, '/contacts')).j.total, 1, 'customers stay'); const me2 = (await call(boss, '/settings')).j.me; assert.deepEqual([me2.email, me2.role, me2.password], ['boss@shop.test', 'owner', undefined]);
  assert.equal((await call('', '/signup', { ...me, email: 'second@x.com', current: 'the-old-password' }, far())).s, 403, 'only one owner'); assert.equal((await call('', '/login', { email: 'boss@shop.test', password: 'the-old-password' }, far())).s, 401);
});
test('sign in: any spelling of the address, and the same answer for an unknown one', async () => {
  const good = await call('', '/login', { email: 'BOSS@shop.test', password: PW }, far()); assert.equal(good.s, 200);
  const a = await call('', '/login', { email: 'boss@shop.test', password: 'x' }, far()), b = await call('', '/login', { email: 'nobody@shop.test', password: PW }, far()), c = await call('', '/login', { password: PW }, far());
  assert.deepEqual([a.s, a.j], [401, { error: 'Wrong email or password.' }]); assert.deepEqual([b.s, b.j, c.s], [a.s, a.j, 401]);
});
test('nobody signs up without an invitation', async () => {
  for (const token of [undefined, '', 'guess', null, { a: 1 }, ['x']]) { assert.equal((await call('', '/signup', { email: 'x@x.com', name: 'X', password: PW, token }, far())).s, 403); assert.equal((await call('', '/invitation', { token }, far())).s, 404); }
  const ip = far(); for (let i = 0; i < 10; i++) await call('', '/invitation', { token: 'guess' + i }, ip); assert.equal((await call('', '/invitation', { token: 'x' }, ip)).s, 429, 'guessing is blocked');
});
test('an invitation works once, only for its address', async () => {
  const i = (await call(boss, '/invites', { email: 'Ann@Shop.test' })).j; link = i.token; assert.deepEqual([i.email, i.reset, i.token.length], ['ann@shop.test', false, 43]);
  assert.deepEqual((await call('', '/invitation', { token: link }, far())).j, { email: 'ann@shop.test', reset: false }); assert.equal((await call('', '/signup', { token: link, password: 'short' }, far())).s, 400, 'a weak password does not use it up');
  assert.match((await call('', '/signup', { token: link, email: 'evil@x.com', password: PW }, far())).j.error, /another email/);
  const r = await call('', '/signup', { token: link, email: ' Ann@shop.test', role: 'owner', name: 'Ann', password: PW }, far()); assert.equal(r.s, 200); ann = r.ck;
  const me = (await call(ann, '/settings')).j.me; assert.deepEqual([me.email, me.role], ['ann@shop.test', 'member']); assert.equal((await call('', '/signup', { token: link, name: 'B', password: PW }, far())).s, 403);
  const d = db(), raw = JSON.stringify([d.prepare('SELECT * FROM audit').all(), d.prepare('SELECT * FROM users').all(), d.prepare('SELECT * FROM invites').all()]); d.close(); assert.ok(!raw.includes(link) && !raw.includes(PW), 'neither links nor passwords are stored');
});
test('replaced, cancelled and old invitations stop working', async () => {
  const mk = async () => (await call(boss, '/invites', { email: 'cat@shop.test' })).j.token, ok = async t => (await call('', '/invitation', { token: t }, far())).s;
  const a = await mk(), b = await mk(); assert.deepEqual([await ok(a), await ok(b)], [404, 200]);
  await call(boss, `/invites/${(await call(boss, '/team')).j.invites[0].id}/remove`, {}); assert.equal(await ok(b), 404);
  const c = await mk(), d = db(); d.exec('UPDATE invites SET expires=1'); d.close(); assert.equal(await ok(c), 404); assert.equal((await call('', '/signup', { token: c, name: 'C', password: PW }, far())).s, 403); assert.equal((await call(boss, '/team')).j.invites.length, 0);
});
test('a member works in the dashboard but cannot manage people', async () => {
  assert.equal((await call(ann, '/contacts')).s, 200);
  for (const [u, b] of [['/team'], ['/invites', { email: 'x@x.com' }], ['/invites/1/remove', {}], ['/team/1/remove', {}]]) assert.equal((await call(ann, u, b)).s, 403, u);
  await call(ann, '/never', { text: 'block@x.com' }); assert.ok((await call(boss, '/log')).j.some(l => l.action === 'Added to never-email' && l.who === 'ann@shop.test'), 'the log says who');
});
test('passwords are personal, and a new one signs out only that person', async () => {
  const phone = (await call('', '/login', { email: 'ann@shop.test', password: PW }, far())).ck;
  assert.equal((await call(ann, '/password', { current: 'nope', next: 'anns-new-password' })).s, 400); assert.equal((await call(ann, '/password', { current: PW, next: 'anns-new-password' })).s, 200);
  assert.deepEqual([(await call(ann, '/today')).s, (await call(phone, '/today')).s, (await call(boss, '/today')).s], [200, 401, 200]);
  const r = (await call(boss, '/invites', { email: 'ann@shop.test' })).j; assert.equal(r.reset, true); const n = await call('', '/signup', { token: r.token, password: 'anns-third-password' }, far()); assert.equal(n.s, 200);
  assert.equal((await call(ann, '/today')).s, 401); ann = n.ck; const me = (await call(ann, '/settings')).j.me; assert.deepEqual([me.name, me.role], ['Ann', 'member']);
});
test('a removed person is out at once; the owner cannot be removed', async () => {
  const t = (await call(boss, '/team')).j.people, id = r => t.find(u => u.role === r).id; assert.deepEqual(t.map(u => u.role), ['owner', 'member']); assert.ok(!JSON.stringify(t).includes('password'));
  const left = (await call(boss, '/invites', { email: 'ann@shop.test' })).j.token;
  assert.equal((await call(boss, `/team/${id('owner')}/remove`, {})).s, 400); assert.equal((await call(boss, `/team/${id('member')}/remove`, {})).s, 200);
  assert.equal((await call(ann, '/today')).s, 401); assert.equal((await call('', '/login', { email: 'ann@shop.test', password: 'anns-third-password' }, far())).s, 401); assert.equal((await call('', '/signup', { token: left, name: 'A', password: PW }, far())).s, 403, 'an unused link ends too');
});
test('a forgotten owner password is replaced from the computer itself', async () => {
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/reset-password.js'], { env, encoding: 'utf8' }), token = /#signup\/([\w-]{43})/.exec(out)[1];
  const r = await call('', '/signup', { token, password: 'found-it-again' }, far()); assert.equal(r.s, 200); assert.equal((await call(r.ck, '/settings')).j.me.role, 'owner'); assert.equal((await call(boss, '/today')).s, 401);
});

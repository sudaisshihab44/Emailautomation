// Sample files imported one after another, over the real screens' requests: nothing mixes, and the file's order is kept.
import { dir } from './helpers.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http'; import { spawn } from 'node:child_process'; import { DatabaseSync } from 'node:sqlite'; import path from 'node:path';
// A stand-in AI that writes the product it was asked about into every email.
const groq = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d).on('end', () => { const p = ['tea', 'mug', 'lamp', 'rug'].find(w => b.includes('Sell the ' + w)), e = n => ({ subject: `About the ${p}`, body: `Hi {{first_name|there}} of {{company}}, ${p} ${n}` });
  s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ first: e('first'), follow_up_1: e('second'), follow_up_2: e('third') }) } }] })); }); });
await new Promise(r => groq.listen(0, '127.0.0.1', r)); process.env.GROQ_URL = `http://127.0.0.1:${groq.address().port}`;
const { setSetting, seal, run } = await import('../src/db.js'), engine = await import('../src/engine.js'); setSetting('groq_key', seal('x')); setSetting('ai_provider', 'groq'); setSetting('about', 'Home goods.');
const port = 20000 + process.pid % 20000, base = `http://127.0.0.1:${port}`, db = new DatabaseSync(path.join(dir, 'maildesk.db')), all = (q, ...p) => db.prepare(q).all(...p).map(x => ({ ...x }));
const p = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, DATA_DIR: dir, PORT: port }, stdio: ['ignore', 'pipe', 'inherit'] }); after(() => { p.kill(); groq.close(); db.close(); }); await new Promise(r => p.stdout.once('data', r));
let ck = ''; const call = async (u, body) => { const r = await fetch(base + '/api' + u, { method: body ? 'POST' : 'GET', headers: { cookie: ck, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); ck ||= r.headers.get('set-cookie')?.split(';')[0]; const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j; };
await call('/signup', { email: 'boss@shop.test', password: 'long-enough-1' });
const file = (shop, ...names) => 'Email,First Name,Company\n' + names.map(n => `${n}@shop.test,${n},${shop}`).join('\n');
const bring = async (text, goal, list = '') => { const r = await call('/contacts/import', { text, consent: true, write: true, goal: 'Sell the ' + goal, list });
  for (let i = 0; i < 100 && all('SELECT ai_state s FROM campaigns WHERE id=?', r.campaign)[0].s; i++) await new Promise(r => setTimeout(r, 50)); return r.campaign; };
const review = id => call(`/campaigns/${id}/review`), start = async id => { await call(`/campaigns/${id}/approve`, { version: (await review(id)).version }); await call(`/campaigns/${id}/plan`, { name: 'C' + id, start_hour: 0, end_hour: 24, days: [0, 1, 2, 3, 4, 5, 6], daily_limit: 100 }); await call(`/campaigns/${id}/start`, {}); await call(`/campaigns/${id}/pause`, {}); };
const sent = id => all('SELECT to_addr t, step, subject, body FROM messages WHERE campaign_id=? ORDER BY id', id), who = id => sent(id).filter(m => !m.step).map(m => m.t.split('@')[0]);
// Every campaign runs side by side, in this process, on a made-up clock.
const play = async (ids, days) => { for (const id of ids) run("UPDATE campaigns SET status='running' WHERE id=?", id); const t0 = new Date(2027, 1, 1, 0, 1).getTime(); for (let t = t0; t < t0 + days * engine.DAY; t += 3600000) { run('UPDATE campaigns SET next_send_at=0'); await engine.tick(t); } };

test('two files with the same list name stay two campaigns, while both are still drafts', async () => {
  const a = await bring(file('Tea Shop', 'zoe', 'ann', 'mia'), 'tea', 'December'), b = await bring(file('Mug Shop', 'tom', 'bob'), 'mug', 'December');
  assert.deepEqual([(await review(a)).count, (await review(b)).count], [3, 2], 'the second file is not added to the first draft');
  assert.match((await call('/contacts/import', { text: file('Saved', 'sam'), consent: true, list: 'December' })).savedIn, /^December, /); assert.equal((await review(a)).count, 3, 'nor is a file that is only saved');
  await start(a); await start(b); await play([a, b], 12);
  assert.deepEqual([who(a), who(b)], [['zoe', 'ann', 'mia'], ['tom', 'bob']]);
  for (const [id, item, shop] of [[a, 'tea', 'Tea Shop'], [b, 'mug', 'Mug Shop']]) for (const m of sent(id)) { const n = m.t.split('@')[0]; assert.match(m.body, new RegExp(`^Hi ${n} of ${shop}, ${item} ${['first', 'second', 'third'][m.step]}`)); }
  for (const n of ['zoe', 'ann', 'mia', 'tom', 'bob']) assert.deepEqual(all('SELECT step FROM messages WHERE to_addr=? ORDER BY id', n + '@shop.test').map(x => x.step), [0, 1, 2], n + ' gets the first email, then both follow-ups, once each');
  assert.equal(all("SELECT COUNT(*) n FROM messages WHERE to_addr='sam@shop.test'")[0].n, 0);
});
test('the order of the file is kept, also when some people were here before', async () => {
  const c = await bring(file('Lamp Shop', 'new1', 'mia', 'new2', 'zoe', 'new3'), 'lamp');
  assert.deepEqual((await review(c)).samples.map(s => s.to.split('@')[0]), ['new1', 'mia', 'new2'], 'the page shows the first people of the file');
  await start(c); await play([c], 1); assert.deepEqual(who(c), ['new1', 'mia', 'new2', 'zoe', 'new3']);
  await call('/contacts/import', { text: file('Rug Shop', 'late2', 'ann', 'late1'), consent: true, add_to: c }); const held = (await review(c)).lastHeld; await call(`/campaigns/${c}/held`, { last: held, yes: true }); await play([c], 1);
  assert.deepEqual(who(c).slice(5), ['late2', 'ann', 'late1']);
});

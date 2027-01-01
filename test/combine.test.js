import './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict';
const { run, get, all, setSetting } = await import('../src/db.js'), { importContacts } = await import('../src/contacts.js'), engine = await import('../src/engine.js');
const MIN = 60000, at = new Date(2027, 0, 5, 12).getTime(), id = e => get('SELECT id FROM contacts WHERE email=?', e).id;
const mk = (list, status = 'paused', steps = 3) => { const c = Number(run("INSERT INTO campaigns(name,list,status,approved_at,start_hour,end_hour,days) VALUES(?,?,?,1,0,24,'0,1,2,3,4,5,6')", 'C ' + list, list, status).lastInsertRowid);
  for (let i = 0; i < steps; i++) run('INSERT INTO steps VALUES(?,?,?,?,?)', c, i, i ? 4 : 0, i ? '' : 'Hi', `${list} mail ${i}`); return c; };
const put = (c, email, step = 0, status = 'active', due = 0) => Number(run('INSERT INTO enrollments(campaign_id,contact_id,next_step,status,due_at) VALUES(?,?,?,?,?)', c, id(email), step, status, due).lastInsertRowid);
const inside = c => all('SELECT k.email, e.next_step s, e.status t FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE e.campaign_id=? ORDER BY k.email', c).map(x => `${x.email[0]} ${x.s} ${x.t}`);
const status = c => get('SELECT status s FROM campaigns WHERE id=?', c)?.s;
importContacts('email\n' + 'abcdefghij'.split('').map(x => x + '@w.com').join('\n'));

test('adding people: same emails, a 30 minute wait, nobody twice', async () => {
  const c = mk('A', 'running'), other = mk('B'); put(c, 'a@w.com'); put(other, 'b@w.com'); run("UPDATE contacts SET status='unsubscribed' WHERE email='c@w.com'");
  assert.deepEqual(engine.addPeople(c, ['a', 'b', 'c', 'd', 'd'].map(x => id(x + '@w.com')), at), { added: 1, already: 1, busy: 1, blocked: 1, status: 'running' });
  assert.deepEqual(inside(c), ['a 0 active', 'd 0 active']);
  await engine.tick(at + MIN); await engine.tick(at + 29 * MIN); assert.deepEqual(inside(c), ['a 1 active', 'd 0 active']);
  run('UPDATE campaigns SET next_send_at=0'); assert.equal(engine.nextSend(get('SELECT * FROM campaigns WHERE id=?', c), at + 2 * MIN).why, 'safety', 'a first email is not called a follow-up');
  await engine.tick(at + 31 * MIN); assert.deepEqual(inside(c), ['a 1 active', 'd 1 active']); assert.equal(get("SELECT body b FROM messages ORDER BY id DESC LIMIT 1").b.startsWith('A mail 0'), true);
  run('UPDATE campaigns SET next_send_at=? WHERE id=?', at + 90 * MIN, c); assert.equal(engine.addPeople(c, [id('f@w.com')], at + 32 * MIN, 0).added, 1); await engine.tick(at + 32 * MIN); assert.equal(inside(c)[2], 'f 1 active', 'right away');
  run("UPDATE campaigns SET next_send_at=?, note='Will retry in 15 minutes: x' WHERE id=?", at + 90 * MIN, c); engine.addPeople(c, [id('g@w.com')], at, 0); await engine.tick(at + 40 * MIN); assert.equal(inside(c)[3], 'g 0 active', 'a mail server problem still waits');
  const done = mk('D', 'done'); assert.equal(engine.addPeople(done, [id('e@w.com')], at).status, 'paused', 'a finished one waits for Resume');
  run('DELETE FROM campaigns'); run('DELETE FROM messages');
});
test('combining keeps progress, and nobody gets the first email twice', async () => {
  const x = mk('X', 'running'), y = mk('Y', 'running'), z = mk('Z', 'done');
  put(x, 'a@w.com'); put(x, 'b@w.com', 1, 'active', at + 9e8); const ya = put(y, 'a@w.com', 1, 'active', at + 9e8); put(y, 'd@w.com'); put(y, 'e@w.com', 1, 'replied'); put(x, 'e@w.com'); put(z, 'f@w.com', 3, 'done');
  const t = Number(run('INSERT INTO threads(contact_id,subject) VALUES(?,?)', id('a@w.com'), 'Hi').lastInsertRowid); run('UPDATE enrollments SET thread_id=? WHERE id=?', t, ya);
  run("INSERT INTO messages(thread_id,campaign_id,enrollment_id,step,direction,status,body,at) VALUES(?,?,?,0,'out','sent','m',?)", t, y, ya, at); run('UPDATE campaigns SET next_send_at=? WHERE id=?', at + 20 * MIN, y);
  assert.deepEqual(engine.combine([x, y, z], x), { status: 'running' });
  assert.deepEqual(inside(x), ['a 1 active', 'b 1 active', 'd 0 active', 'e 1 replied', 'f 3 done']); assert.deepEqual([status(y), status(z)], [undefined, undefined]);
  const e = get('SELECT * FROM enrollments WHERE campaign_id=? AND contact_id=?', x, id('a@w.com')), m = get("SELECT * FROM messages WHERE body='m'"); assert.deepEqual([e.thread_id, m.campaign_id, m.enrollment_id], [t, x, e.id]);
  await engine.tick(at + 19 * MIN); assert.equal(inside(x)[2], 'd 0 active', 'the wait is kept'); await engine.tick(at + 21 * MIN); assert.equal(inside(x)[2], 'd 1 active');
  run('DELETE FROM campaigns'); run('DELETE FROM messages');
});
test('a paused campaign never starts by being combined, and drafts work too', () => {
  const x = mk('X', 'running'), y = mk('Y'); put(x, 'a@w.com'); put(y, 'b@w.com'); assert.equal(engine.combine([x, y], x).status, 'paused');
  importContacts('email\ng@w.com', 'DR'); importContacts('email\nh@w.com', 'DS'); const d = mk('DR', 'draft'), s = mk('DS', 'draft');
  assert.throws(() => engine.combine([x, d], d), /already started/); assert.equal(engine.combine([d, s], d).status, 'draft'); assert.equal(get('SELECT approved_at a FROM campaigns WHERE id=?', d).a, null);
  assert.deepEqual(engine.addPeople(d, [id('i@w.com'), id('g@w.com')]).added, 1); assert.equal(engine.combine([x, d], x).status, 'paused'); assert.deepEqual(inside(x).map(v => v[0]), ['a', 'b', 'g', 'h', 'i']);
  const short = mk('S', 'paused', 1); put(short, 'j@w.com'); engine.combine([x, short], x); const one = mk('O', 'paused', 1); run("UPDATE enrollments SET next_step=2 WHERE campaign_id=? AND contact_id=?", x, id('a@w.com')); engine.combine([x, one], one); assert.equal(inside(one)[0], 'a 2 done', 'no emails are left for this person');
  assert.throws(() => engine.combine([one], one), /at least two/); run("INSERT INTO campaigns(id,name,ai_state) VALUES(900,'W','writing')"); assert.throws(() => engine.combine([one, 900], one), /not written yet/); assert.ok(status(one));
});
test('opening the hours, or Send now, ends the wait but not a follow-up', async () => {
  const c = mk('W', 'running'), row = () => get('SELECT * FROM campaigns WHERE id=?', c), nine = new Date(2027, 0, 5, 21).getTime(); run('DELETE FROM enrollments'); run('DELETE FROM messages');
  put(c, 'a@w.com', 0, 'active', nine + 30 * MIN); put(c, 'b@w.com', 1, 'active', nine + 9e8); run('UPDATE campaigns SET start_hour=9, end_hour=18, next_send_at=? WHERE id=?', nine + 9e7, c); const old = row();
  assert.equal(engine.opensNow(old, nine), false); run('UPDATE campaigns SET end_hour=24 WHERE id=?', c); assert.equal(engine.opensNow(old, nine), true); assert.equal(engine.opensNow(row(), nine), false, 'already open: the wait stays');
  await engine.tick(nine); assert.equal(inside(c)[0], 'a 0 active'); engine.releaseWaiting(c); await engine.tick(nine); assert.deepEqual(inside(c), ['a 1 active', 'b 1 active']);
  run("UPDATE campaigns SET status='paused' WHERE id=?", c); assert.throws(() => engine.releaseWaiting(c), /resume/); assert.equal(engine.opensNow(old, nine), false);
});
test('with auto-approve off, added people get nothing until the owner approves them', async () => {
  run('DELETE FROM campaigns'); run('DELETE FROM messages'); run("UPDATE contacts SET status='active'"); const c = mk('H', 'running'), last = () => get("SELECT MAX(id) n FROM enrollments WHERE status='held'").n;
  put(c, 'a@w.com', 1, 'active', at + 9e8); assert.equal(engine.addPeople(c, [id('b@w.com')], at, 0, true).added, 1); await engine.tick(at + MIN); await engine.tick(at + 60 * MIN);
  engine.releaseWaiting(c); await engine.tick(at + 61 * MIN); assert.deepEqual(inside(c), ['a 1 active', 'b 0 held'], 'Send now does not skip the approval'); assert.equal(engine.addPeople(mk('H2'), [id('b@w.com')], at).busy, 1);
  const seen = last(); engine.addPeople(c, [id('d@w.com')], at, 0, true); assert.equal(engine.answerHeld(c, seen, true).people, 1); assert.deepEqual(inside(c), ['a 1 active', 'b 0 active', 'd 0 held'], 'only the people on the page');
  await engine.tick(at + 62 * MIN); assert.equal(inside(c)[1], 'b 1 active'); assert.equal(engine.answerHeld(c, last(), false).people, 1); assert.equal(inside(c).length, 2); assert.throws(() => engine.answerHeld(c, 1e9, true), /already/);
  const done = mk('HD', 'done'); engine.addPeople(done, [id('e@w.com')], at, 0, true); assert.equal(status(done), 'done'); assert.equal(engine.answerHeld(done, last(), true).status, 'running');
  importContacts('email\nf@w.com', 'HR'); const d = mk('HR', 'draft'); engine.addPeople(d, [id('g@w.com')], at, 0, true); assert.equal(get('SELECT approved_at a FROM campaigns WHERE id=?', d).a, null, 'an approved draft needs a new approval');
  const p = mk('HP'), q = mk('HQ'); put(p, 'h@w.com', 0, 'held'); put(q, 'h@w.com', 0, 'held'); put(q, 'i@w.com', 0, 'held'); engine.combine([p, q], p); assert.deepEqual(inside(p), ['h 0 held', 'i 0 held'], 'combining is no approval');
  run('UPDATE campaigns SET approved_at=NULL WHERE id=?', p); assert.throws(() => engine.answerHeld(p, 1e9, true), /changed/);
});
test('with auto-approve off, someone emailed lately is held for the owner instead of dropped', () => {
  run('DELETE FROM campaigns'); run('DELETE FROM messages'); const a = mk('RA', 'running'), b = mk('RB', 'running'); put(a, 'a@w.com', 1, 'active', at);
  assert.equal(engine.addPeople(b, [id('a@w.com')], at, 0).busy, 1, 'never by itself'); assert.deepEqual(engine.addPeople(b, [id('a@w.com')], at, 0, true), { added: 1, already: 0, busy: 0, blocked: 0, status: 'running' }); assert.deepEqual(inside(b), ['a 0 held']);
  assert.equal(get(`SELECT COUNT(*) n FROM contacts k JOIN enrollments e ON e.contact_id=k.id WHERE e.campaign_id=? AND ${engine.RECENT}`, b, b, at).n, 1, 'and the page warns');
  run("UPDATE contacts SET status='unsubscribed' WHERE email='b@w.com'"); assert.equal(engine.addPeople(b, [id('b@w.com')], at, 0, true).blocked, 1, 'unsubscribed people stay out');
});

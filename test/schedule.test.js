import './helpers.js'; import { csv } from './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict';
const { db, all, get, run, setting } = await import('../src/db.js');
const { importContacts, render } = await import('../src/contacts.js');
const engine = await import('../src/engine.js');

db.exec('PRAGMA synchronous=OFF'); // throwaway test database only

test('import: counts, quoting, duplicates, invalid, re-import keeps opt-outs', () => {
  const r = importContacts(csv(4000) + '\nperson1@example.com,x,y\nnot-an-email,x,y', 'main');
  assert.deepEqual([r.added, r.duplicates, r.invalid], [4000, 1, 1]);
  assert.equal(get("SELECT company FROM contacts WHERE email='person7@example.com'").company, 'Shop 7, Ltd');
  run("UPDATE contacts SET status='unsubscribed' WHERE email='person5@example.com'");
  assert.equal(importContacts(csv(10)).updated, 10);
  assert.equal(get("SELECT status FROM contacts WHERE email='person5@example.com'").status, 'unsubscribed');
  assert.equal(importContacts('a1@x.com\nb1@x.com').added, 2);
  assert.equal(importContacts('Name;Email ID\nRavi K;ravi@x.com').added, 1);
  assert.equal(get("SELECT name FROM contacts WHERE email='ravi@x.com'").name, 'Ravi K');
  const miss = new Set();
  assert.equal(render('{{first_name|there}} {{city}}', { fields: '{}', name: '' }, miss), 'there ');
  assert.deepEqual([...miss], ['city']);
});

test('4,000 customers: 100 per weekday inside the window, everyone once', async () => {
  run("INSERT INTO campaigns(name,list,daily_limit) VALUES('A','main',100)");
  run("INSERT INTO steps VALUES(1,0,0,'Hello {{first_name}}','Body')");
  assert.throws(() => engine.startCampaign(1), /Approve/); engine.approveCampaign(1, 1);
  engine.startCampaign(1);
  let now = new Date(2027, 0, 4, 8, 0).getTime(), t0 = now;
  while (get('SELECT status s FROM campaigns WHERE id=1').s === 'running' && now < t0 + 80 * engine.DAY) {
    await engine.tick(now);
    // Ticks before next_send_at do nothing, so jump straight to it (at least one 15s tick).
    now = Math.max(now + 15000, get('SELECT next_send_at n FROM campaigns WHERE id=1').n); if (new Date(now).getHours() >= 18) now = new Date(now).setHours(33, 0, 0, 0);
  }
  const days = all("SELECT localday(at) d, COUNT(*) n, MIN(at) a, MAX(at) b FROM messages GROUP BY d");
  assert.equal(get('SELECT COUNT(*) n, COUNT(DISTINCT to_addr) u FROM messages').n, 3999);
  assert.equal(get('SELECT COUNT(DISTINCT to_addr) u FROM messages').u, 3999);
  assert.ok(days.every(d => d.n <= 100), 'never above limit');
  assert.ok(days.slice(0, -1).every(d => d.n >= 98), 'reaches limit: ' + days.map(d => d.n));
  assert.ok(days.every(d => ![0, 6].includes(new Date(d.a).getDay()) && new Date(d.a).getHours() >= 9 && new Date(d.b).getHours() < 18));
  console.log('days needed', days.length, 'counts', [...new Set(days.map(d => d.n))].join());
});

test('going live discards test sends', () => {
  engine.setMode('live');
  assert.equal(get('SELECT COUNT(*) n FROM messages').n, 0);
  assert.equal(get("SELECT COUNT(*) n FROM enrollments WHERE status='active' AND next_step=0").n, 3999);
  assert.equal(get('SELECT status s FROM campaigns WHERE id=1').s, 'paused');
  assert.throws(() => engine.startCampaign(1), /mailbox/);
  assert.equal(setting('mode'), 'live');
});
test('next sending time is worked out correctly', () => {
  importContacts('email\nnext@x.com', 'N'); run("INSERT INTO campaigns(id,name,list,approved_at,status,days) VALUES(77,'N','N',1,'running','1,2,3,4,5')");
  run("INSERT INTO enrollments(campaign_id,contact_id) SELECT 77,id FROM contacts WHERE email='next@x.com'");
  const at = (...d) => new Date(2027, 0, ...d).getTime(), n = t => { const r = engine.nextSend(get('SELECT * FROM campaigns WHERE id=77'), t); return [r.why, r.at]; }; // 4 Jan 2027 is a Monday
  assert.deepEqual(n(at(4, 10)), ['', at(4, 10)]); assert.deepEqual(n(at(4, 7)), ['hours', at(4, 9)]); assert.deepEqual(n(at(4, 21)), ['hours', at(5, 9)]); assert.deepEqual(n(at(8, 20)), ['hours', at(11, 9)]);
  run('UPDATE enrollments SET next_step=1, due_at=? WHERE campaign_id=77', at(9, 10)); assert.deepEqual(n(at(5, 10)), ['followup', at(11, 9)]);
  run('UPDATE enrollments SET next_step=0, due_at=0 WHERE campaign_id=77'); run('UPDATE campaigns SET next_send_at=? WHERE id=77', at(4, 10, 30)); assert.deepEqual(n(at(4, 10)), ['safety', at(4, 10, 30)]); run("INSERT INTO messages(id,campaign_id,direction,status,at) VALUES(7701,77,'out','test',0)"); assert.deepEqual(n(at(4, 10)), ['pace', at(4, 10, 30)]); run('DELETE FROM messages WHERE id=7701');
  run("UPDATE contacts SET status='unsubscribed' WHERE email='next@x.com'"); assert.equal(n(at(4, 10))[1], null);
});

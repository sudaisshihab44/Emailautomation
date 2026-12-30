import './helpers.js'; import { csv } from './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict';
const { db, all, get, run, setSetting } = await import('../src/db.js');
const { importContacts, deleteContacts } = await import('../src/contacts.js');
const engine = await import('../src/engine.js'), cal = await import('../src/calendar.js');
db.exec('PRAGMA synchronous=OFF'); // throwaway test database only
const sum = p => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.reduce((n, x) => n + x.n, 0)]));
const mk = (list, o = {}) => { const v = { limit: 100, ramp: 0, days: '1,2,3,4,5', ...o }, id = Number(run("INSERT INTO campaigns(name,list,status,approved_at,daily_limit,ramp,days,next_send_at) VALUES('C',?,'running',1,?,?,?,0)", list, v.limit, v.ramp, v.days).lastInsertRowid);
  run("INSERT INTO steps VALUES(?,0,0,'Hi','B')", id); run("INSERT INTO steps VALUES(?,1,3,'','F')", id);
  run("INSERT INTO enrollments(campaign_id,contact_id) SELECT ?, contact_id FROM contact_lists WHERE list=?", id, list); return id; };

test('the plan matches what the sender really does, day by day', async () => {
  importContacts(csv(230), 'P'); const id = mk('P', { ramp: 1 });
  const mon = new Date(2027, 0, 4, 8).getTime(), plan = sum(cal.forecast(new Date(2027, 2, 1).getTime(), mon)), real = {};
  for (let d = 0; d < 40; d++) for (let h = 9; h < 18; h++) for (let i = 0; i < 60; i++) { // every minute of every sending day
    const t = new Date(2027, 0, 4 + d, h, i).getTime(); if ([0, 6].includes(new Date(t).getDay())) break;
    run('UPDATE campaigns SET next_send_at=0 WHERE id=?', id); await engine.tick(t);
  }
  for (const r of all("SELECT localday(at) d, COUNT(*) n FROM messages GROUP BY d")) real[r.d] = r.n;
  assert.equal(Object.values(real).reduce((a, b) => a + b), 460); assert.equal(plan['2027-01-04'], 20); assert.equal(plan['2027-01-05'], 30); assert.equal(plan['2027-01-09'], undefined);
  assert.deepEqual(plan, real);
});
test('campaigns share the mailbox limit in live mode; paused ones and stopped people are not planned', () => {
  run('DELETE FROM messages'); run('DELETE FROM campaigns'); setSetting('mode', 'live');
  const box = Number(run("INSERT INTO mailboxes(email,daily_limit) VALUES('a@shop.com',50)").lastInsertRowid), a = mk('P'), b = mk('P'), now = new Date(2027, 0, 4, 8).getTime();
  run('UPDATE campaigns SET mailbox_id=?', box); let p = cal.forecast(new Date(2027, 0, 9).getTime(), now);
  assert.ok(Object.entries(sum(p)).filter(([k]) => k > '2027-01-04').every(([, n]) => n <= 50), JSON.stringify(p));
  run("UPDATE campaigns SET status='paused' WHERE id=?", a); run("UPDATE enrollments SET status='replied' WHERE campaign_id=? AND id%2", b);
  p = cal.forecast(new Date(2027, 11, 1).getTime(), now); assert.ok(Object.values(p).flat().every(x => x.id === b)); assert.equal(Object.values(sum(p)).reduce((x, y) => x + y), 230); setSetting('mode', 'test');
});
test('activity groups long periods and keeps the totals; bad ranges are refused', () => {
  run('DELETE FROM messages'); const add = (y, m, d, dir, st) => run('INSERT INTO messages(direction,status,at) VALUES(?,?,?)', dir, st, new Date(y, m, d, 23, 59).getTime());
  add(2026, 11, 1, 'out', 'test'); add(2026, 11, 31, 'out', 'test'); add(2026, 11, 31, 'in', 'received'); add(2026, 10, 30, 'out', 'test'); add(2026, 11, 5, 'out', 'failed');
  for (const [from, unit, n, sent] of [['2026-12-01', 'day', 31, 2], ['2026-10-03', 'week', 13, 3], ['2026-01-01', 'month', 12, 3]]) {
    const r = cal.activity(from, '2026-12-31'); assert.deepEqual([r.unit, r.bars.length, r.sent, r.replies], [unit, n, sent, 1]); assert.equal(r.bars.at(-1).to, '2026-12-31'); }
  assert.throws(() => cal.activity('2026-12-02', '2026-12-01'), /before/); assert.throws(() => cal.activity('2020-01-01', '2026-12-01'), /at most/); assert.throws(() => cal.calendar('2026-02-30', '2026-03-01'), /valid date/);
});
test('own dates: save, edit, customer link, reminders carry over, survive deleting the customer', () => {
  const now = new Date(), day = cal.dayKey(now), old = cal.dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3));
  const id = cal.saveEvent({ title: 'Call', day, time: '10:30', kind: 'meeting', email: 'Person1@example.com' }), r = cal.saveEvent({ title: 'Send price', day: old }); cal.saveEvent({ title: 'Past meeting', day: old, kind: 'meeting' });
  assert.equal(cal.dueCount(), 2); assert.deepEqual(cal.overdue().map(e => e.id), [r]);
  let e = cal.calendar(old, day).days[day].events[0]; assert.deepEqual([e.title, e.time, e.email], ['Call', '10:30', 'person1@example.com']);
  cal.saveEvent({ id, title: 'Call again', day, kind: 'meeting', email: 'person1@example.com' }); run('UPDATE events SET done=1 WHERE id=?', r); assert.equal(cal.dueCount(), 1);
  run('DELETE FROM campaigns'); deleteContacts([e.contact_id]); e = cal.calendar(day, day).days[day].events[0]; assert.deepEqual([e.title, e.email], ['Call again', null]);
  for (const [b, m] of [[{ day }, /what this date/], [{ title: 'x', day: 'soon' }, /valid date/], [{ title: 'x', day, time: '25:00' }, /valid time/], [{ title: 'x', day, email: 'no@one.com' }, /No customer/], [{ id: 999, title: 'x', day }, /no longer/]]) assert.throws(() => cal.saveEvent(b), m);
});

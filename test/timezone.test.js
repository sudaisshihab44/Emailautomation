import './helpers.js'; import { csv } from './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict';
const { db, get, run } = await import('../src/db.js'), tz = await import('../src/timezone.js');
const { importContacts } = await import('../src/contacts.js'), engine = await import('../src/engine.js'), cal = await import('../src/calendar.js');
db.exec('PRAGMA synchronous=OFF'); // throwaway test database only
const H = 36e5, C = { days: '0,1,2,3,4,5,6', start_hour: 9, end_hour: 18 }, open = (z, y, m, d) => { tz.setZone(z); return Array.from({ length: 24 }, (_, h) => Date.UTC(y, m - 1, d, h + 5)).filter(t => engine.inWindow(C, t)).map(t => new Date(t).getUTCHours()); };

test('sending hours follow the chosen zone, whatever the computer uses', () => {
  assert.deepEqual([open('America/Chicago', 2027, 1, 5)[0], open('America/Chicago', 2027, 7, 6)[0]], [15, 14], 'Texas 9 AM in winter and in summer');
  assert.equal(open('America/New_York', 2027, 1, 5)[0], 14); assert.equal(open('America/Los_Angeles', 2027, 1, 5)[0], 17); assert.equal(open('America/Phoenix', 2027, 7, 6)[0], 16); assert.equal(open('Asia/Kolkata', 2027, 1, 5).length, 9);
});
test('days, counts and dates change at Texas midnight, also on clock-change days', () => {
  tz.setZone('America/Chicago');
  const late = Date.UTC(2027, 0, 6, 5, 59), next = Date.UTC(2027, 0, 6, 6, 1); // 11:59 PM and 12:01 AM
  assert.deepEqual([late, next].map(cal.dayKey), ['2027-01-05', '2027-01-06']); assert.deepEqual([late, next].map(t => get('SELECT localday(?) d', t).d), ['2027-01-05', '2027-01-06']);
  for (const [d, hours] of [['2027-03-14', 23], ['2027-11-07', 25], ['2027-06-01', 24]]) { const a = cal.dayStart(d); assert.equal((new Date(a).setHours(24, 0, 0, 0) - a) / H, hours, d); }
});
test('a campaign sends only between 9 AM and 6 PM in Texas across both clock changes, and the plan agrees', async () => {
  importContacts(csv(130), 'T');
  for (const [y, m, d] of [[2027, 2, 12], [2027, 10, 5]]) {
    run('DELETE FROM messages'); run('DELETE FROM campaigns'); tz.setZone('America/Chicago');
    const id = Number(run("INSERT INTO campaigns(name,list,status,approved_at,daily_limit,days,next_send_at) VALUES('T','T','running',1,40,?,0)", C.days).lastInsertRowid);
    run("INSERT INTO steps VALUES(?,0,0,'Hi','B')", id); run("INSERT INTO enrollments(campaign_id,contact_id) SELECT ?, contact_id FROM contact_lists WHERE list='T'", id);
    const t0 = new Date(y, m, d, 0).getTime(), plan = Object.fromEntries(Object.entries(cal.forecast(t0 + 9 * 24 * H, t0)).map(([k, v]) => [k, v[0].n])), real = {};
    for (let t = t0; t < t0 + 5 * 24 * H; t += 120000) { run('UPDATE campaigns SET next_send_at=0 WHERE id=?', id); await engine.tick(t); }
    const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' });
    for (const r of db.prepare('SELECT at FROM messages').all()) { const h = Number(f.format(r.at)); assert.ok(h >= 9 && h < 18, `sent at ${h}`); real[cal.dayKey(r.at)] = (real[cal.dayKey(r.at)] || 0) + 1; }
    assert.deepEqual(Object.values(real), [40, 40, 40, 10]); assert.deepEqual(plan, real);
  }
});
test('unknown zones are ignored; clearing goes back to the computer', () => {
  const before = tz.current(); run("UPDATE settings SET value='Mars/Base' WHERE key='time_zone'"); assert.notEqual(tz.current(), 'Mars/Base'); tz.setZone(''); assert.equal(tz.inUSA(), false); assert.equal(before, 'America/Chicago');
});

import './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict'; import { parse } from 'csv-parse/sync';
const { run } = await import('../src/db.js'); const { importContacts } = await import('../src/contacts.js'); const { newText, repliesCsv } = await import('../src/exports.js');
test('only the new part of a reply is kept', () => {
  assert.equal(newText('Yes please\r\n\r\nOn Mon, Dec 28, 2026 at 9:00 AM Shop <me@shop.com>\r\nwrote:\r\n> Hi\r\n'), 'Yes please');
  assert.equal(newText('Hello\n-----Original Message-----\nold'), 'Hello'); assert.equal(newText('On Monday I am free.\nCall me'), 'On Monday I am free.\nCall me'); assert.equal(newText(null), '');
});
test('replies export: people who answered, newest first, safe in Excel', () => {
  importContacts('email,name,company\nann@x.com,Ann,"Shop, Ltd"\nbob@x.com,Bob,\ncat@x.com,Cat,\ndan@x.com,Dan,');
  run("INSERT INTO campaigns(name) VALUES('Welcome')");
  const at = new Date(2026, 11, 28, 9).getTime(); let n = 0;
  const say = (who, dir, body, status = dir === 'in' ? 'received' : 'sent') => run('INSERT INTO messages(thread_id,campaign_id,direction,status,body,at) VALUES(?,?,?,?,?,?)', who, dir === 'out' ? 1 : null, dir, status, body, at + n++ * 60000);
  for (const k of [1, 2, 3, 4]) { run("INSERT INTO threads(contact_id,subject) VALUES(?,'Hi')", k); say(k, 'out', 'Our offer'); }
  say(1, 'in', 'What size?'); say(1, 'out', '30 cm'); say(1, 'out', 'never arrived', 'failed'); say(3, 'in', 'Out of office', 'auto'); say(2, 'in', '=HYPERLINK("http://bad")\n\nOn Monday Shop wrote:\n> Our offer'); say(1, 'in', 'Great, "send" it');
  const csv = repliesCsv(), rows = parse(csv, { columns: true, bom: true });
  assert.deepEqual(rows.map(r => r.email), ['ann@x.com', 'bob@x.com']);
  assert.deepEqual([rows[0].company, rows[0].replies, rows[0].campaigns, rows[0].last_message, rows[0].first_reply], ['Shop, Ltd', '2', 'Welcome', 'Great, "send" it', '2026-12-28 09:04']);
  assert.match(rows[0].conversation, /You: Our offer\n\n.*Customer: What size\?\n\n.*You: 30 cm/); assert.doesNotMatch(rows[0].conversation, /never arrived/);
  assert.equal(rows[1].last_message, "'=HYPERLINK(\"http://bad\")");
});

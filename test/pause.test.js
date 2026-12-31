import './helpers.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict';
import http from 'node:http'; import { SMTPServer } from 'smtp-server';
let asked = ''; // a stand-in for Groq that remembers what it was told
const ai = http.createServer((q, r) => { let d = ''; q.on('data', x => d += x); q.on('end', () => { asked = d; r.setHeader('Content-Type', 'application/json');
  r.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ first: { subject: 'Hi', body: 'a' }, follow_up_1: { subject: '', body: 'b' }, follow_up_2: { subject: '', body: 'c' } }) } }] })); }); });
await new Promise(r => ai.listen(0, '127.0.0.1', r)); after(() => ai.close()); process.env.GROQ_URL = `http://127.0.0.1:${ai.address().port}`;
const { get, run, setSetting, seal } = await import('../src/db.js');
const { importContacts } = await import('../src/contacts.js');
const engine = await import('../src/engine.js'); const { ingest } = await import('../src/inbox.js'); const { writeCampaign } = await import('../src/ai.js');
let during = () => {}, fail = false; const got = [];
const srv = new SMTPServer({ authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false, onAuth: (a, s, cb) => cb(null, { user: 'x' }),
  onRcptTo: (a, s, cb) => { during(); fail ? cb(Object.assign(new Error('4.3.0 try later'), { responseCode: 451 })) : cb(); },
  onData: (st, s, cb) => { let d = ''; st.on('data', x => d += x); st.on('end', () => { got.push(d); cb(); }); } });
await new Promise(r => srv.listen(0, '127.0.0.1', r)); after(() => srv.close());
run('INSERT INTO mailboxes(name,email,username,secret,smtp_host,smtp_port,daily_limit) VALUES(?,?,?,?,?,?,?)', 'Me', 'me@shop.com', 'me', seal('pw'), '127.0.0.1', srv.server.address().port, 500);
for (const [k, v] of [['mode', 'live'], ['business_name', 'Shop'], ['address', '1 Road']]) setSetting(k, v);
importContacts('email\n' + Array.from({ length: 9 }, (_, i) => `p${i}@x.com`).join('\n'));
const now = new Date(2027, 0, 4, 9).getTime();
const make = (body = 'Hello there', next = 'Second') => { const id = Number(run("INSERT INTO campaigns(name,mailbox_id,days,start_hour,end_hour) VALUES('C',1,'0,1,2,3,4,5,6',0,24)").lastInsertRowid);
  run("INSERT INTO steps VALUES(?,0,0,'Hi',?)", id, body); run("INSERT INTO steps VALUES(?,1,3,'',?)", id, next); return id; };
const begin = id => { engine.approveCampaign(id, 1); engine.startCampaign(id); return id; };
const row = id => get('SELECT * FROM campaigns WHERE id=?', id), clear = () => run("UPDATE campaigns SET status='done'");

test('Pause pressed while an email is being sent stays paused, even when the server fails', async () => {
  const id = begin(make()); fail = true; during = () => run("UPDATE campaigns SET status='paused' WHERE id=?", id);
  await engine.tick(now); fail = false; during = () => {};
  assert.equal(row(id).status, 'paused'); clear();
});
test('a campaign paused while another one is sending sends nothing', async () => {
  const a = begin(make()), b = begin(make()); got.length = 0; during = () => run("UPDATE campaigns SET status='paused' WHERE id=?", b);
  await engine.tick(now); during = () => {};
  assert.equal(got.length, 1); assert.equal(row(a).status, 'running'); assert.equal(get('SELECT COUNT(*) n FROM messages WHERE campaign_id=?', b).n, 0); clear();
});
test('sentences with missing words are not approved, resumed or sent', async () => {
  for (const t of ['The board measures\\ and arrives soon.', 'It arrives in  days.', 'Free returns within  if it is not a match.']) assert.throws(() => engine.approveCampaign(make(t), 1), /missing near/, t);
  for (const t of ['Good.  Two spaces after a full stop.', 'Hi {{first_name|there}},\n\n  - a list\n  - of things', 'One  \ntwo']) engine.approveCampaign(make(t), 1);
  const id = begin(make()); run("UPDATE steps SET body='It arrives in  days.' WHERE campaign_id=? AND position=0", id); got.length = 0; // approved by an older version
  await engine.tick(now); assert.equal(got.length, 0); assert.equal(row(id).status, 'paused'); assert.match(row(id).note, /missing near/); assert.throws(() => engine.startCampaign(id));
  assert.match(engine.oddWords({ subject: '', body: 'covered by our return policy of and we will help' }), /may be missing/); assert.equal(engine.oddWords({ subject: 'Hi', body: 'It is so easy to clean.' }), ''); clear();
});
test('after a pause for bounces the owner can resume, and new bounces pause it again', async () => {
  const id = begin(make()), add = (n, st) => { for (let i = 0; i < n; i++) run("INSERT INTO messages(campaign_id,mailbox_id,direction,status,at) VALUES(?,1,'out',?,1)", id, st); };
  add(47, 'sent'); add(5, 'bounced'); await engine.tick(now); assert.match(row(id).note, /bounced/); assert.equal(row(id).status, 'paused');
  engine.startCampaign(id); await engine.tick(now); assert.equal(row(id).status, 'running');
  add(47, 'sent'); add(5, 'bounced'); await engine.tick(now); assert.equal(row(id).status, 'paused'); clear();
});
test('polite ways to say STOP count, ordinary sentences do not', async () => {
  const m = get('SELECT * FROM mailboxes'); let i = 0;
  const send = async t => { const from = `s${i++}@x.com`; importContacts('email\n' + from); return ingest(m, `From: ${from}\r\nTo: me@shop.com\r\nSubject: Re: Hi\r\nMessage-ID: <s${i}@x.com>\r\n\r\n${t}\r\n\r\nOn Monday Me wrote:\r\n> Hello\r\n`); };
  for (const t of ['STOP', 'Stop.', 'stop please', 'Please stop', 'Please unsubscribe me', 'Stop emailing me', 'stop sending me these emails', 'Remove me from your list', 'Take me off your mailing list, thanks', 'opt out', 'Unsubscribe!']) assert.equal(await send(t), 'unsubscribe', t);
  for (const t of ['Please stop by tomorrow', 'Stop the order', 'Does the smell stop?', 'How do I unsubscribe my brother?', 'Remove me from the first order only', 'Stop sending the blue one, send red']) assert.equal(await send(t), 'reply', t);
});
test('the AI is not shown lines the owner has not filled in', async () => {
  setSetting('groq_key', seal('k')); setSetting('about', 'Price: $79.\nSize: [write the size]\nReturns: [ADD: rule]\nDishwasher safe.'); await writeCampaign('Say hello');
  assert.match(asked, /\$79/); assert.match(asked, /Dishwasher/); assert.doesNotMatch(asked, /write the size|Returns:/); assert.match(asked, /cannot attach files/);
  setSetting('about', 'Size: [write the size]'); await assert.rejects(writeCampaign('x'), /Describe your product/);
});
test('a conversation goes on after its mailbox was removed', async () => {
  const contact = get("SELECT * FROM contacts WHERE email='p0@x.com'"), id = Number(run("INSERT INTO threads(contact_id,mailbox_id,subject) VALUES(?,99,'Hi')", contact.id).lastInsertRowid); got.length = 0;
  await engine.sendManual({ thread_id: id, contact, mailbox_id: 99, subject: 'Re: Hi', body: 'Hello again' });
  assert.equal(got.length, 1); assert.match(got[0], /From: Me <me@shop\.com>/); assert.equal(get('SELECT mailbox_id m FROM threads WHERE id=?', id).m, 1);
  await assert.rejects(engine.sendManual({ contact, mailbox_id: 99, subject: 'New', body: 'x' }), /Choose a mailbox/);
});

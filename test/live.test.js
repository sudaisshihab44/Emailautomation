import './helpers.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict';
import { SMTPServer } from 'smtp-server';
const { all, get, run, setSetting, seal } = await import('../src/db.js');
const { importContacts } = await import('../src/contacts.js');
const engine = await import('../src/engine.js');
const { ingest } = await import('../src/inbox.js');
const got = []; let mode = 'ok';
const srv = new SMTPServer({ authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false,
  onAuth: (a, s, cb) => mode === 'auth' ? cb(new Error('bad login')) : cb(null, { user: 'x' }),
  onRcptTo: (a, s, cb) => { const e = (c, m) => Object.assign(new Error(m), { responseCode: c });
    if (a.address.startsWith('gone')) return cb(e(550, '5.1.1 user unknown'));
    if (mode === 'quota') return cb(e(550, '5.4.5 Daily user sending limit exceeded'));
    if (mode === 'busy') return cb(e(451, '4.3.0 try later')); cb(); },
  onData: (st, s, cb) => { let d = ''; st.on('data', x => d += x); st.on('end', () => { got.push(d); cb(); }); } });
await new Promise(r => srv.listen(0, '127.0.0.1', r)); after(() => srv.close());
run('INSERT INTO mailboxes(name,email,username,secret,smtp_host,smtp_port,daily_limit) VALUES(?,?,?,?,?,?,?)', 'Me', 'me@shop.com', 'me', seal('pw'), '127.0.0.1', srv.server.address().port, 150);
setSetting('mode', 'live'); setSetting('business_name', 'Shop'); setSetting('address', '1 Road'); setSetting('public_url', 'https://app.shop.com');
importContacts('email,name\ngone@x.com,G\nann@x.com,Ann\nbob@x.com,Bob\ncat@x.com,Cat\ndan@x.com,Dan\neve@x.com,Eve');
run("INSERT INTO campaigns(name,mailbox_id,days,start_hour,end_hour) VALUES('L',1,'0,1,2,3,4,5,6',0,24)");
run("INSERT INTO steps VALUES(1,0,0,'Hi {{name}}','Offer')"); run("INSERT INTO steps VALUES(1,1,3,'','Second')");
engine.approveCampaign(1, 1); engine.startCampaign(1);
let now = new Date(2027, 0, 4, 9).getTime();
const go = async () => { run('UPDATE campaigns SET next_send_at=0'); await engine.tick(now += 60000); };
const status = e => get('SELECT status s FROM contacts WHERE email=?', e).s;
const enr = e => get('SELECT e.* FROM enrollments e JOIN contacts k ON k.id=e.contact_id WHERE k.email=?', e);
const m = get('SELECT * FROM mailboxes'); const out = e => get("SELECT * FROM messages WHERE to_addr=? ORDER BY id DESC", e);

test('bounce on send stops that customer only; headers are right', async () => {
  await go(); assert.equal(status('gone@x.com'), 'bounced'); assert.equal(out('gone@x.com').status, 'bounced');
  await go(); assert.equal(out('ann@x.com').status, 'sent');
  assert.match(got[0], /List-Unsubscribe: <https:\/\/app\.shop\.com\/u\//); assert.match(got[0], /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
  assert.match(got[0], /Subject: Hi Ann/); assert.match(got[0], /Unsubscribe: https/);
});
test('provider limits, bad login and temporary errors never mark the customer or skip them', async () => {
  for (const [k, st] of [['quota', 'paused'], ['auth', 'paused'], ['busy', 'running']]) {
    mode = k; await go();
    assert.equal(get('SELECT status s FROM campaigns').s, st, k); assert.equal(status('bob@x.com'), 'active'); assert.equal(enr('bob@x.com').next_step, 0, k);
    run("UPDATE campaigns SET status='running'"); run('UPDATE enrollments SET due_at=0 WHERE next_step=0');
  }
  mode = 'ok'; for (let i = 0; i < 4; i++) await go();
  for (const e of ['bob', 'cat', 'dan', 'eve']) assert.equal(out(e + '@x.com').status, 'sent');
  assert.equal(got.length, 5);
});
const mail = (from, ref, body, extra = '') => `From: ${from}\r\nTo: me@shop.com\r\nSubject: Re: Hi\r\nMessage-ID: <${Math.random()}@x.com>\r\nIn-Reply-To: ${ref}\r\n${extra}\r\n${body}\r\n`;
test('incoming mail: reply, STOP, auto-reply, stranger, bounce, forged bounce', async () => {
  assert.equal(await ingest(m, mail('ann@x.com', out('ann@x.com').message_id, 'Please stop by tomorrow')), 'reply'); assert.equal(enr('ann@x.com').status, 'replied'); assert.equal(status('ann@x.com'), 'active');
  assert.equal(await ingest(m, mail('bob@x.com', out('bob@x.com').message_id, 'STOP')), 'unsubscribe'); assert.equal(status('bob@x.com'), 'unsubscribed');
  assert.equal(await ingest(m, mail('cat@x.com', out('cat@x.com').message_id, 'On holiday', 'Auto-Submitted: auto-replied\r\n')), 'auto'); assert.equal(enr('cat@x.com').status, 'active');
  assert.equal(await ingest(m, mail('stranger@y.com', '<none@y>', 'hello')), 'ignored');
  const b = id => `From: mailer-daemon@g.com\r\nSubject: failed\r\nContent-Type: text/plain\r\n\r\nStatus: 5.1.1\r\nuser unknown\r\nMessage-ID: ${id}\r\n`;
  assert.equal(await ingest(m, b('<forged@z.com>')), 'ignored');
  assert.equal(await ingest(m, b(out('dan@x.com').message_id)), 'bounce'); assert.equal(status('dan@x.com'), 'bounced');
});
test('follow-ups go only to people who did not answer, in the same thread', async () => {
  now += 3 * engine.DAY; got.length = 0; for (let i = 0; i < 6; i++) await go();
  const to = got.map(g => /^To: (.*)$/m.exec(g)[1].replace(/[<>\r]/g, '')).sort(); assert.deepEqual(to, ['cat@x.com', 'eve@x.com']);
  assert.match(got[0], /In-Reply-To: </); assert.match(got[0], /Subject: Re: Hi/); assert.equal(get('SELECT status s FROM campaigns').s, 'done');
});
test('manual reply sends, and is refused for unsubscribed people', async () => {
  const k = e => get('SELECT * FROM contacts WHERE email=?', e); got.length = 0;
  await engine.sendManual({ thread_id: enr('ann@x.com').thread_id, contact: k('ann@x.com'), mailbox_id: 1, subject: 'Re: Hi', body: 'Sure' }); assert.equal(got.length, 1);
  await assert.rejects(engine.sendManual({ contact: k('bob@x.com'), mailbox_id: 1, subject: 'x', body: 'y' }), /unsubscribed/);
});
test('a send cut off by a crash is flagged, not repeated', () => { run("UPDATE messages SET status='sending' WHERE to_addr='eve@x.com'"); engine.recover(); assert.equal(out('eve@x.com').status, 'unknown'); });
test('a live campaign with sample addresses will not start', () => {
  importContacts('email\nfake@example.com', 'S'); run("INSERT INTO campaigns(id,name,mailbox_id,list,approved_at) VALUES(9,'S',1,'S',1)"); run("INSERT INTO steps VALUES(9,0,0,'s','b')");
  assert.throws(() => engine.startCampaign(9), /sample/); assert.equal(get('SELECT COUNT(*) n FROM enrollments WHERE campaign_id=9').n, 0);
});

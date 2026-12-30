import './helpers.js'; import net from 'node:net'; import test, { after } from 'node:test'; import assert from 'node:assert/strict'; import hoodiecrow from 'hoodiecrow-imap';
process.env.RETRY_MS = 20;
const { all, get, run, seal } = await import('../src/db.js'); const { importContacts } = await import('../src/contacts.js'); const { syncAll } = await import('../src/inbox.js');
const raw = (from, id, body, x = '') => `From: ${from}\r\nTo: me@shop.com\r\nSubject: Hello\r\nDate: ${new Date().toUTCString()}\r\nMessage-ID: <${id}>\r\n${x}\r\n${body}\r\n`;
const imap = hoodiecrow({ plugins: ['ID', 'LITERALPLUS'], storage: { INBOX: { messages: [
  { raw: raw('ann@x.com', '1@x', 'First question') }, { raw: raw('stranger@y.com', '2@y', 'Buy this') },
  { raw: raw('bob@x.com', '3@x', 'Pr=C3=A9cis =E2=82=B9500', 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n') } ] } } });
await new Promise(r => imap.listen(0, '127.0.0.1', r)); const port = (imap.server || imap).address().port;
after(() => { imap.close?.(); setTimeout(() => process.exit(), 200).unref(); });
importContacts('email,name\nann@x.com,Ann\nbob@x.com,Bob');
run('INSERT INTO mailboxes(email,username,secret,imap_host,imap_port) VALUES(?,?,?,?,?)', 'me@shop.com', 'testuser', seal('testpass'), '127.0.0.1', port);
const box = () => get('SELECT * FROM mailboxes'), bodies = () => all("SELECT body FROM messages WHERE direction='in' ORDER BY id").map(m => m.body.trim());

test('first check reads customer mail only and leaves it unread in the mailbox', async () => {
  await syncAll(); assert.equal(box().last_error, null); assert.deepEqual(bodies(), ['First question', 'Précis ₹500']); assert.equal(box().last_uid, 3);
  assert.ok(imap.getMailbox('INBOX').messages.every(m => !m.flags.includes('\\Seen')));
});
test('later checks add only new mail', async () => {
  await syncAll(); assert.equal(bodies().length, 2);
  imap.appendMessage('INBOX', [], new Date(), raw('ann@x.com', '4@x', 'Second question')); await syncAll(); assert.equal(bodies().at(-1), 'Second question'); assert.equal(box().last_uid, 4);
});
test('a rebuilt mailbox is read again without duplicates', async () => { run("UPDATE mailboxes SET uidvalidity='old', last_uid=900"); await syncAll(); assert.equal(bodies().length, 3); assert.equal(box().last_uid, 4); });
test('a wrong password is reported and nothing is lost', async () => { run('UPDATE mailboxes SET secret=?', seal('nope')); await syncAll(); assert.match(box().last_error, /password/); assert.equal(bodies().length, 3); assert.equal(box().last_uid, 4); });
test('a dropped connection is retried; only a long outage is shown', async () => {
  let drops = 2, tries = 0;
  const proxy = net.createServer(c => { tries++; c.on('error', () => {}); if (drops-- > 0) return c.destroy(); const u = net.connect(port, '127.0.0.1'); u.on('error', () => {}); c.pipe(u).pipe(c); });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r)); proxy.unref();
  run('UPDATE mailboxes SET secret=?, imap_port=?, last_error=NULL', seal('testpass'), proxy.address().port);
  imap.appendMessage('INBOX', [], new Date(), raw('bob@x.com', '5@x', 'After the drop')); await syncAll();
  assert.equal(tries, 3); assert.equal(box().last_error, null); assert.equal(bodies().at(-1), 'After the drop');
  drops = 99; await syncAll(); assert.equal(box().last_error, null);
  run('UPDATE mailboxes SET last_sync=?', Date.now() - 11 * 60000); await syncAll(); assert.match(box().last_error, /10 minutes/);
});

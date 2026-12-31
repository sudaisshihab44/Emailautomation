import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { all, get, run, tx, unseal } from './db.js';
import { stopContact } from './contacts.js';

export function imapClient(m) {
  const local = ['127.0.0.1', 'localhost'].includes(m.imap_host);
  const c = new ImapFlow({ host: m.imap_host, port: m.imap_port, secure: m.imap_port === 993, doSTARTTLS: m.imap_port === 993 ? undefined : !local,
    auth: { user: m.username, pass: unseal(m.secret) }, logger: false, connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000 });
  c.on('error', () => {}); // failures also reject the pending call, which is where they are handled
  return c;
}

// Only when the first line says nothing else, so "Please stop by tomorrow" stays a normal reply.
const STOP = /^\s*(?:please,?\s+)?(?:stop(?:\s+(?:emailing|mailing|contacting|messaging)(?:\s+me)?|\s+(?:sending\s+)?(?:me\s+)?(?:these\s+|the\s+|your\s+|all\s+)?(?:e-?mails?|mails?|messages?))?|unsubscribe(?:\s+me)?|(?:remove|take) me(?:\s+(?:from|off)\s+(?:your|this|the)\s+(?:mailing\s+|e-?mail\s+)?list)?|opt(?:\s+me)?[ -]?out)(?:[\s,]+(?:please|now|thanks|thank you))*[\s.!]*$/i;

/** Store one incoming email if it belongs to a customer. Returns what it was. */
export async function ingest(m, raw) {
  const mail = await simpleParser(raw, { skipImageLinks: true });
  const from = (mail.from?.value?.[0]?.address || '').toLowerCase();
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
  const at = Math.min(mail.date?.getTime() || Date.now(), Date.now());

  if (/^(mailer-daemon|postmaster)@/.test(from) || /report-type="?delivery-status/i.test(text)) {
    // Trust a bounce only when it quotes a message we really sent.
    for (const id of new Set(text.match(/<[^<>\s]+@[^<>\s]+>/g) || [])) {
      const sent = get("SELECT m.*, t.contact_id FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.message_id=? AND m.direction='out' AND m.mailbox_id=?", id, m.id);
      if (!sent) continue;
      if (!/^Status:\s*5\./mi.test(text)) return 'delay';
      const hard = /^Status:\s*5\.1\.[0-36]/mi.test(text) || /user unknown|no such user|does not exist/i.test(text);
      tx(() => {
        run("UPDATE messages SET status='bounced', error='Returned by the receiving server' WHERE id=?", sent.id);
        if (hard) stopContact(sent.contact_id, 'bounced');
      });
      return 'bounce';
    }
    return 'ignored';
  }

  if (!from || from === m.email.toLowerCase()) return 'ignored';
  const refs = [mail.inReplyTo, ...[].concat(mail.references || [])].filter(Boolean);
  let thread = null;
  for (const id of refs) if ((thread = get('SELECT t.* FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.message_id=? AND m.mailbox_id=?', id, m.id))) break;
  const sender = get('SELECT * FROM contacts WHERE email=?', from);
  if (!thread && !sender) return 'ignored';
  const messageId = mail.messageId || `<uid-${m.id}-${at}-${from}>`;
  if (get('SELECT 1 x FROM messages WHERE message_id=?', messageId)) return 'duplicate';

  const h = k => String(mail.headers.get(k) ?? '').toLowerCase();
  const auto = (h('auto-submitted') && h('auto-submitted') !== 'no') || !!h('x-autoreply') || h('precedence') === 'auto_reply';
  const body = (mail.text || '').slice(0, 200000);
  const firstLine = body.split('\n').find(l => l.trim()) || '';
  const contactId = thread?.contact_id ?? sender.id;
  const stop = !auto && (STOP.test(firstLine) || /^\s*unsubscribe\s*$/i.test(mail.subject || ''));
  tx(() => {
    const threadId = thread?.id ?? Number(run('INSERT INTO threads(contact_id,mailbox_id,subject,last_at) VALUES(?,?,?,?)', contactId, m.id, mail.subject || '(no subject)', at).lastInsertRowid);
    run(`INSERT INTO messages(thread_id,mailbox_id,direction,message_id,refs,from_addr,to_addr,subject,body,status,at) VALUES(?,?,'in',?,?,?,?,?,?,?,?)`,
      threadId, m.id, messageId, refs.join(' '), from, m.email, mail.subject || '', body, auto ? 'auto' : 'received', at);
    run('UPDATE threads SET unread=1, has_reply=1, last_at=MAX(last_at,?) WHERE id=?', at, threadId);
    if (stop) stopContact(contactId, 'unsubscribed');
    else if (!auto) run("UPDATE enrollments SET status='replied' WHERE contact_id=? AND status IN ('active','done','held')", contactId);
  });
  return stop ? 'unsubscribe' : auto ? 'auto' : 'reply';
}

const RETRY_MS = Number(process.env.RETRY_MS) || 5000, PATIENCE = 10 * 60000;
/** Short connection drops are normal: try three times, and show a problem only when nothing was read for 10 minutes. */
async function syncOne(m) {
  let error;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(r => setTimeout(r, RETRY_MS));
    const now = get('SELECT * FROM mailboxes WHERE id=?', m.id); // progress made by an earlier try is kept
    if (!now || !(error = await readMail(now))) return;
    if (error.authenticationFailed) break;
  }
  const text = String(error.responseText || error.message).slice(0, 200), brief = !error.authenticationFailed && m.last_sync > Date.now() - PATIENCE;
  console.error(`Reading mail failed (${m.email}): ${text}`);
  run('UPDATE mailboxes SET last_error=? WHERE id=?', brief ? null : error.authenticationFailed ? 'The password was not accepted. ' + text : `No connection for over 10 minutes. Social Ops keeps trying. (${text})`, m.id);
}

/** Returns the error, or nothing when all went well. */
async function readMail(m) {
  const c = imapClient(m);
  try {
    await c.connect();
    const box = await c.mailboxOpen('INBOX', { readOnly: true }); // never changes read/unread in your real inbox
    const validity = String(box.uidValidity);
    const fresh = m.uidvalidity !== validity;
    const uids = (await c.search(fresh ? { since: new Date(Date.now() - 14 * 86400000) } : { uid: `${m.last_uid + 1}:*` }, { uid: true }) || [])
      .filter(u => fresh || u > m.last_uid).sort((a, b) => a - b);
    if (fresh) run('UPDATE mailboxes SET uidvalidity=?, last_uid=0 WHERE id=?', validity, m.id);
    for (const uid of uids) {
      const msg = await c.fetchOne(String(uid), { source: { maxLength: 5e6 } }, { uid: true });
      if (msg?.source) try { await ingest(m, msg.source); } catch (e) { console.error(`Could not read message ${uid}:`, e.message); }
      run('UPDATE mailboxes SET last_uid=? WHERE id=?', uid, m.id);
    }
    if (fresh && !uids.length) run('UPDATE mailboxes SET last_uid=? WHERE id=?', Math.max(0, Number(box.uidNext) - 1), m.id);
    run('UPDATE mailboxes SET last_sync=?, last_error=NULL WHERE id=?', Date.now(), m.id);
  } catch (e) {
    return e;
  } finally { c.close(); }
}

let syncing = null;
export const syncAll = () => syncing ??= Promise.all(all('SELECT * FROM mailboxes').map(syncOne)).finally(() => { syncing = null; });

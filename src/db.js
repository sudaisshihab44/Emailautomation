import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve(import.meta.dirname, '../data');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(path.join(DATA_DIR, 'maildesk.db'));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, expires INTEGER);
CREATE TABLE IF NOT EXISTS mailboxes(
  id INTEGER PRIMARY KEY, name TEXT, email TEXT UNIQUE, username TEXT, secret TEXT,
  smtp_host TEXT, smtp_port INTEGER, imap_host TEXT, imap_port INTEGER,
  daily_limit INTEGER DEFAULT 150, last_uid INTEGER DEFAULT 0, uidvalidity TEXT,
  last_sync INTEGER, last_error TEXT);
CREATE TABLE IF NOT EXISTS contacts(
  id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, company TEXT, fields TEXT DEFAULT '{}',
  status TEXT DEFAULT 'active', token TEXT UNIQUE, created INTEGER);
CREATE TABLE IF NOT EXISTS contact_lists(contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  list TEXT, PRIMARY KEY(contact_id, list));
CREATE TABLE IF NOT EXISTS campaigns(
  id INTEGER PRIMARY KEY, name TEXT, mailbox_id INTEGER REFERENCES mailboxes(id), list TEXT DEFAULT '',
  status TEXT DEFAULT 'draft', daily_limit INTEGER DEFAULT 100, start_hour INTEGER DEFAULT 9,
  end_hour INTEGER DEFAULT 18, days TEXT DEFAULT '1,2,3,4,5', ramp INTEGER DEFAULT 0,
  next_send_at INTEGER DEFAULT 0, note TEXT DEFAULT '', created INTEGER);
CREATE TABLE IF NOT EXISTS steps(campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
  position INTEGER, delay_days INTEGER, subject TEXT, body TEXT, PRIMARY KEY(campaign_id, position));
CREATE TABLE IF NOT EXISTS threads(id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id),
  mailbox_id INTEGER, subject TEXT, unread INTEGER DEFAULT 0, has_reply INTEGER DEFAULT 0, last_at INTEGER);
CREATE TABLE IF NOT EXISTS enrollments(id INTEGER PRIMARY KEY,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE, contact_id INTEGER REFERENCES contacts(id),
  thread_id INTEGER, next_step INTEGER DEFAULT 0, due_at INTEGER DEFAULT 0, status TEXT DEFAULT 'active',
  UNIQUE(campaign_id, contact_id));
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, thread_id INTEGER REFERENCES threads(id),
  mailbox_id INTEGER, campaign_id INTEGER, enrollment_id INTEGER, step INTEGER, direction TEXT,
  message_id TEXT UNIQUE, refs TEXT DEFAULT '', from_addr TEXT, to_addr TEXT, subject TEXT, body TEXT,
  status TEXT, error TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS drafts(id INTEGER PRIMARY KEY, thread_id INTEGER, mailbox_id INTEGER,
  to_addr TEXT, subject TEXT, body TEXT, updated INTEGER);
DROP INDEX IF EXISTS i_enr;
CREATE INDEX IF NOT EXISTS i_enr_next ON enrollments(campaign_id, status, next_step DESC, id);
CREATE INDEX IF NOT EXISTS i_msg_at ON messages(direction, at);
CREATE INDEX IF NOT EXISTS i_msg_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS i_msg_camp ON messages(campaign_id, status);
CREATE INDEX IF NOT EXISTS i_thr_contact ON threads(contact_id);
CREATE INDEX IF NOT EXISTS i_enr_contact ON enrollments(contact_id);
CREATE INDEX IF NOT EXISTS i_thr ON threads(has_reply, last_at);
`);

db.exec(`CREATE TABLE IF NOT EXISTS never_email(pattern TEXT PRIMARY KEY, created INTEGER);
CREATE TABLE IF NOT EXISTS checks(id INTEGER PRIMARY KEY, task_id TEXT, total INTEGER, checked INTEGER DEFAULT 0, status TEXT, error TEXT, created INTEGER);`);
db.exec(`CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, title TEXT, day TEXT, time TEXT DEFAULT '', kind TEXT DEFAULT 'reminder',
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL, note TEXT DEFAULT '', done INTEGER DEFAULT 0, created INTEGER);
CREATE INDEX IF NOT EXISTS i_events ON events(day);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at INTEGER, ip TEXT, action TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT DEFAULT '', password TEXT, role TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS invites(id INTEGER PRIMARY KEY, email TEXT UNIQUE, token TEXT UNIQUE, expires INTEGER, created INTEGER);`);
// Columns added after the first version.
for (const [table, col, def] of [['contacts', 'verify', "TEXT NOT NULL DEFAULT ''"], ['campaigns', 'approved_at', 'INTEGER'], ['campaigns', 'version', 'INTEGER NOT NULL DEFAULT 1'],
  ['sessions', 'user_id', 'INTEGER'], ['audit', 'who', "TEXT NOT NULL DEFAULT ''"],
  ['threads', 'ai_seen', 'INTEGER NOT NULL DEFAULT 0'], ['drafts', 'ai', 'INTEGER NOT NULL DEFAULT 0'],
  // ai_state: '' = emails are there, 'writing' = the AI still has to write them, 'failed' = see ai_error
  ['campaigns', 'ai_state', "TEXT NOT NULL DEFAULT ''"], ['campaigns', 'ai_goal', "TEXT NOT NULL DEFAULT ''"], ['campaigns', 'ai_error', "TEXT NOT NULL DEFAULT ''"],
  ['campaigns', 'bounce_from', 'INTEGER NOT NULL DEFAULT 0'], // bounces are counted after this message, so a cleaned campaign can resume
  ['campaigns', 'start_now', 'INTEGER NOT NULL DEFAULT 0'], // 1 = the owner asked for no wait after an automatic approval
  ['campaigns', 'auto', 'INTEGER NOT NULL DEFAULT 0']] // 1 = may be approved without the owner, 2 = was approved that way
 )
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);

// 'YYYY-MM-DD' on the business's clock. SQLite's own 'localtime' ignores a time zone chosen while running on Windows.
db.function('localday', ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; });

const cache = new Map();
const prep = sql => { if (!cache.has(sql)) cache.set(sql, db.prepare(sql)); return cache.get(sql); };
export const all = (sql, ...p) => prep(sql).all(...p);
export const get = (sql, ...p) => prep(sql).get(...p);
export const run = (sql, ...p) => prep(sql).run(...p);
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export const setting = (k, d = '') => get('SELECT value FROM settings WHERE key=?', k)?.value ?? d;
export const setSetting = (k, v) =>
  run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));
export const isLive = () => setting('mode', 'test') === 'live';

// Mailbox passwords are encrypted on disk with a key kept beside the database.
const keyFile = path.join(DATA_DIR, 'secret.key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
const key = fs.readFileSync(keyFile);
export function seal(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(b64) {
  const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

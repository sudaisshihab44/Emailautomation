import { parse } from 'csv-parse/sync';
import crypto from 'node:crypto';
import { get, run, tx } from './db.js';
import { readFile } from './sheet.js';

const EMAIL = /^[^\s@<>",;:()]+@[^\s@<>",;:()]+\.[^\s@<>",;:().]{2,}$/;
export const validEmail = e => e.length <= 254 && EMAIL.test(e);
const slug = h => h.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '');

// Results from the address check that mean "do not send".
export const BAD = "('invalid','disabled','disposable','spamtrap')";
// Who may be emailed. Every campaign query uses this one rule. Expects contacts aliased as k.
export const ALLOWED = `k.status='active' AND k.verify NOT IN ${BAD} AND NOT EXISTS
  (SELECT 1 FROM never_email n WHERE n.pattern IN (k.email, substr(k.email, instr(k.email,'@')+1)))`;
// The order of the file they were imported from. People who were here before are not moved to the front. Its value: the list.
export const FILE_ORDER = '(SELECT o.rowid FROM contact_lists o WHERE o.contact_id=k.id AND o.list=?), k.id';
export const isBlocked = email => !!get('SELECT 1 x FROM never_email WHERE pattern IN (?,?)', email, email.split('@')[1]);

// Checked on the server too, because the browser's file picker can be bypassed.
export function checkFile(text) {
  if (/^(PK\x03\x04|%PDF|\xD0\xCF)/.test(text) || text.includes('\0')) throw new Error('it is not a plain CSV file. In Excel choose Save As, then CSV UTF-8.');
}
function textRows(text) {
  checkFile(text);
  text = text.replace(/^\uFEFF/, '');
  const named = /^sep=(.)\r?\n/i.exec(text); // a first line that Excel uses to name the separator
  if (named) text = text.slice(named[0].length);
  const first = text.split(/\r\n|\r|\n/, 1)[0];
  const delimiter = named?.[1] ?? [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  return parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, trim: true });
}
/** Takes pasted text, or the bytes of an uploaded CSV or Excel file. */
export function parseContacts(input) {
  const data = Buffer.isBuffer(input) ? readFile(input) : input, rows = Array.isArray(data) ? data : textRows(data);
  if (!rows.length) return [];
  if (rows.length > 50001) throw new Error('it has more than 50,000 rows. Split it into smaller files.');
  if (rows.some(r => r.length > 100)) throw new Error('it has more than 100 columns.');
  for (const r of rows) for (let i = 0; i < r.length; i++) if (r[i].length > 1000) r[i] = r[i].slice(0, 1000);
  const hasHeader = !rows[0].some(c => validEmail(c.toLowerCase()));
  const heads = hasHeader ? rows.shift().map(slug) : [];
  let col = heads.findIndex(h => ['email', 'e_mail', 'email_address', 'email_id', 'mail', 'emails'].includes(h));
  if (col < 0) col = heads.findIndex(h => h.includes('mail'));
  const isMail = c => validEmail((c ?? '').toLowerCase());
  if (col >= 0 && !rows.some(r => isMail(r[col]))) col = -1; // for example "Mailing address": look for the emails in every column instead
  const find = names => heads.findIndex(h => names.includes(h));
  const n = find(['name', 'full_name', 'customer_name', 'customer', 'contact_name']);
  const f = find(['first_name', 'firstname']), l = find(['last_name', 'lastname', 'surname']);
  const co = find(['company', 'company_name', 'business', 'organisation', 'organization']);
  return rows.map(r => {
    const i = col >= 0 ? col : r.findIndex(isMail);
    const fields = {};
    heads.forEach((h, j) => { if (h && j !== i && r[j]) fields[h] = r[j]; });
    return { email: (r[i] ?? '').toLowerCase(), fields, company: r[co] ?? '',
      name: r[n] || [r[f], r[l]].filter(Boolean).join(' ') };
  });
}

export function importContacts(text, list = '') {
  const out = { rows: 0, added: 0, updated: 0, duplicates: 0, invalid: 0, invalidExamples: [], ids: [] };
  const seen = new Set();
  tx(() => {
    for (const c of parseContacts(text)) {
      out.rows++;
      if (!validEmail(c.email)) { out.invalid++; if (out.invalidExamples.length < 5) out.invalidExamples.push(c.email || '(blank)'); continue; }
      if (seen.has(c.email)) { out.duplicates++; continue; }
      seen.add(c.email);
      let row = get('SELECT * FROM contacts WHERE email=?', c.email);
      if (row) {
        // Status is never touched here: re-importing must not re-subscribe anyone.
        run('UPDATE contacts SET name=?, company=?, fields=? WHERE id=?', c.name || row.name, c.company || row.company,
          JSON.stringify({ ...JSON.parse(row.fields), ...c.fields }), row.id);
        out.updated++;
      } else { row = addContact(c); out.added++; }
      out.ids.push(row.id);
      for (const l of [].concat(list)) if (l) run('INSERT OR IGNORE INTO contact_lists VALUES(?,?)', row.id, l);
    }
  });
  return out;
}

export function addContact({ email, name = '', company = '', fields = {} }) {
  const r = run('INSERT INTO contacts(email,name,company,fields,token,created) VALUES(?,?,?,?,?,?)',
    email, name, company, JSON.stringify(fields), crypto.randomBytes(18).toString('base64url'), Date.now());
  return get('SELECT * FROM contacts WHERE id=?', Number(r.lastInsertRowid));
}

/** Removes a customer and their conversations. Someone who opted out stays blocked, so a later import cannot bring them back. */
export function deleteContacts(ids) {
  tx(() => {
    for (const id of ids) {
      const c = get('SELECT email,status FROM contacts WHERE id=?', id);
      if (!c) continue;
      if (c.status !== 'active') run('INSERT OR IGNORE INTO never_email VALUES(?,?)', c.email, Date.now());
      run('DELETE FROM drafts WHERE thread_id IN (SELECT id FROM threads WHERE contact_id=?)', id);
      run('DELETE FROM messages WHERE thread_id IN (SELECT id FROM threads WHERE contact_id=?)', id);
      run('DELETE FROM enrollments WHERE contact_id=?', id);
      run('DELETE FROM threads WHERE contact_id=?', id);
      run('DELETE FROM contacts WHERE id=?', id);
    }
  });
}

export function stopContact(id, status) {
  run('UPDATE contacts SET status=? WHERE id=?', status, id);
  run("UPDATE enrollments SET status='stopped' WHERE contact_id=? AND status IN ('active','held')", id);
}

// {{name}}, {{first_name}}, {{company}}, any imported column, and {{first_name|there}} for a fallback.
export function render(template, contact, missing) {
  const f = JSON.parse(contact.fields || '{}');
  const v = { ...f, email: contact.email, name: contact.name, company: contact.company,
    first_name: f.first_name || (contact.name || '').split(/\s+/)[0] };
  return template.replace(/\{\{\s*([^}|]+?)\s*(?:\|([^}]*))?\}\}/g, (_, k, fb) => {
    const key = slug(k), x = Object.hasOwn(v, key) ? v[key] : '';
    if (x) return x;
    if (fb === undefined) missing?.add(k);
    return fb?.trim() ?? '';
  });
}

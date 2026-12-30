import { all, get, run, tx, setting, unseal } from './db.js';
import { UserError } from './engine.js';

// Base address can be changed for tests only.
const BASE = process.env.REOON_URL || 'https://emailverifier.reoon.com/api/v1';
const key = () => { const k = setting('reoon_key'); if (!k) throw new UserError('Add your Reoon key in Settings first.'); return unseal(k); };

async function call(path, params, body) {
  // Reoon takes the key in the address, so error messages here never include the URL.
  const url = `${BASE}/${path}` + (params ? '?' + new URLSearchParams(params) : '');
  let r, j;
  try {
    r = await fetch(url, { signal: AbortSignal.timeout(120000), redirect: 'error',
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    j = await r.json();
  } catch { throw new UserError('Could not reach Reoon. Please try again.'); }
  if (!r.ok || !j || j.status === 'error') throw new UserError('Reoon said: ' + String(j?.reason || j?.message || `error ${r.status}`).slice(0, 200));
  return j;
}

export async function balance(k = key()) {
  const j = await call('check-account-balance/', { key: k });
  if (j.status !== 'success') throw new UserError('Reoon did not accept that key.');
  return { daily: Number(j.remaining_daily_credits) || 0, instant: Number(j.remaining_instant_credits) || 0 };
}

const UNCHECKED = "status='active' AND verify=''";
export const uncheckedCount = () => get(`SELECT COUNT(*) n FROM contacts WHERE ${UNCHECKED}`).n;
export const lastCheck = () => get('SELECT id,total,checked,status,error,created FROM checks ORDER BY id DESC LIMIT 1');

let starting = false;
export async function startCheck() {
  if (starting || get("SELECT 1 x FROM checks WHERE status='running'")) throw new UserError('A check is already running.');
  starting = true;
  try {
    const k = key(), emails = all(`SELECT email FROM contacts WHERE ${UNCHECKED} ORDER BY id LIMIT 50000`).map(r => r.email);
    if (!emails.length) throw new UserError('Every active customer has already been checked.');
    // Reoon asks for lists under 10 to use its one-at-a-time endpoint.
    if (emails.length < 10) {
      const id = Number(run("INSERT INTO checks(total,status,created) VALUES(?,'running',?)", emails.length, Date.now()).lastInsertRowid);
      checkFew(id, k, emails);
    } else {
      const j = await call('create-bulk-verification-task/', null, { name: 'Social Ops', emails, key: k });
      if (!j.task_id) throw new UserError('Reoon did not start the check.');
      run("INSERT INTO checks(task_id,total,status,created) VALUES(?,?,'running',?)", String(j.task_id), emails.length, Date.now());
    }
    return emails.length;
  } finally { starting = false; }
}

async function checkFew(id, k, emails) {
  try {
    for (const email of emails) { save([await call('verify', { email, key: k, mode: 'power' })]); run('UPDATE checks SET checked=checked+1 WHERE id=?', id); }
    run("UPDATE checks SET status='done' WHERE id=?", id);
  } catch (e) { run("UPDATE checks SET status='failed', error=? WHERE id=?", e.message, id); }
}

function save(rows) {
  tx(() => { for (const r of rows) if (r?.email && r.status) run("UPDATE contacts SET verify=? WHERE email=? AND verify<>'override'", String(r.status).slice(0, 30), String(r.email).toLowerCase()); });
}

let polling = false;
export async function pollChecks() {
  if (polling) return;
  polling = true;
  try {
    for (const c of all("SELECT * FROM checks WHERE status='running' AND task_id IS NOT NULL")) {
      let j;
      try { j = await call('get-result-bulk-verification-task/', { key: key(), task_id: c.task_id }); }
      catch (e) { run('UPDATE checks SET error=? WHERE id=?', e.message, c.id); continue; } // try again next time
      if (j.status === 'completed' && j.results) {
        // The docs describe a list but show an object keyed by email: accept both.
        save(Array.isArray(j.results) ? j.results : Object.entries(j.results).map(([email, v]) => ({ email, ...v })));
        run("UPDATE checks SET status='done', checked=total, error=NULL WHERE id=?", c.id);
      } else if (['file_not_found', 'file_loading_error'].includes(j.status)) {
        run("UPDATE checks SET status='failed', error=? WHERE id=?", 'Reoon could not load the results.', c.id);
      } else run('UPDATE checks SET checked=?, error=NULL WHERE id=?', Number(j.count_checked) || 0, c.id);
    }
  } finally { polling = false; }
}

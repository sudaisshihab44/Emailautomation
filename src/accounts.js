// Who may sign in. The first account is the owner's; everyone else needs an invitation from the owner.
import crypto from 'node:crypto';
import { all, get, run, tx, setting } from './db.js';
import { validEmail } from './contacts.js';
import { UserError, DAY } from './engine.js';
import { fingerprint } from './security.js';

export const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
export const same = (pw, stored) => crypto.timingSafeEqual(Buffer.from(hash(pw, stored.split(':')[0])), Buffer.from(stored));
const NOBODY = hash(crypto.randomBytes(16).toString('hex')), INVITE_DAYS = 7;
const address = v => String(v ?? '').trim().toLowerCase();

export const anyone = () => !!get('SELECT 1 x FROM users LIMIT 1');
export const byToken = t => t ? get('SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?', fingerprint(t), Date.now()) : undefined;

/** The account, or undefined. An unknown address takes as long as a wrong password, so nobody can find out who has an account. */
export function check(email, pw) {
  const u = get('SELECT * FROM users WHERE email=?', address(email));
  return same(pw, u?.password ?? NOBODY) && u ? u : undefined;
}
export const known = email => get('SELECT email FROM users WHERE email=?', address(email))?.email;

const strong = pw => { if (pw.length < 10) throw new UserError('Use a password of at least 10 characters.'); return pw; };
const person = (email, name, pw) => {
  email = address(email);
  if (!validEmail(email)) throw new UserError('Enter a valid email address.');
  return [email, String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 100), hash(strong(pw))];
};
/** The caller has checked that this visitor may set up the app. */
export function createOwner(email, name, pw) {
  const p = person(email, name, pw);
  return tx(() => {
    if (anyone()) throw new UserError('This dashboard already has an owner. Ask them for an invitation.');
    const id = Number(run("INSERT INTO users(email,name,password,role,created) VALUES(?,?,?,'owner',?)", ...p, Date.now()).lastInsertRowid);
    run("DELETE FROM settings WHERE key='password'"); run('DELETE FROM sessions'); // the shared password ends here
    return get('SELECT * FROM users WHERE id=?', id);
  });
}

/** A link for one address, used once. Only its fingerprint is stored. For someone with an account it sets a new password. */
export function invite(email) {
  email = address(email);
  if (!validEmail(email)) throw new UserError('Enter a valid email address.');
  const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  tx(() => { run('DELETE FROM invites WHERE email=? OR expires<?', email, now); run('INSERT INTO invites(email,token,expires,created) VALUES(?,?,?,?)', email, fingerprint(token), now + INVITE_DAYS * DAY, now); });
  return { token, email, reset: !!known(email) };
}
export function readInvite(token) {
  const i = token && get('SELECT * FROM invites WHERE token=? AND expires>?', fingerprint(token), Date.now());
  return i ? { ...i, reset: !!known(i.email) } : undefined;
}
export function useInvite(token, name, pw) {
  const first = readInvite(token), p = first && person(first.email, name, pw);
  return tx(() => {
    const i = readInvite(token);
    if (!i) throw new UserError('This invitation has expired or was already used. Ask the owner for a new one.');
    if (i.reset) { run('UPDATE users SET password=? WHERE email=?', p[2], i.email); run('DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?)', i.email); }
    else run("INSERT INTO users(email,name,password,role,created) VALUES(?,?,?,'member',?)", ...p, Date.now());
    run('DELETE FROM invites WHERE id=?', i.id);
    return { ...get('SELECT * FROM users WHERE email=?', i.email), reset: i.reset };
  });
}

/** Signs in on this device for a week. */
export function open(userId, now = Date.now()) {
  const token = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM sessions WHERE expires<?', now);
  run('INSERT INTO sessions(token,expires,user_id) VALUES(?,?,?)', fingerprint(token), now + 7 * DAY, userId);
  return token;
}
export function changePassword(id, current, next, token) {
  if (!same(current, get('SELECT password p FROM users WHERE id=?', id).p)) throw new UserError('The current password is wrong.');
  run('UPDATE users SET password=? WHERE id=?', hash(strong(next)), id);
  run('DELETE FROM sessions WHERE user_id=? AND token<>?', id, fingerprint(token)); // signs out this person's other devices
}
export const team = () => ({ people: all("SELECT id,email,name,role,created,(SELECT MAX(at) FROM audit WHERE who=users.email) seen FROM users ORDER BY role<>'owner', email"), invites: all('SELECT id,email,expires FROM invites WHERE expires>? ORDER BY id', Date.now()) });
export function removePerson(id) {
  const u = get('SELECT * FROM users WHERE id=?', id);
  if (!u) throw new UserError('This person was already removed.');
  if (u.role === 'owner') throw new UserError('The owner cannot be removed.');
  tx(() => { run('DELETE FROM sessions WHERE user_id=?', id); run('DELETE FROM invites WHERE email=?', u.email); run('DELETE FROM users WHERE id=?', id); });
}
export const hasOldPassword = () => !!setting('password');

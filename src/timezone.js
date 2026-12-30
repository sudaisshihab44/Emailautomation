import { run, setting, setSetting } from './db.js';

/** The business's clock. Sending hours, daily limits, follow-ups and the calendar all use it, wherever the server is. */
export const ZONES = { 'America/New_York': 'Eastern (New York)', 'America/Chicago': 'Central (Texas, Chicago)', 'America/Denver': 'Mountain (Denver, El Paso)', 'America/Phoenix': 'Arizona (no clock change)',
  'America/Los_Angeles': 'Pacific (Los Angeles)', 'America/Anchorage': 'Alaska', 'Pacific/Honolulu': 'Hawaii', 'Asia/Kolkata': 'India' };
const own = Intl.DateTimeFormat().resolvedOptions().timeZone; // this computer's zone, used until one is chosen
export const current = () => Object.hasOwn(ZONES, setting('time_zone')) ? setting('time_zone') : own;
export const inUSA = () => /^(America|Pacific)\//.test(setting('time_zone'));
const apply = () => { process.env.TZ = current(); }; // every date in Node follows this from now on
export function setZone(z) {
  if (z) setSetting('time_zone', z); else run("DELETE FROM settings WHERE key='time_zone'");
  apply();
}
apply();

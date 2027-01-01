// Forgotten password. Run on the computer or server where the app is: npm run reset-password -- name@example.com
import { all, get, run, setting } from './db.js';
import { anyone, invite, known } from './accounts.js';
const note = (text, who = '') => run("INSERT INTO audit(at,ip,action,detail) VALUES(?,'local',?,?)", Date.now(), text, who);
if (!anyone()) {
  run("DELETE FROM settings WHERE key='password'"); run('DELETE FROM sessions'); note('Reset the password from the command line');
  console.log('Password cleared. Open the dashboard on this computer to sign up, or restart with ADMIN_PASSWORD set on a server.');
} else {
  const email = process.argv[2] ? known(process.argv[2]) : get("SELECT email FROM users WHERE role='owner'").email;
  if (!email) { console.error('No account has that address. Accounts: ' + all('SELECT email FROM users').map(u => u.email).join(', ')); process.exit(1); }
  const { token } = invite(email); note('Made a new password link from the command line', email);
  console.log(`Open this link to choose a new password for ${email}. It works once, for 7 days:\n${(setting('public_url') || 'http://localhost:' + (process.env.PORT || 4300)).replace(/\/+$/, '')}/#signup/${token}`);
}

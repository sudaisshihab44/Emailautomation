import { run } from './db.js';
run("DELETE FROM settings WHERE key='password'"); run('DELETE FROM sessions');
run("INSERT INTO audit(at,ip,action,detail) VALUES(?,'local','Reset the password from the command line','')", Date.now());
console.log('Password cleared. Open the dashboard on this computer to choose a new one, or restart with ADMIN_PASSWORD set on a server.');

# Social Ops

Import customers, send them a set number of emails each day, and handle replies and drafts.

## Run on this computer

    npm install
    npm start

Open http://localhost:4300 and sign up. The first account is the owner's. Emails only go out while the app is running. Forgot the password? Run `npm run reset-password -- name@example.com` and open the link it prints. Invite other people in Settings, People.

## First campaign

1. **Customers**: import an Excel (.xlsx) or CSV file with an `email` column. `sample-customers.csv` has 4,000 made-up rows for practice.
2. **Campaigns**: write the email (or let AI write it), save, read the approval page, press **Approve**, then **Start**. Editing a campaign later needs a new approval. People you add to a campaign later also wait for your approval, unless auto-approve is on.
   **Calendar** shows what was sent, what is planned (the most each running campaign will send that day) and your own meetings and reminders. Reminders show on Today; they are not emailed to you.
3. Stay in test mode and press **Simulate one day** to see what would happen.
4. **Settings**: connect a mailbox, then add your business name and postal address.
5. Press **Go live**. Test emails are cleared and campaigns wait until you press Resume.

Try a small list of your own addresses in live mode before the full list.

## Optional services

Add keys in Settings. They are stored encrypted. Each client should use their own accounts.

- **Reoon** (https://www.reoon.com/email-verifier/): in Customers, press **Check addresses**. Addresses reported as invalid, closed, throwaway or spam traps are never emailed. Shared inboxes and addresses Reoon cannot confirm are still emailed.
- **Groq** (https://console.groq.com/keys, free plan with daily limits) or **Claude** (https://platform.claude.com, paid): connect either one. If you connect both, choose with **Use this AI**. It writes a first email and 2 follow-ups, and drafts answers to replies. Fill in **About your product or service** first, because it is the only source of facts. Where something is missing it writes `[ADD: ...]`, and the app refuses to send until you fill that in. Nothing written by AI is sent without you.

## Limits and blocking

- A campaign sends 10 to 100 emails a day. Follow-ups count too.
- The sending hours are the night pause. They use the time zone chosen in Settings, Sending, and follow summer and winter clock changes.
- Importing people asks which campaign they go into: a new one, or one you already have. **Campaigns > Combine or delete** puts several campaigns into one; everyone keeps their progress.
- An import can send right away or after 30 minutes. The next emails follow a few minutes apart, within the daily limits.
- The never-email list in Settings blocks single addresses or whole domains, in campaigns and in emails written by hand.
- **Export CSV** in Customers saves the whole list with status and check results.
- **Export replies** in Inbox saves everyone who replied, with their last message and the whole conversation.

## Connect a mailbox

- **Gmail**: turn on 2-Step Verification, create an app password at https://myaccount.google.com/apppasswords and use that. Work or college accounts may have app passwords turned off by the administrator.
- **Webmail**: use the SMTP and IMAP details from your email host, usually ports 465 and 993. Check your host's hourly and daily sending limits. Emails sent by this app may not appear in the webmail Sent folder; they are always in Social Ops.

## Before sending to thousands of people

On the domain you send from, add the SPF, DKIM and DMARC records your email host gives you. Clean old addresses out first. The app pauses a campaign if more than 5% of emails bounce.

## Put it on your subdomain

You need a small Linux server (VPS). Shared website hosting usually cannot keep the app running.

1. In your domain's DNS, add an `A` record: name `app`, value = the server's IP address.
2. Install Node 24 and [Caddy](https://caddyserver.com/docs/install) on the server. Allow only ports 22, 80 and 443 in the firewall.
3. Create the user and folder, then copy this project to `/opt/mail-desk` without `node_modules`, `data` and `.claude`:

       sudo useradd --system --home /opt/mail-desk --shell /usr/sbin/nologin maildesk
       sudo mkdir -p /opt/mail-desk/data
       # copy the files here, then:
       cd /opt/mail-desk && sudo npm ci --omit=dev
       sudo chown -R maildesk: /opt/mail-desk/data && sudo chmod 700 /opt/mail-desk/data

4. Copy the files from `deploy`, then edit the password, time zone and domain in them:

       sudo install -m 600 deploy/mail-desk.env.example /etc/mail-desk.env
       sudo cp deploy/mail-desk.service /etc/systemd/system/
       sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # replaces the file; merge by hand if Caddy already serves other sites

5. Start it:

       sudo systemctl daemon-reload && sudo systemctl enable --now mail-desk && sudo systemctl reload caddy

6. Open the site and sign up as the owner. Enter `ADMIN_PASSWORD` as the current dashboard password, then remove it from `/etc/mail-desk.env`. It is only used this once.
7. In Settings, save the public web address, then press **Run check** under "Ready for real use?".
8. Point a free uptime monitor at `https://app.yourdomain.com/healthz`.

Logs: `journalctl -u mail-desk`. To update: back up `data`, copy the new files, run `npm ci --omit=dev`, then `systemctl restart mail-desk`.

Run the app in only one place at a time, or customers could get the same email twice.

## Security

- Every page of data needs a sign-in, and nobody can sign up without a link from the owner. A link is for one address, works once and ends after 7 days. Sign-ins, wrong passwords and important changes are listed in Settings, Account, Activity.
- Requests are limited per visitor, and ten wrong passwords block that visitor for 15 minutes.
- Away from this computer the app only works through `https://`. The web server in front must run on the same machine and pass `X-Forwarded-For` and `X-Forwarded-Proto` (Caddy does this by itself).
- One copy is for one business. Give each client their own copy, with its own `data` folder and password.
- Once a month run `npm audit --omit=dev`. If it lists something, run `npm audit fix`, then `npm test`, and restart.

## Backup

The app saves a database copy every day in `data/backups` and keeps 14. These are on the same server, so also copy the `data` folder somewhere else regularly. It includes `secret.key`, without which saved passwords and keys cannot be read, so keep it private.

To restore: stop the app, replace `data/maildesk.db` with a backup, delete `maildesk.db-wal` and `maildesk.db-shm`, and start again. Before resuming campaigns, remember that emails sent after that backup are not recorded in it and could be sent twice.

import { csv } from './helpers.js';
import http from 'node:http'; import test, { after } from 'node:test'; import assert from 'node:assert/strict';
let groqMode = 'ok', groqCalls = 0; let reoonForm = 'object', polls = 0, claude = 'ok'; const seen = [];
const srv = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', () => {
  const u = new URL(q.url, 'http://x'), out = (c, j) => { s.writeHead(c, { 'content-type': 'application/json' }); s.end(JSON.stringify(j)); };
  if (u.pathname.includes('balance')) return u.searchParams.get('key') === 'rk' ? out(200, { status: 'success', remaining_daily_credits: 5, remaining_instant_credits: 5000 }) : out(400, { status: 'error', reason: 'bad key' });
  if (u.pathname.includes('create-bulk')) { srv.emails = JSON.parse(b).emails; return out(201, { status: 'success', task_id: 77 }); }
  if (u.pathname.includes('get-result')) { if (!polls++) return out(200, { status: 'running', count_checked: 4 });
    const r = srv.emails.map((email, i) => ({ email, status: ['invalid', 'safe', 'catch_all', 'spamtrap'][i % 4] })); return out(200, { status: 'completed', results: reoonForm === 'object' ? Object.fromEntries(r.map(x => [x.email, x])) : r }); }
  if (u.pathname.endsWith('/verify')) return out(200, { email: u.searchParams.get('email'), status: 'disabled' });
  if (u.pathname === '/models') return q.headers.authorization === 'Bearer gk' ? out(200, { data: [{ id: 'openai/gpt-oss-120b' }] }) : out(401, { error: {} });
  if (u.pathname === '/chat/completions') { groqCalls++; seen.push({ body: JSON.parse(b) }); const e = (s, t) => ({ subject: s, body: t });
    if (groqMode === 'limit') return out(429, { error: {} }); if (groqMode === 'flaky' && groqCalls % 2) return out(400, { error: { code: 'json_validate_failed' } });
    const c = groqMode === 'bad' ? '{"first":1}' : JSON.stringify(b.includes('follow_up_1') ? { first: e('Hi {{company|you}}', 'Only {{price}}'), follow_up_1: e('x', 'For {{company|you}}.\n\nSam\n{{company|your business}}'), follow_up_2: e('x', 'c') } : { reply: 'Groq answer' });
    return out(200, { choices: [{ finish_reason: 'stop', message: { content: c } }] }); }
  const body = JSON.parse(b); seen.push({ body, beta: q.headers['anthropic-beta'], key: q.headers.authorization });
  if (claude === 'auth') return out(401, { type: 'error', error: { type: 'authentication_error', message: 'no' } });
  const e = x => ({ subject: 'S' + x, body: 'Hi {{first_name|there}}, ' + x }), j = body.output_config.format.schema.properties.reply ? { reply: 'We deliver in [ADD: days].' } : { first: e(1), follow_up_1: e(2), follow_up_2: e(3) };
  out(200, { id: 'm', type: 'message', role: 'assistant', model: body.model, content: claude === 'refuse' ? [] : [{ type: 'text', text: JSON.stringify(j) }], stop_reason: claude === 'refuse' ? 'refusal' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
}); });
await new Promise(r => srv.listen(0, '127.0.0.1', r)); after(() => { srv.closeAllConnections(); srv.close(); });
process.env.GROQ_URL = process.env.REOON_URL = process.env.CLAUDE_URL = `http://127.0.0.1:${srv.address().port}`;
const { get, run, all, setSetting, seal } = await import('../src/db.js'); const { importContacts } = await import('../src/contacts.js');
const reoon = await import('../src/reoon.js'), ai = await import('../src/ai.js'), engine = await import('../src/engine.js'), { ingest } = await import('../src/inbox.js');

test('address check: both result shapes, small lists, bad ones are not emailed', async () => {
  await assert.rejects(reoon.startCheck(), /key/); await assert.rejects(reoon.balance('wrong'), /bad key/); setSetting('reoon_key', seal('rk'));
  importContacts(csv(20), 'L'); assert.equal(await reoon.startCheck(), 20); await assert.rejects(reoon.startCheck(), /already/);
  await reoon.pollChecks(); assert.equal(reoon.lastCheck().checked, 4); await reoon.pollChecks(); assert.equal(reoon.lastCheck().status, 'done'); assert.equal(reoon.uncheckedCount(), 0);
  run("UPDATE contacts SET verify=''"); reoonForm = 'list'; await reoon.startCheck(); await reoon.pollChecks(); assert.equal(get("SELECT COUNT(*) n FROM contacts WHERE verify='invalid'").n, 5);
  importContacts('email\ntiny@x.com'); assert.equal(await reoon.startCheck(), 1); while (reoon.lastCheck().status === 'running') await new Promise(r => setTimeout(r, 20)); assert.equal(get("SELECT verify v FROM contacts WHERE email='tiny@x.com'").v, 'disabled');
  run("INSERT INTO never_email VALUES('person1@example.com',0)");
  run("INSERT INTO campaigns(name,list) VALUES('c','L')"); run("INSERT INTO steps VALUES(1,0,0,'s','b')"); engine.approveCampaign(1, 1);
  assert.equal(engine.startCampaign(1), 9); run("INSERT INTO never_email VALUES('person2@example.com',0)"); assert.equal(await engine.simulateDay(1), 8);
});
test('AI writes 3 emails, request is correct, failures are explained', async () => {
  setSetting('claude_key', seal('ck')); await assert.rejects(ai.writeCampaign('g'), /Describe/); setSetting('about', 'We sell tea.');
  const s = await ai.writeCampaign('new tea'); assert.deepEqual(s.map(x => [x.delay_days, x.subject]), [[0, 'S1'], [4, ''], [5, '']]);
  const q = seen.at(-1); assert.equal(q.key, 'Bearer ck'); assert.equal(q.body.model, 'claude-opus-5-6'); assert.match(q.beta, /server-side-fallback/); assert.match(q.body.messages[0].content, /We sell tea/);
  claude = 'auth'; await assert.rejects(ai.writeCampaign('x'), /did not accept/); claude = 'refuse'; await assert.rejects(ai.writeCampaign('x'), /declined/); claude = 'ok';
  run("UPDATE campaigns SET status='paused'"); run("UPDATE steps SET body='[ADD: price]'"); assert.throws(() => engine.approveCampaign(1, 1), /ADD/); assert.ok(engine.GAP.test('Size: [write the size]') && !engine.GAP.test('[$79] write us'));
});
test('AI drafts a reply once and never sends it', async () => {
  const m = { id: 1, email: 'me@shop.com' }; run("INSERT INTO mailboxes(id,email) VALUES(1,'me@shop.com')");
  const mail = (from, b, x = '') => ingest(m, `From: ${from}\r\nSubject: Delivery\r\nMessage-ID: <${Math.random()}@x>\r\n${x}\r\n${b}\r\n`);
  const sent = get("SELECT COUNT(*) n FROM messages WHERE direction='out'").n;
  await mail('person3@example.com', 'How long is delivery?'); await mail('person5@example.com', 'STOP'); await mail('person6@example.com', 'Away', 'Auto-Submitted: auto-replied\r\n');
  await ai.draftNewReplies(); assert.equal(all('SELECT * FROM drafts').length, 0, 'off by default'); setSetting('ai_replies', 1);
  await ai.draftNewReplies(); const d = all('SELECT * FROM drafts'); assert.equal(d.length, 1); assert.deepEqual([d[0].to_addr, d[0].ai, d[0].subject], ['person3@example.com', 1, 'Re: Delivery']);
  assert.doesNotMatch(JSON.stringify(seen.at(-1).body), /person3@example/); run('DELETE FROM drafts'); await ai.draftNewReplies(); assert.equal(all('SELECT * FROM drafts').length, 0, 'not repeated');
  assert.equal(get("SELECT COUNT(*) n FROM messages WHERE direction='out'").n, sent);
});
test('Groq: key check, retry, bad answers, limits, switching', async () => {
  await assert.rejects(ai.checkKey('groq', 'nope'), /did not accept/); await ai.checkKey('groq', 'gk');
  setSetting('groq_key', seal('gk')); assert.equal(ai.provider(), 'groq'); setSetting('ai_provider', 'claude'); assert.equal(ai.provider(), 'claude'); setSetting('ai_provider', 'groq');
  groqMode = 'flaky'; const s = await ai.writeCampaign('x'); assert.equal(groqCalls, 2); assert.deepEqual([s.length, s[0].subject, s[0].body], [3, 'Hi {{company|you}}', 'Only [ADD: price]']);
  assert.equal(seen.at(-1).body.model, 'openai/gpt-oss-120b');
  assert.equal(s[1].body, 'For {{company|you}}.\n\nSam\n[ADD: your business name]'); setSetting('business_name', 'Tea $& Co'); assert.match((await ai.writeCampaign('x'))[1].body, /Sam\nTea \$& Co$/);
  groqMode = 'bad'; groqCalls = 0; await assert.rejects(ai.writeCampaign('x'), /could not be used/); assert.equal(groqCalls, 2);
  await ingest({ id: 1, email: 'me@shop.com' }, 'From: person7@example.com\r\nSubject: Q\r\nMessage-ID: <g@x>\r\n\r\nOpen today?\r\n');
  groqMode = 'limit'; await ai.draftNewReplies(); assert.equal(all('SELECT * FROM drafts').length, 0); assert.match(get("SELECT value v FROM settings WHERE key='ai_error'").v, /limit/);
  groqMode = 'ok'; await ai.draftNewReplies(); assert.equal(get('SELECT body b FROM drafts').b, 'Groq answer', 'tried again after the limit'); assert.equal(get("SELECT value v FROM settings WHERE key='ai_error'"), undefined);
});
test('auto-approve: off by default, holds anything doubtful, waits 30 minutes', async () => {
  run('DELETE FROM contact_lists'); run('DELETE FROM messages'); importContacts('email\nauto@w.com', 'AU'); setSetting('about', 'Tea for $79, free shipping.'); setSetting('business_name', 'Tea Co');
  const mk = (first, auto = 1) => { const id = Number(run("INSERT INTO campaigns(name,list,ai_goal,auto) VALUES('A','AU','',?)", auto).lastInsertRowid); run("INSERT INTO steps VALUES(?,0,0,'Hi',?)", id, first); return id; };
  const c = id => get('SELECT * FROM campaigns WHERE id=?', id), held = (body, why) => { const id = mk(body); assert.equal(engine.autoApprove(id), false); assert.deepEqual([c(id).status, c(id).approved_at], ['draft', null]); assert.match(c(id).note, why); };
  assert.equal(engine.autoApprove(mk('ok')), false, 'off by default'); setSetting('auto_approve', 1); assert.equal(engine.autoApprove(mk('ok', 0)), false, 'not chosen for this import');
  held('Costs [ADD: price]', /missing/); held('Now $49', /number 49/); held('Lifetime warranty', /warranty/); 
  const id = mk('Tea is $79.00 with free shipping.'), t = Date.now(); assert.equal(engine.autoApprove(id), true); assert.deepEqual([c(id).status, c(id).auto], ['running', 2]); assert.ok(c(id).next_send_at >= t + 29 * 60000);
  await engine.tick(t + 60000); assert.equal(get('SELECT COUNT(*) n FROM messages').n, 0, 'nothing goes out in the first 30 minutes'); held('Tea', /another campaign/); run('DELETE FROM campaigns WHERE id=?', id); const fast = mk('Tea', 1); run("UPDATE campaigns SET start_now=1, start_hour=0, end_hour=24, days='0,1,2,3,4,5,6' WHERE id=?", fast); assert.equal(engine.autoApprove(fast), true); await engine.tick(t); assert.equal(get('SELECT COUNT(*) n FROM messages WHERE campaign_id=?', fast).n, 1, 'right away'); run('DELETE FROM campaigns WHERE id=?', fast); run('DELETE FROM messages');
  setSetting('mode', 'live'); held('Tea', /mailbox/); setSetting('mode', 'test');
  importContacts(csv(60), 'AU'); run("UPDATE contacts SET verify='' "); held('Tea', /not been checked/); run("UPDATE contacts SET verify='safe'");
  const k = get("SELECT id FROM contacts WHERE email='auto@w.com'").id, th = run("INSERT INTO threads(contact_id,subject) VALUES(?,'x')", k).lastInsertRowid; run("INSERT INTO messages(thread_id,campaign_id,direction,status,at) VALUES(?,1,'out','sent',?)", th, Date.now()); held('Tea', /30 days/);
  groqMode = 'ok'; const w = Number(run("INSERT INTO campaigns(name,list,ai_state,ai_goal,auto) VALUES('W','AU','writing','tea',1)").lastInsertRowid); await ai.writeWaitingCampaigns(); assert.equal(c(w).status, 'draft'); assert.match(c(w).note, /Needs a look/);
  run('DELETE FROM campaigns'); run('DELETE FROM messages'); setSetting('auto_approve', 0); const g = mk('Tea', 0), h = mk('Now $49', 0), other = mk('Tea', 0);
  assert.deepEqual(engine.approveAll([g, h, h, 999]), { started: 1, held: 1 }); assert.deepEqual([c(g).status, c(h).status, c(other).status], ['running', 'draft', 'draft']); assert.ok(c(g).next_send_at > Date.now() + 29 * 60000);
  setSetting('auto_approve', 0); importContacts(csv(20), 'L');
});
test('emails for an import wait as a draft, survive limits, and never overwrite edits', async () => {
  const add = () => Number(run("INSERT INTO campaigns(name,list,ai_state,ai_goal) VALUES('I','L','writing','tea')").lastInsertRowid), c = id => get('SELECT * FROM campaigns WHERE id=?', id), n = id => get('SELECT COUNT(*) n FROM steps WHERE campaign_id=?', id).n;
  const a = add(); assert.throws(() => engine.approveCampaign(a, 1), /still being written/);
  groqMode = 'limit'; await ai.writeWaitingCampaigns(); assert.equal(c(a).ai_state, 'writing'); assert.match(c(a).ai_error, /limit/);
  groqMode = 'ok'; await ai.writeWaitingCampaigns(); assert.deepEqual([c(a).ai_state, c(a).ai_error, c(a).status, c(a).approved_at, n(a)], ['', '', 'draft', null, 3]);
  assert.throws(() => engine.startCampaign(a), /Approve/);
  groqMode = 'bad'; const b = add(); await ai.writeWaitingCampaigns(); assert.equal(c(b).ai_state, 'failed'); assert.throws(() => engine.approveCampaign(b, 1), /no emails/);
  groqMode = 'ok'; const d = add(), job = ai.writeWaitingCampaigns(); run("UPDATE campaigns SET ai_state='', version=version+1 WHERE id=?", d); await job; assert.equal(n(d), 0);
});

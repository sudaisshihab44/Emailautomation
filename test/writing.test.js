import './helpers.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
const asked = []; let answers = [];
const srv = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d).on('end', () => { asked.push(JSON.parse(b).messages);
  s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answers.shift()) } }] })); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r)); after(() => { srv.closeAllConnections(); srv.close(); });
process.env.GROQ_URL = `http://127.0.0.1:${srv.address().port}`;
const { setSetting, seal } = await import('../src/db.js'), ai = await import('../src/ai.js');
setSetting('groq_key', seal('gk')); setSetting('about', 'A cutting board.\nPrice: $79.\nShipping: free in the USA.');
const mail = (first, second = 'It is $79.') => ({ first: { subject: 'Your board', body: first }, follow_up_1: { subject: '', body: second }, follow_up_2: { subject: '', body: 'Last note.' } });
const write = async (goal, ...a) => { asked.length = 0; answers = a; return (await ai.writeCampaign(goal)).map(s => s.body); };

test('price and shipping wait for the first follow-up', async () => {
  assert.equal((await write('Introduce it', mail('Does yours smell?')))[0], 'Does yours smell?'); assert.equal(asked.length, 1);
  for (const bad of ['Only $79.', 'It ships free in the USA.', 'Free shipping.']) { assert.equal((await write('Introduce it', mail(bad), mail('Good')))[0], 'Good'); assert.match(asked[1][1].content, /Leave both out/); }
  assert.equal((await write('Introduce it', mail('Hi', 'No price here'), mail('Hi', 'It is $79.')))[1], 'It is $79.'); assert.match(asked[1][1].content, /did not give the price/);
});
test('the owner can ask for the price, and one more try is the most', async () => {
  assert.equal((await write('Tell them it is $79', mail('Only $79.')))[0], 'Only $79.'); assert.equal(asked.length, 1);
  await write('Introduce it', mail('Only $79.'), mail('Still $79.')); assert.equal(asked.length, 2);
});
test('a second answer that cannot be used keeps the first one', async () => {
  assert.equal((await write('Introduce it', mail('Only $79.'), { first: 1 }, { first: 1 }))[0], 'Only $79.');
});
test('the sign-off is added when the AI forgets it, and never twice', async () => {
  setSetting('about', 'A cutting board.\nEmails are signed by: Sam');
  const [a, b, c] = await write('Introduce it', mail('Does yours smell?', 'Reply to order.\n\nSam')); assert.equal(a, 'Does yours smell?\n\nSam'); assert.equal(b, 'Reply to order.\n\nSam'); assert.equal(c, 'Last note.\n\nSam');
});

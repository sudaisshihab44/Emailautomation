import './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict';
const { txt } = await import('../src/ops.js');
const fails = code => ({ resolveTxt: async () => { throw Object.assign(new Error(code), { code }); } }), ok = { resolveTxt: async () => [['v=spf1 ', '~all']] };
test('domain records: the next server is asked only when one cannot answer', async () => {
  assert.deepEqual(await txt('x', [fails('ECONNREFUSED'), ok]), ['v=spf1 ~all']);
  assert.deepEqual(await txt('x', [fails('ENODATA'), ok]), [], '"no such record" is an answer');
  assert.equal(await txt('x', [fails('ECONNREFUSED'), fails('ETIMEOUT')]), null);
});

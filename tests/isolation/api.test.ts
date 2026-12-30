/** Two logged-in users from different tenants against the real API routes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatApiProbe, runApiProbe } from './api-probe';

test('no API route reads or changes the other tenant\'s data', async () => {
  const probe = await runApiProbe();
  console.log(probe.logins.join('\n'));
  console.log(formatApiProbe(probe).split('\n').at(-1));
  assert.ok(probe.results.length > 70, 'the probe did not run in full');
  assert.deepEqual(probe.results.filter((r) => r.verdict !== 'ok'), []);
});

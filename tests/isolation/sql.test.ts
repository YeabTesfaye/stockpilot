/** Tenant A must not reach any of tenant B's rows with direct SQL as `app`. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatProbe, runProbe } from './probe';

test('no read, insert, update or delete crosses tenants in any table', async () => {
  const probe = await runProbe();
  console.log(formatProbe(probe).split('\n').at(-1));
  assert.ok(probe.results.length > 100, 'the probe did not run in full');
  assert.deepEqual(probe.results.filter((r) => r.leaked), []);
});

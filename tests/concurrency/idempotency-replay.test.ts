/**
 * Day 13: replay protection. The same idempotency key must create one movement
 * and change the stock once, one after the other and in parallel. Runs as the
 * `app` role through withTenant().
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { client } from '../../server/db';
import { withTenant } from '../../server/tenancy/withTenant';
import { recordMovement } from '../../server/inventory/recordMovement';
import { adminPool, createFixtures, dropFixtures, makeRun } from '../isolation/fixtures';

const admin = adminPool();
const run = makeRun();
const tenant = run.id('a', 'tenant');
const material = run.id('a', 'material-spare');

before(() => createFixtures(admin, run));
after(async () => {
  await dropFixtures(admin, run);
  await Promise.all([admin.end(), client.close()]);
});

const submit = (idempotencyKey: string) => withTenant(tenant, () => recordMovement({
  materialId: material, type: 'PURCHASE', quantity: 5, tenantId: tenant, idempotencyKey,
  actorUserId: run.id('a', 'user'), actorName: 'Idempotency tester',
}));
const state = async () => (await admin.query(
  `SELECT m.current_stock AS stock, (SELECT count(*)::int FROM public.stock_movements s WHERE s.material_id = m.id) AS movements
   FROM public.materials m WHERE m.id = $1`, [material])).rows[0];

test('submitting the same key twice changes the stock once', async () => {
  const before = await state();
  const first = await submit(`${run.run}-replay`);
  const second = await submit(`${run.run}-replay`);
  assert.deepEqual(second, first, 'the replay returns the first movement');
  assert.deepEqual(await state(), { stock: before.stock + 5, movements: before.movements + 1 });
});

test('submitting the same key 10 times at once changes the stock once', async () => {
  const before = await state();
  const results = await Promise.all(Array.from({ length: 10 }, () => submit(`${run.run}-parallel`)));
  assert.equal(new Set(results.map((r) => r.id)).size, 1);
  assert.deepEqual(await state(), { stock: before.stock + 5, movements: before.movements + 1 });
});

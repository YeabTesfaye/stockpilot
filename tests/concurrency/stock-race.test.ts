/**
 * Day 12: the concurrency test. Runs as the `app` role through withTenant().
 *
 * 10 units are in stock. Two reservations, for 8 and for 7 units, start at the
 * same time. Exactly one may succeed, and the other must fail with an
 * "Insufficient available stock" error.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { client } from '../../server/db';
import { withTenant } from '../../server/tenancy/withTenant';
import { reserveStock } from '../../server/inventory/reserve';
import { recordMovement } from '../../server/inventory/recordMovement';
import { transferStock } from '../../server/inventory/transfer';
import { adminPool, createFixtures, dropFixtures, insertRow, makeRun, tableSpecs } from '../isolation/fixtures';

const admin = adminPool();
const run = makeRun();
const tenant = run.id('a', 'tenant');
const user = run.id('a', 'user');
const material = run.id('a', 'material-fix');

before(() => createFixtures(admin, run));
after(async () => {
  await dropFixtures(admin, run);
  await Promise.all([admin.end(), client.close()]);
});

const setStock = (current: number) =>
  admin.query('UPDATE public.materials SET current_stock = $1, reserved_qty = 0 WHERE id = $2', [current, material]);
const read = async () =>
  (await admin.query('SELECT current_stock, reserved_qty FROM public.materials WHERE id = $1', [material])).rows[0];
const reserve = (quantity: number) =>
  withTenant(tenant, () => reserveStock(material, quantity, tenant, user, 'Concurrency tester', `race ${quantity}`));

for (let round = 1; round <= 10; round++) {
  test(`exactly one of two over-demanding reservations wins (round ${round} of 10)`, async () => {
    await setStock(10);
    const results = await Promise.allSettled([reserve(8), reserve(7)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.match(String(lost[0].reason), /insufficient/i);
    assert.equal((await read()).reserved_qty, results[0].status === 'fulfilled' ? 8 : 7);
  });
}

test('20 parallel movements all count', async () => {
  await setStock(100);
  await Promise.all(Array.from({ length: 20 }, (_, i) => withTenant(tenant, () => recordMovement({
    materialId: material, type: 'ADJUSTMENT', quantity: i % 2 ? 3 : -1, tenantId: tenant, actorUserId: user, actorName: 'Concurrency tester',
  }))));
  assert.equal((await read()).current_stock, 100 + 10 * 3 - 10);
});

test('opposite transfers between two warehouses do not deadlock', async () => {
  const [one, two] = [run.id('a', 'warehouse-fix'), run.id('a', 'warehouse-second')];
  const specs = tableSpecs(run);
  await insertRow(admin, 'warehouses', { ...specs.find((s) => s.table === 'warehouses')!.row('a', 'fix'), id: two });
  await insertRow(admin, 'stock_movements', { ...specs.find((s) => s.table === 'stock_movements')!.row('a', 'fix'), id: run.id('a', 'movement-second'), warehouse_id: two });
  await setStock(200);
  await Promise.all(Array.from({ length: 10 }, (_, i) => withTenant(tenant, () =>
    transferStock(material, i % 2 ? one : two, i % 2 ? two : one, 5, tenant, user, 'Concurrency tester'))));
  assert.equal((await read()).current_stock, 200, 'a transfer does not change the total');
});

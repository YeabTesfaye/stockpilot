/** withTenant(): the tenant setting, the transaction and the connection pool. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { client, db } from '../../server/db';
import { withTenant } from '../../server/tenancy/withTenant';
import { getCurrentTenant } from '../../server/tenancy/getCurrentTenant';
import { lockMaterial } from '../../server/inventory/lockMaterial';
import { processJob } from '../../jobs/processJob';
import { adminPool, appPool, createFixtures, dropFixtures, makeRun, tableSpecs } from './fixtures';

const admin = adminPool();
const run = makeRun();
const A = run.id('a', 'tenant');
const B = run.id('b', 'tenant');

before(() => createFixtures(admin, run));
after(async () => {
  await dropFixtures(admin, run);
  await Promise.all([admin.end(), client.close()]);
});

const connectionInfo = async () => {
  const [row] = await db.query<{ tenant: string | null; tx: string }>(
    db.raw.sql`SELECT public.current_tenant_id() AS tenant, txid_current()::text AS tx`
      .returnsRow({ tenant: { codecId: 'pg/text@1', nullable: true }, tx: 'pg/text@1' }).build(),
  );
  return row;
};
const materialOwners = async () => {
  const rows = await db.orm.public.Material.select('tenantId').all();
  return [...new Set(rows.map((r) => r.tenantId))];
};

test('every query in withTenant uses one transaction, raw queries included', async () => {
  await withTenant(A, async () => {
    const first = await connectionInfo();
    assert.equal(first.tenant, A);
    assert.equal(getCurrentTenant(), A);
    // Written through the ORM and not committed, so only this transaction sees it.
    await db.orm.public.Material.where((m) => m.id.eq(run.id('a', 'material-fix'))).update({ reservedQty: 3 });
    assert.equal((await lockMaterial(run.id('a', 'material-fix')))?.reservedQty, 3);
    assert.equal((await connectionInfo()).tx, first.tx);
  });
  await withTenant(A, () => db.orm.public.Material.where((m) => m.id.eq(run.id('a', 'material-fix'))).update({ reservedQty: 0 }));
});

test('parallel requests from two tenants never mix', async () => {
  const requests = 200;
  let checked = 0;
  await Promise.all(Array.from({ length: requests }, (_, i) => {
    const [mine, side] = i % 2 ? [B, 'b' as const] : [A, 'a' as const];
    return withTenant(mine, async () => {
      assert.deepEqual(await materialOwners(), [mine]);
      await new Promise((r) => setTimeout(r, Math.random() * 10));
      const [one, other, info] = await Promise.all([
        lockMaterial(run.id(side, i % 4 < 2 ? 'material-fix' : 'material-spare')),
        db.orm.public.Material.where((m) => m.id.eq(run.id(side === 'a' ? 'b' : 'a', 'material-fix'))).first(),
        connectionInfo(),
      ]);
      assert.ok(one, 'own row is visible');
      assert.equal(other, null, 'the other tenant\'s row is not');
      assert.equal(info.tenant, mine);
      assert.equal(getCurrentTenant(), mine);
      checked++;
    });
  }));
  assert.equal(checked, requests);
});

test('no tenant means no rows, in every tenant table', async () => {
  const pool = appPool(4);
  try {
    // purchase_orders and purchase_order_items have no grant yet: the catalog
    // test covers their policies, and here the refusal itself is the proof.
    for (const { table } of tableSpecs(run)) {
      const seen = await pool.query(`SELECT count(*)::int AS n FROM public.${table}`).then(
        (r) => r.rows[0].n,
        (e) => (e.code === '42501' ? 'no access' : Promise.reject(e)),
      );
      assert.equal(seen, table.startsWith('purchase_order') ? 'no access' : 0, table);
    }
  } finally {
    await pool.end();
  }
  assert.deepEqual(await materialOwners(), [], 'the app client outside withTenant sees nothing');
});

test('a reused connection does not remember the last tenant', async () => {
  const pool = appPool(1); // one connection, so the next query must reuse it
  const count = async () => (await pool.query('SELECT count(*)::int AS n FROM public.materials')).rows[0].n;
  try {
    const c = await pool.connect();
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [A]);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM public.materials')).rows[0].n, 2);
    await c.query('COMMIT');
    c.release();
    assert.equal(await count(), 0);
  } finally {
    await pool.end();
  }
});

test('an error or an error response rolls everything back', async () => {
  const id = run.id('a', 'material-spare');
  const stock = async () => (await admin.query('SELECT current_stock FROM public.materials WHERE id = $1', [id])).rows[0].current_stock;
  const write = () => db.orm.public.Material.where((m) => m.id.eq(id)).update({ currentStock: 1 });

  await assert.rejects(withTenant(A, async () => { await write(); throw new Error('boom'); }), /boom/);
  assert.equal(await stock(), 100);

  const res = await withTenant(A, async () => { await write(); return Response.json({ error: 'no' }, { status: 400 }); });
  assert.equal(res.status, 400);
  assert.equal(await stock(), 100);
});

test('a transaction cannot switch tenants, and a late query fails closed', async () => {
  await assert.rejects(withTenant(A, () => withTenant(B, () => materialOwners())), /cannot switch/);
  await withTenant(A, () => withTenant(A, async () => assert.deepEqual(await materialOwners(), [A])));
  await assert.rejects(async () => withTenant('', () => materialOwners()), /needs a tenant id/);

  let late: Promise<unknown> | undefined;
  await withTenant(A, () => {
    late = new Promise((r) => setTimeout(r, 300)).then(() => materialOwners());
    late.catch(() => {});
  });
  await assert.rejects(late!, 'a query after the transaction ended must not run');
});

test('row locks refuse to run without a tenant transaction', async () => {
  await assert.rejects(lockMaterial(run.id('a', 'material-fix')), /inside withTenant/);
});

test('the worker works for one tenant only, and only for its members', async () => {
  await admin.query('UPDATE public.materials SET min_stock = 500 WHERE id = ANY($1)', [[run.id('a', 'material-fix'), run.id('b', 'material-fix')]]);
  const job = { tenantId: A, userId: run.id('a', 'user'), userName: 'Isolation A' };
  const alerts = async () => (await admin.query(
    `SELECT tenant_id, resource_id FROM public.notifications WHERE type = 'low_stock' AND tenant_id = ANY($1)`, [[A, B]])).rows;

  await processJob('rules_evaluation', job);
  assert.deepEqual(await alerts(), [{ tenant_id: A, resource_id: run.id('a', 'material-fix') }]);
  await processJob('rules_evaluation', job);
  assert.equal((await alerts()).length, 1, 'an unread alert is not repeated');
  await assert.rejects(processJob('rules_evaluation', { ...job, tenantId: B }), /does not belong/);
});

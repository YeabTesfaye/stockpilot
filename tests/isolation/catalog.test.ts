/** Fails when a tenant table is unprotected or when `app` could bypass RLS. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { adminPool, appPool, makeRun, tableSpecs } from './fixtures';
import { GLOBAL_TABLES, catalogProblems } from './catalog';
import { runProbe } from './probe';

const admin = adminPool();
const app = appPool(1);
after(async () => { await Promise.all([admin.end(), app.end()]); });

test('the app connects as the restricted role', async () => {
  const { rows: [r] } = await app.query(`
    SELECT current_user AS who, session_user AS login, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
  assert.deepEqual(r, { who: 'app', login: 'app', rolsuper: false, rolbypassrls: false });
});

test('every tenant table has forced RLS and a full policy, and app has no extra rights', async () => {
  const { problems, tenantTables } = await catalogProblems(app as never);
  console.log(`tenant tables checked: ${tenantTables.length}; global tables allowed: ${Object.keys(GLOBAL_TABLES).join(', ')}`);
  assert.deepEqual(problems, []);
});

test('the probes cover every tenant table', async () => {
  const { tenantTables } = await catalogProblems(app as never);
  assert.deepEqual(tableSpecs(makeRun()).map((s) => s.table).sort(), [...tenantTables].sort());
});

// The check itself must notice damage. Each case breaks one thing inside a
// transaction that is always rolled back.
const DAMAGE: Array<[name: string, sql: string, expected: RegExp]> = [
  ['a new table without protection', 'CREATE TABLE public.new_feature (id text, tenant_id text)', /new_feature: row-level security is not enabled/],
  ['RLS that is not forced', 'ALTER TABLE public.machines NO FORCE ROW LEVEL SECURITY', /machines: row-level security is not forced/],
  ['RLS that is switched off', 'ALTER TABLE public.machines DISABLE ROW LEVEL SECURITY', /machines: row-level security is not enabled/],
  ['a missing policy', 'DROP POLICY tenant_isolation ON public.machines', /machines: expected exactly one policy, found 0/],
  ['an extra policy that opens a table', 'CREATE POLICY open_door ON public.machines USING (true)', /machines: expected exactly one policy, found 2/],
  ['an extra grant', 'GRANT TRUNCATE ON public.machines TO app', /machines: app has \[.*TRUNCATE/],
  ['another SECURITY DEFINER function', `CREATE FUNCTION public.backdoor() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`, /backdoor\(\): unexpected SECURITY DEFINER/],
];
for (const [name, sql, expected] of DAMAGE) {
  test(`the catalog check notices ${name}`, async () => {
    const c = await admin.connect();
    try {
      await c.query(`BEGIN; SET LOCAL lock_timeout = '10s'`);
      await c.query(sql);
      const { problems } = await catalogProblems(c);
      assert.match(problems.join('\n'), expected);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
}

test('the policies hold on their own, even if app had every table right', async () => {
  const { results } = await runProbe({ policiesOnly: true });
  assert.ok(results.length > 100);
  assert.deepEqual(results.filter((r) => r.leaked), []);
  assert.deepEqual(results.filter((r) => r.detail.startsWith('permission denied')), [], 'only policies may do the blocking here');
});

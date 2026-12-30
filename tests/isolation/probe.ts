/**
 * Direct SQL probe. Connects as `app`, acts as tenant A and tries to read,
 * insert, update and delete tenant B's rows in every tenant table. It also
 * tries to move its own rows to tenant B, to point its own rows at tenant B's
 * rows, and to read with no tenant set. Every attempt is rolled back.
 *
 * With `policiesOnly` (command line: --policies-only) the app role gets every
 * table right first, inside a transaction that is rolled back. That way a
 * missing grant cannot hide a weak policy.
 */
import type { PoolClient } from 'pg';
import {
  CROSS_REFERENCES, adminPool, appPool, asTenant, createFixtures, dropFixtures, insertRow, makeRun, tableSpecs,
} from './fixtures';

export type ProbeResult = { table: string; attempt: string; leaked: boolean; detail: string };

export async function runProbe({ policiesOnly = false } = {}): Promise<{ role: Record<string, unknown>; results: ProbeResult[] }> {
  const admin = adminPool();
  const app = appPool();
  const run = makeRun();
  const A = run.id('a', 'tenant');
  const specs = tableSpecs(run);
  let shared: PoolClient | undefined;

  try {
    await createFixtures(admin, run);
    if (policiesOnly) {
      shared = await admin.connect();
      await shared.query('BEGIN');
      await shared.query('GRANT ALL ON ALL TABLES IN SCHEMA public TO app');
      await shared.query('GRANT app TO CURRENT_USER WITH SET TRUE');
      await shared.query('SET LOCAL ROLE app');
    }
    const { rows: [role] } = await (shared ?? app).query(
      `SELECT current_user, rolsuper, rolbypassrls,
              (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public' AND c.relowner = r.oid) AS tables_owned
       FROM pg_roles r WHERE rolname = current_user`,
    );

    const attempt = async (
      table: string, name: string, tenant: string | null,
      fn: Parameters<typeof asTenant<number>>[2],
    ): Promise<ProbeResult> => {
      try {
        const n = shared ? await inSavepoint(shared, tenant, fn) : await asTenant(app, tenant, fn);
        return { table, attempt: name, leaked: n > 0, detail: `${n} row(s)` };
      } catch (err) {
        const e = err as { code?: string; message: string };
        // The delete got as far as the row and only a foreign key stopped it, so
        // tenant isolation did not. That counts as a leak.
        if (name === 'delete' && e.code === '23503') {
          return { table, attempt: name, leaked: true, detail: 'row reached, stopped only by a foreign key' };
        }
        // 42501 covers both "permission denied" and "violates row-level security
        // policy". Any other error is not proof of isolation, so it is raised.
        if (e.code !== '42501') throw new Error(`${table} / ${name}: ${e.code ?? ''} ${e.message}`);
        return { table, attempt: name, leaked: false, detail: e.message };
      }
    };

    const jobs: Array<() => Promise<ProbeResult>> = [];
    for (const { table, parent, row } of specs) {
      const theirs = String(row('b', 'fix').id);
      const mine = String(row('a', 'fix').id);
      const foreignParent = String(row('b', 'fix')[parent]);
      jobs.push(
        () => attempt(table, 'read', A, async (c) => (await c.query(`SELECT id FROM public.${table} WHERE id = $1`, [theirs])).rowCount ?? 0),
        () => attempt(table, 'insert', A, async (c) => (await insertRow(c, table, row('b', 'probe'))).rowCount ?? 0),
        () => attempt(table, 'update', A, async (c) => (await c.query(`UPDATE public.${table} SET created_at = now() WHERE id = $1`, [theirs])).rowCount ?? 0),
        () => attempt(table, 'delete', A, async (c) => (await c.query(`DELETE FROM public.${table} WHERE id = $1`, [theirs])).rowCount ?? 0),
        () => attempt(table, 'read, no tenant', null, async (c) => (await c.query(`SELECT id FROM public.${table} WHERE id IN ($1, $2)`, [mine, theirs])).rowCount ?? 0),
      );
      if (table !== 'tenants') {
        // boms has UNIQUE (product_id, version), so the version changes too.
        const extra = table === 'boms' ? ', version = 98' : table === 'supplier_materials' ? `, material_id = '${run.id('b', 'material-spare')}'` : table === 'memberships' ? `, user_id = user_id` : '';
        const sku = table === 'materials' || table === 'products' ? `, sku = sku || '-moved'` : '';
        jobs.push(() => attempt(table, 'move mine to B', A, async (c) =>
          (await c.query(`UPDATE public.${table} SET ${parent} = $1${extra}${sku} WHERE id = $2`, [foreignParent, mine])).rowCount ?? 0));
      }
    }
    for (const { table, column, target } of CROSS_REFERENCES) {
      const spec = specs.find((s) => s.table === table)!;
      jobs.push(() => attempt(table, `point ${column} at B`, A, async (c) =>
        (await insertRow(c, table, { ...spec.row('a', 'probe'), [column]: run.id('b', target) })).rowCount ?? 0));
    }
    if (!shared) return { role, results: await Promise.all(jobs.map((job) => job())) };
    const results: ProbeResult[] = [];
    for (const job of jobs) results.push(await job()); // one connection, so one at a time
    return { role, results };
  } finally {
    await shared?.query('ROLLBACK').catch(() => {});
    shared?.release();
    await dropFixtures(admin, run).catch((e) => console.error('cleanup failed:', e.message));
    await Promise.all([admin.end(), app.end()]);
  }
}

async function inSavepoint(c: PoolClient, tenant: string | null, fn: (c: PoolClient) => Promise<number>): Promise<number> {
  await c.query('SAVEPOINT attempt');
  try {
    await c.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenant ?? '']);
    return await fn(c);
  } finally {
    await c.query('ROLLBACK TO SAVEPOINT attempt');
  }
}

/** Plain-text report, used for docs/evidence. */
export function formatProbe({ role, results }: Awaited<ReturnType<typeof runProbe>>, policiesOnly = false): string {
  const host = new URL(process.env[policiesOnly ? 'ADMIN_DATABASE_URL' : 'DATABASE_URL']!).hostname;
  const where = host.endsWith('.neon.tech') ? `Neon, ${host.includes('-pooler') ? 'pooled' : 'direct'} connection` : 'local or CI Postgres';
  const leaks = results.filter((r) => r.leaked);
  return [
    `Direct SQL isolation probe, ${new Date().toISOString()}`,
    `Database: ${where}`,
    `${policiesOnly ? 'Owner connection, switched with SET ROLE to' : 'Connected as'}: ${JSON.stringify(role)}`,
    ...(policiesOnly ? ['Policies alone: app was given every table right for this run, then rolled back.'] : []),
    `Acting as tenant A. Every attempt targets tenant B's rows.`,
    '',
    ...results.map((r) => `${r.leaked ? 'LEAK   ' : 'blocked'}  ${r.table.padEnd(21)} ${r.attempt.padEnd(27)} ${r.detail}`),
    '',
    `${leaks.length} of ${results.length} attempts got through.`,
  ].join('\n');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('tests/isolation/probe.ts')) {
  const policiesOnly = process.argv.includes('--policies-only');
  runProbe({ policiesOnly })
    .then((r) => {
      console.log(formatProbe(r, policiesOnly));
      if (r.results.some((x) => x.leaked)) process.exitCode = 1;
    })
    .catch((err) => { console.error(err); process.exitCode = 2; });
}

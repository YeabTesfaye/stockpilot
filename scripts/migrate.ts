/**
 * Applies the schema migrations, then the repeatable security SQL in
 * prisma/security (role, grants, functions, row-level security). Everything
 * runs as the schema owner (ADMIN_DATABASE_URL). Safe to run repeatedly.
 *
 * Prisma compares the whole database with its contract after a migration, and
 * the contract does not describe our policies, so a schema change on a
 * protected database would be refused. When there is a schema change to apply,
 * this script therefore:
 *
 *   1. takes away the app role's access to the schema, in the same transaction
 *      that removes the policies, so the app never sees unprotected tables;
 *   2. runs `prisma db migrate`;
 *   3. applies prisma/security, which puts policies and grants back together.
 *
 * If step 2 fails, the app stays locked out until a later run succeeds.
 */
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const DIR = join('prisma', 'security');

const LOCK_OUT_APP = `
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app;
    REVOKE ALL ON SCHEMA public FROM app;
  END IF;
  FOR r IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND (c.relrowsecurity OR c.relforcerowsecurity) LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END
$$;`;

async function inTransaction(client: Client, fn: () => Promise<void>) {
  await client.query('BEGIN');
  try {
    await fn();
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

async function isUpToDate(client: Client): Promise<boolean> {
  const { rows: [t] } = await client.query(`SELECT to_regclass('prisma_contract.marker') IS NOT NULL AS present`);
  if (!t.present) return false;
  const contract = JSON.parse(readFileSync(join('prisma', 'schema.json'), 'utf8'));
  const { rows } = await client.query(`SELECT core_hash FROM prisma_contract.marker WHERE space = 'app'`);
  return rows[0]?.core_hash === contract.storage.storageHash;
}

function runPrismaMigrate() {
  const pkgDir = join('node_modules', 'prisma');
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const bin = join(pkgDir, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.prisma);
  if (!existsSync(bin)) throw new Error('prisma CLI not found; run pnpm install');
  const { status } = spawnSync(process.execPath, [bin, 'db', 'migrate', '--format', 'human'], { stdio: 'inherit' });
  if (status !== 0) throw new Error('prisma db migrate failed; the app role stays locked out until a run succeeds');
}

async function main() {
  const url = process.env['ADMIN_DATABASE_URL'];
  if (!url) throw new Error('ADMIN_DATABASE_URL is not set');

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (await isUpToDate(client)) {
      console.log('schema is up to date');
    } else {
      await inTransaction(client, async () => { await client.query(LOCK_OUT_APP); });
      runPrismaMigrate();
    }
    await inTransaction(client, async () => {
      for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
        await client.query(readFileSync(join(DIR, file), 'utf8'));
        console.log(`applied ${file}`);
      }
    });
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('migrate failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

/**
 * Creates (or repairs) the restricted `app` login role with plain SQL and
 * writes its connection string to .env as DATABASE_URL.
 *
 *   ADMIN_DATABASE_URL  schema owner, used to run the SQL below
 *   NEON_POOLED_URL     optional; when set, DATABASE_URL uses this host
 *   APP_DB_PASSWORD     optional; CI passes a throwaway value. When it is not
 *                       set, a random password is generated.
 *
 * The password is never printed and never appears in a migration. Pass
 * --no-env to leave .env alone (CI and Docker).
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Client } from 'pg';

const ENV_FILE = '.env';

async function main() {
  const adminUrl = process.env['ADMIN_DATABASE_URL'];
  if (!adminUrl) throw new Error('ADMIN_DATABASE_URL is not set');

  // base64url has no quotes, but escapeLiteral is used anyway.
  const password = process.env['APP_DB_PASSWORD'] || randomBytes(32).toString('base64url');

  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rowCount } = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = 'app'`);
    // NOSUPERUSER and NOBYPASSRLS are the defaults for CREATE ROLE. Naming them
    // needs rights that a managed-Postgres owner may not have on ALTER, so the
    // attributes are set at creation and verified below.
    const verb = rowCount
      ? 'ALTER ROLE app WITH LOGIN'
      : 'CREATE ROLE app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION';
    await client.query(`${verb} PASSWORD ${client.escapeLiteral(password)}`);

    const { rows } = await client.query(`
      SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
             ARRAY(SELECT g.rolname::text FROM pg_auth_members m
                   JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS member_of
      FROM pg_roles r WHERE r.rolname = 'app'`);
    const role = rows[0];
    if (role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.member_of.length > 0) {
      throw new Error(`role app has more rights than it should: ${JSON.stringify(role)}`);
    }
    console.log(`role app ${rowCount ? 'updated' : 'created'}: ${JSON.stringify(role)}`);
  } finally {
    await client.end();
  }

  if (process.argv.includes('--no-env')) return;

  const url = new URL(process.env['NEON_POOLED_URL'] || adminUrl);
  url.username = 'app';
  url.password = password;
  // pg treats `require` as `verify-full` today and warns that this will change.
  if (url.searchParams.get('sslmode') === 'require') url.searchParams.set('sslmode', 'verify-full');

  const line = `DATABASE_URL="${url.toString()}"`;
  const current = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
  const next = /^DATABASE_URL=.*$/m.test(current)
    ? current.replace(/^DATABASE_URL=.*$/m, () => line)
    : `${current.replace(/\n*$/, '\n')}${line}\n`;
  writeFileSync(ENV_FILE, next);
  console.log('DATABASE_URL written to .env (value not shown)');
}

main().catch((err) => {
  console.error('setup-app-role failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

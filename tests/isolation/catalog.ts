/**
 * Reads the Postgres catalog and lists everything that would weaken tenant
 * isolation. It fails closed: any table that is not listed in GLOBAL_TABLES is
 * treated as a tenant table, so a new table without protection is reported.
 */
import type { PoolClient } from 'pg';

/** Tables that belong to no tenant, and why they are allowed to exist. */
export const GLOBAL_TABLES: Record<string, string> = {
  users: 'one person can belong to several tenants, and login looks people up by email',
  sessions: 'read by token hash before any tenant is known',
};

/** Exactly what the app role may do. Anything more or less is reported. */
const GRANTS: Record<string, string> = {
  users: 'INSERT,SELECT',
  sessions: 'INSERT,SELECT',
  tenants: 'INSERT,SELECT',
  memberships: 'INSERT,SELECT',
  materials: 'DELETE,INSERT,SELECT,UPDATE',
  products: 'DELETE,INSERT,SELECT,UPDATE',
  warehouses: 'DELETE,INSERT,SELECT,UPDATE',
  suppliers: 'DELETE,INSERT,SELECT,UPDATE',
  machines: 'DELETE,INSERT,SELECT,UPDATE',
  production_orders: 'DELETE,INSERT,SELECT,UPDATE',
  bom_items: 'DELETE,INSERT,SELECT',
  sales_orders: 'DELETE,INSERT,SELECT',
  sales_order_items: 'DELETE,INSERT,SELECT',
  supplier_materials: 'DELETE,INSERT,SELECT',
  boms: 'INSERT,SELECT',
  notifications: 'INSERT,SELECT',
  stock_movements: 'INSERT,SELECT',
  audit_logs: 'INSERT,SELECT',
};
/** Single columns that may be updated on top of the table grants. */
const COLUMN_GRANTS = ['notifications.read', 'sessions.revoked_at'];

const DEFINER_FUNCTION = 'get_user_role_bindings(p_user_id text)';

export async function catalogProblems(db: Pick<PoolClient, 'query'>): Promise<{ problems: string[]; tenantTables: string[] }> {
  const problems: string[] = [];

  // 1. The role itself.
  const { rows: [role] } = await db.query(`
    SELECT oid, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
           (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships
    FROM pg_roles r WHERE rolname = 'app'`);
  if (!role) return { problems: ['role app does not exist'], tenantTables: [] };
  for (const attr of ['rolsuper', 'rolbypassrls', 'rolcreaterole', 'rolcreatedb', 'rolreplication']) {
    if (role[attr]) problems.push(`role app has ${attr}`);
  }
  if (role.memberships > 0) problems.push('role app is a member of another role');

  // 2. The role owns nothing and cannot create anything.
  const { rows: [owned] } = await db.query(`
    SELECT (SELECT count(*)::int FROM pg_class WHERE relowner = $1) + (SELECT count(*)::int FROM pg_proc WHERE proowner = $1)
         + (SELECT count(*)::int FROM pg_namespace WHERE nspowner = $1) AS n`, [role.oid]);
  if (owned.n > 0) problems.push(`role app owns ${owned.n} database objects`);
  const { rows: schemas } = await db.query(`
    SELECT nspname, has_schema_privilege('app', oid, 'CREATE') AS can_create, has_schema_privilege('app', oid, 'USAGE') AS can_use
    FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'`);
  for (const s of schemas) {
    if (s.can_create) problems.push(`role app can create objects in schema ${s.nspname}`);
    if (s.can_use && s.nspname !== 'public') problems.push(`role app can use schema ${s.nspname}`);
  }

  // 3. Row-level security on every table that is not global.
  const { rows: tables } = await db.query(`
    SELECT c.oid, c.relname AS name, c.relkind, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY 1`);
  const { rows: policies } = await db.query(`
    SELECT tablename, policyname, permissive, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public'`);
  const { rows: grants } = await db.query(`
    SELECT c.relname AS name, string_agg(p.priv, ',' ORDER BY p.priv) AS privs
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(priv)
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND has_table_privilege('app', c.oid, p.priv)
    GROUP BY 1`);
  const granted = new Map(grants.map((g) => [g.name, g.privs as string]));
  const tenantTables: string[] = [];

  for (const t of tables) {
    // TRUNCATE ignores row-level security, so the exact list matters.
    const has = granted.get(t.name) ?? '';
    const want = GRANTS[t.name] ?? '';
    if (has !== want) problems.push(`${t.name}: app has [${has}], expected [${want}]`);
    if (t.name in GLOBAL_TABLES) continue;
    if (t.relkind !== 'r') {
      problems.push(`${t.name}: views and other table kinds need a review before they are allowed`);
      continue;
    }
    tenantTables.push(t.name);
    if (!t.enabled) problems.push(`${t.name}: row-level security is not enabled`);
    if (!t.forced) problems.push(`${t.name}: row-level security is not forced`);
    const own = policies.filter((p) => p.tablename === t.name);
    if (own.length !== 1) problems.push(`${t.name}: expected exactly one policy, found ${own.length}`);
    for (const p of own) {
      if (p.cmd !== 'ALL') problems.push(`${t.name}: policy ${p.policyname} covers only ${p.cmd}`);
      if (!p.qual?.includes('current_tenant_id()')) problems.push(`${t.name}: USING does not check the current tenant`);
      if (!p.with_check?.includes('current_tenant_id()')) problems.push(`${t.name}: WITH CHECK does not check the current tenant`);
    }
  }

  const { rows: columns } = await db.query(`
    SELECT c.relname || '.' || a.attname AS col
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped
      AND has_column_privilege('app', c.oid, a.attnum, 'UPDATE') AND NOT has_table_privilege('app', c.oid, 'UPDATE') ORDER BY 1`);
  const updatable = columns.map((c) => c.col).join(', ');
  if (updatable !== COLUMN_GRANTS.join(', ')) problems.push(`app can update single columns [${updatable}], expected [${COLUMN_GRANTS.join(', ')}]`);

  // 4. Functions: one SECURITY DEFINER function, locked down.
  const { rows: functions } = await db.query(`
    SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name, p.prosecdef AS definer, p.proconfig AS config,
           pg_get_function_result(p.oid) AS result, has_function_privilege('app', p.oid, 'EXECUTE') AS app_can_run,
           EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public_can_run,
           EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   WHERE a.grantee NOT IN (0, p.proowner, $1)) AS others_can_run
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`, [role.oid]);
  for (const f of functions) {
    if (f.public_can_run) problems.push(`${f.name}: PUBLIC can execute it`);
    if (!f.definer) continue;
    if (f.name !== DEFINER_FUNCTION) {
      problems.push(`${f.name}: unexpected SECURITY DEFINER function`);
      continue;
    }
    if (f.config?.join() !== 'search_path=pg_catalog, pg_temp') problems.push(`${f.name}: search_path is not fixed`);
    if (f.result !== 'TABLE(tenant_id text, tenant_name text, role text)') problems.push(`${f.name}: returns ${f.result}`);
    if (!f.app_can_run) problems.push(`${f.name}: app cannot execute it`);
    if (f.others_can_run) problems.push(`${f.name}: a role other than app can execute it`);
  }
  if (!functions.some((f) => f.name === DEFINER_FUNCTION)) problems.push(`${DEFINER_FUNCTION} is missing`);

  return { problems, tenantTables };
}

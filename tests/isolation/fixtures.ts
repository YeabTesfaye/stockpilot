/**
 * Shared fixtures for the tenant isolation checks.
 *
 * Two throwaway tenants (A and B) each get one row in every tenant table. The
 * rows are written by the schema owner (ADMIN_DATABASE_URL). Everything that is
 * being checked runs as the `app` role (DATABASE_URL).
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

export type Side = 'a' | 'b';
export type Row = Record<string, string | number | boolean | null>;
type Queryable = Pick<PoolClient, 'query'>;

export const PASSWORD = 'isolation-check-password';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function adminPool() {
  return new Pool({ connectionString: requireEnv('ADMIN_DATABASE_URL'), max: 4 });
}

export function appPool(max = 8) {
  return new Pool({ connectionString: requireEnv('DATABASE_URL'), max });
}

/** Every id contains the run id, so parallel runs do not collide. */
export function makeRun() {
  const run = `iso-${randomBytes(4).toString('hex')}`;
  return { run, id: (side: Side, name: string) => `${run}-${side}-${name}` };
}
export type Run = ReturnType<typeof makeRun>;

/**
 * Tables in insert order. `parent` is the column that ties a row to its tenant
 * (directly, or through a parent row for tables without tenant_id).
 * `row(side, tag)` builds a row that belongs to that side, using parents that
 * the fixture created.
 */
export type TableSpec = {
  table: string;
  parent: string;
  row: (side: Side, tag: string) => Row;
};

export function tableSpecs({ run, id }: Run): TableSpec[] {
  const t = (s: Side) => id(s, 'tenant');
  const now = new Date().toISOString();
  const specs: TableSpec[] = [
    { table: 'tenants', parent: 'id', row: (s, tag) => ({ id: tag === 'fix' ? t(s) : id(s, `tenant-${tag}`), name: 'Isolation tenant' }) },
    // A probe row uses the *other* side's user: "add myself to your tenant".
    { table: 'memberships', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `membership-${tag}`), tenant_id: t(s), user_id: tag === 'fix' ? id(s, 'user') : id(s === 'a' ? 'b' : 'a', 'user'), role: 'OWNER' }) },
    { table: 'materials', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `material-${tag}`), tenant_id: t(s), name: 'Isolation material', sku: `${run}-${tag}`, unit: 'pcs', min_stock: 1, current_stock: 100, reserved_qty: 0, updated_at: now }) },
    { table: 'products', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `product-${tag}`), tenant_id: t(s), name: 'Isolation product', sku: `${run}-${tag}`, updated_at: now }) },
    { table: 'warehouses', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `warehouse-${tag}`), tenant_id: t(s), name: 'Isolation warehouse', updated_at: now }) },
    { table: 'boms', parent: 'product_id', row: (s, tag) => ({ id: id(s, `bom-${tag}`), product_id: id(s, 'product-fix'), version: tag === 'fix' ? 1 : 99 }) },
    { table: 'bom_items', parent: 'bom_id', row: (s, tag) => ({ id: id(s, `bomitem-${tag}`), bom_id: id(s, 'bom-fix'), material_id: id(s, 'material-fix'), quantity_per_unit: 2, unit: 'pcs' }) },
    { table: 'audit_logs', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `audit-${tag}`), tenant_id: t(s), actor_user_id: id(s, 'user'), actor_name: 'Isolation', action: 'CREATE', resource_type: 'material', resource_id: id(s, 'material-fix') }) },
    { table: 'stock_movements', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `movement-${tag}`), tenant_id: t(s), material_id: id(s, 'material-fix'), warehouse_id: id(s, 'warehouse-fix'), type: 'PURCHASE', quantity: 100 }) },
    { table: 'sales_orders', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `so-${tag}`), tenant_id: t(s), customer: 'Isolation customer', status: 'DRAFT', updated_at: now }) },
    { table: 'sales_order_items', parent: 'sales_order_id', row: (s, tag) => ({ id: id(s, `soitem-${tag}`), sales_order_id: id(s, 'so-fix'), product_id: id(s, 'product-fix'), quantity: 1 }) },
    { table: 'suppliers', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `supplier-${tag}`), tenant_id: t(s), name: 'Isolation supplier', updated_at: now }) },
    { table: 'supplier_materials', parent: 'supplier_id', row: (s, tag) => ({ id: id(s, `supmat-${tag}`), supplier_id: id(s, 'supplier-fix'), material_id: id(s, tag === 'fix' ? 'material-fix' : 'material-spare'), unit_price: 5, lead_time_days: 7 }) },
    { table: 'purchase_orders', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `po-${tag}`), tenant_id: t(s), supplier_id: id(s, 'supplier-fix'), status: 'DRAFT', updated_at: now }) },
    { table: 'purchase_order_items', parent: 'purchase_order_id', row: (s, tag) => ({ id: id(s, `poitem-${tag}`), purchase_order_id: id(s, 'po-fix'), tenant_id: t(s), material_id: id(s, 'material-fix'), quantity: 1, unit_price: 5 }) },
    { table: 'notifications', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `notif-${tag}`), tenant_id: t(s), user_id: id(s, 'user'), type: 'LOW_STOCK', title: 'Isolation', message: 'Isolation', read: false }) },
    { table: 'machines', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `machine-${tag}`), tenant_id: t(s), name: 'Isolation machine', capacity_per_day: 1, is_active: true, updated_at: now }) },
    { table: 'production_orders', parent: 'tenant_id', row: (s, tag) => ({ id: id(s, `prod-${tag}`), tenant_id: t(s), product_id: id(s, 'product-fix'), machine_id: id(s, 'machine-fix'), quantity: 1, status: 'SCHEDULED', updated_at: now }) },
  ];
  // Mark every readable label with its owner, so a leaked name is recognisable.
  return specs.map((spec) => ({
    ...spec,
    row: (s, tag) => {
      const row = spec.row(s, tag);
      for (const key of ['name', 'customer', 'title', 'message', 'actor_name']) {
        if (key in row) row[key] = `${row[key]} ${secretLabel(run, s)}`;
      }
      return row;
    },
  }));
}

export const secretLabel = (run: string, side: Side) => `[owned by ${side} ${run}]`;

/** Columns where a row could point at another tenant's row (foreign keys). */
export const CROSS_REFERENCES: Array<{ table: string; column: string; target: string }> = [
  { table: 'products', column: 'current_bom_id', target: 'bom-fix' },
  { table: 'bom_items', column: 'material_id', target: 'material-fix' },
  { table: 'stock_movements', column: 'material_id', target: 'material-fix' },
  { table: 'stock_movements', column: 'warehouse_id', target: 'warehouse-fix' },
  { table: 'sales_order_items', column: 'product_id', target: 'product-fix' },
  { table: 'supplier_materials', column: 'material_id', target: 'material-fix' },
  { table: 'purchase_orders', column: 'supplier_id', target: 'supplier-fix' },
  { table: 'purchase_order_items', column: 'material_id', target: 'material-fix' },
  { table: 'production_orders', column: 'product_id', target: 'product-fix' },
  { table: 'production_orders', column: 'machine_id', target: 'machine-fix' },
];

export async function insertRow(db: Queryable, table: string, row: Row) {
  const cols = Object.keys(row);
  const sql = `INSERT INTO public.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`;
  return db.query(sql, Object.values(row));
}

/** Creates both tenants. `passwordHash` is only needed for the API checks. */
export async function createFixtures(admin: Pool, r: Run, passwordHash = 'not-a-login') {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    for (const side of ['a', 'b'] as const) {
      await insertRow(client, 'users', {
        id: r.id(side, 'user'), name: `Isolation ${side.toUpperCase()}`, email: `${r.id(side, 'user')}@isolation.test`,
        password_hash: passwordHash, updated_at: new Date().toISOString(),
      });
    }
    for (const spec of tableSpecs(r)) {
      for (const side of ['a', 'b'] as const) {
        await insertRow(client, spec.table, spec.row(side, 'fix'));
        if (spec.table === 'materials') await insertRow(client, spec.table, spec.row(side, 'spare'));
      }
    }
    for (const side of ['a', 'b'] as const) {
      await client.query('UPDATE public.products SET current_bom_id = $1 WHERE id = $2', [r.id(side, 'bom-fix'), r.id(side, 'product-fix')]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function dropFixtures(admin: Pool, r: Run) {
  const like = `${r.run}-%`;
  await admin.query('DELETE FROM public.tenants WHERE id LIKE $1', [like]);
  await admin.query('DELETE FROM public.users WHERE id LIKE $1', [like]);
}

/** Runs `fn` as `app` with the tenant set for one transaction, then rolls back. */
export async function asTenant<T>(pool: Pool, tenantId: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (tenantId !== null) await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

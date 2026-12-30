import 'dotenv/config';
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../server/auth/hash';

/**
 * Seed state (deterministic + rerunnable):
 *
 *   Acme Manufacturing      Beta Plastics
 *   - Ada        OWNER      - Alan      OWNER
 *   - Grace      WAREHOUSE_STAFF
 *   - Sam        OWNER      - Sam       VIEWER   <- one user, two tenants
 *
 * Sam is the multi-membership demo account: same login, different role per
 * tenant. All accounts share the dev password `stockpilot-seed`.
 *
 * The seed writes to both tenants, so it runs as the schema owner
 * (ADMIN_DATABASE_URL). The app role is not allowed to do this.
 *
 * On-hand stock is never typed in by hand: it is the sum of the seeded stock
 * movements, just like in the running app.
 */
const PASSWORD = 'stockpilot-seed';

interface UserRow {
id: string;
  email: string;
  name: string;
}

async function main() {
  const url = process.env['ADMIN_DATABASE_URL'];
  if (!url) throw new Error('ADMIN_DATABASE_URL not set');

  const pool = new Pool({ connectionString: url });
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const passwordHash = await hashPassword(PASSWORD);
    const now = new Date().toISOString();

    // --- cleanup (rerunnable) ---
    const knownEmails = [
      'ada@acme.test',
      'grace@acme.test',
      'sam@example.test',
      'alan@beta.test',
      'katherine@beta.test',
    ];

    // Delete memberships first (no FK cascade assumed).
    const { rows: userRows } = await client.query<UserRow>(
      `SELECT id FROM public.users WHERE email = ANY($1)`,
      [knownEmails],
    );
    if (userRows.length > 0) {
      const userIds = userRows.map((r) => r.id);
      await client.query(
        `DELETE FROM public.memberships WHERE user_id = ANY($1)`,
        [userIds],
      );
      await client.query(
        `DELETE FROM public.sessions WHERE user_id = ANY($1)`,
        [userIds],
      );
      await client.query(
        `DELETE FROM public.users WHERE email = ANY($1)`,
        [knownEmails],
      );
    }
    await client.query(
      `DELETE FROM public.tenants WHERE name = ANY($1)`,
      [['Acme Manufacturing', 'Beta Plastics']],
    );


    // --- create ---
    const acmeId = randomUUID();
    await client.query(
      `INSERT INTO public.tenants (id, name, created_at) VALUES ($1, $2, now())`,
      [acmeId, 'Acme Manufacturing'],
    );

    const betaId = randomUUID();
    await client.query(
      `INSERT INTO public.tenants (id, name, created_at) VALUES ($1, $2, now())`,
      [betaId, 'Beta Plastics'],
    );

    const mkUser = (name: string, email: string) => {
      const id = randomUUID();
      return client!.query(
        `INSERT INTO public.users (id, name, email, password_hash, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
        [id, name, email, passwordHash, now],
      );
    };

    const adaR = await mkUser('Ada Lovelace', 'ada@acme.test');
    const graceR = await mkUser('Grace Hopper', 'grace@acme.test');
    const samR = await mkUser('Sam Okonkwo', 'sam@example.test');
    const alanR = await mkUser('Alan Turing', 'alan@beta.test');
    const katherineR = await mkUser('Katherine Johnson', 'katherine@beta.test');
    const membership = (
      tenantId: string,
      userId: string,
      role: string,
    ) => {
      const id = randomUUID();
      return client!.query(
        `INSERT INTO public.memberships (id, tenant_id, user_id, role, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, tenantId, userId, role, now],
      );
    };

    await membership(acmeId, adaR.rows[0].id, 'OWNER');
    await membership(acmeId, graceR.rows[0].id, 'WAREHOUSE_STAFF');
    await membership(acmeId, samR.rows[0].id, 'OWNER');
    await membership(betaId, alanR.rows[0].id, 'OWNER');
    await membership(betaId, katherineR.rows[0].id, 'VIEWER');
    await membership(betaId, samR.rows[0].id, 'VIEWER');

    // --- demo data ---
    const db = client;
    /** Inserts one row and returns its id. */
    const add = async (table: string, row: Record<string, unknown>): Promise<string> => {
      const full: Record<string, unknown> = { id: randomUUID(), ...row };
      const cols = Object.keys(full);
      await db.query(
        `INSERT INTO public.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(full),
      );
      return full['id'] as string;
    };
    const day = (offset: number, hour = 9) => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + offset);
      d.setUTCHours(hour, 0, 0, 0);
      return d.toISOString();
    };
    const material = (tenantId: string, name: string, sku: string, minStock: number, unit = 'pcs') =>
      add('materials', { tenant_id: tenantId, name, sku, unit, min_stock: minStock, updated_at: now });
    const move = (
      tenantId: string, materialId: string, warehouseId: string,
      type: string, quantity: number, daysAgo: number, reference: string,
    ) => add('stock_movements', {
      tenant_id: tenantId, material_id: materialId, warehouse_id: warehouseId,
      type, quantity, reference, created_at: day(-daysAgo),
    });
    const productWithBom = async (
      tenantId: string, name: string, sku: string, description: string, lines: Array<[string, number]>,
    ) => {
      const productId = await add('products', { tenant_id: tenantId, name, sku, description, updated_at: now });
      const bomId = await add('boms', { product_id: productId, version: 1 });
      await db.query(`UPDATE public.products SET current_bom_id = $1 WHERE id = $2`, [bomId, productId]);
      for (const [materialId, qty] of lines) {
        await add('bom_items', { bom_id: bomId, material_id: materialId, quantity_per_unit: qty, unit: 'pcs' });
      }
      return productId;
    };
    const salesOrder = async (
      tenantId: string, customer: string, status: string, daysAgo: number, items: Array<[string, number]>,
    ) => {
      const id = await add('sales_orders', {
        tenant_id: tenantId, customer, status, created_at: day(-daysAgo), updated_at: day(-daysAgo),
      });
      for (const [productId, quantity] of items) {
        await add('sales_order_items', { sales_order_id: id, product_id: productId, quantity });
      }
    };

    // Acme: warehouses, materials and the movements that add up to the stock.
    const main = await add('warehouses', { tenant_id: acmeId, name: 'Main warehouse', code: 'MW-01', address: 'Acme distribution centre', updated_at: now });
    const floor = await add('warehouses', { tenant_id: acmeId, name: 'Assembly floor', code: 'AF-01', address: 'Building 2', updated_at: now });

    const seat = await material(acmeId, 'Seat', 'SEAT-001', 2000);
    const backrest = await material(acmeId, 'Backrest', 'BACK-001', 420);
    const wheels = await material(acmeId, 'Wheels', 'WHL-001', 5000);
    const cylinder = await material(acmeId, 'Gas Cylinder', 'CYL-001', 4500);
    const screws = await material(acmeId, 'Screws (M6)', 'SCR-M6', 20000);
    const armrest = await material(acmeId, 'Armrest Pair', 'ARM-001', 500);
    const frame = await material(acmeId, 'Steel Frame', 'FRM-001', 300);

    // Final stock: seat 2500, backrest 420, wheels 3000, cylinder 5000,
    // screws 50000, armrest 600, frame 180.
    const opening: Array<[string, number]> = [
      [seat, 2860], [backrest, 715], [wheels, 4400], [cylinder, 5000], [screws, 52400], [armrest, 610], [frame, 330],
    ];
    for (const [id, qty] of opening) await move(acmeId, id, main, 'PURCHASE', qty, 20, 'Opening purchase');
    const perDay: Array<[string, number[]]> = [
      [seat, [40, 60, 50, 50, 40, 60, 60]],
      [backrest, [35, 45, 40, 45, 35, 45, 40]],
      [wheels, [200, 200, 150, 250, 200, 200, 200]],
      [screws, [320, 360, 340, 360, 320, 350, 350]],
      [frame, [20, 25, 15, 25, 20, 25, 20]],
    ];
    for (const [id, days] of perDay) {
      for (const [n, qty] of days.entries()) await move(acmeId, id, main, 'SALE', -qty, 7 - n, 'Spare parts sale');
    }
    await move(acmeId, backrest, main, 'DAMAGE', -10, 5, 'Water damage in aisle 4');
    await move(acmeId, armrest, main, 'ADJUSTMENT', -10, 4, 'Cycle count correction');
    await move(acmeId, seat, main, 'TRANSFER', -200, 3, 'Move to assembly floor');
    await move(acmeId, seat, floor, 'TRANSFER', 200, 3, 'Move to assembly floor');

    const chair = await productWithBom(acmeId, 'Executive Chair', 'CHAIR-001',
      'Ergonomic office chair with adjustable height and armrests',
      [[seat, 1], [backrest, 1], [wheels, 5], [cylinder, 1], [screws, 8], [armrest, 1]]);
    const visitor = await productWithBom(acmeId, 'Visitor Chair', 'CHAIR-002',
      'Stackable chair on a steel frame', [[seat, 1], [frame, 1], [screws, 4]]);

    const lathe = await add('machines', { tenant_id: acmeId, name: 'CNC Lathe', code: 'CL-01', capacity_per_day: 200, is_active: true, updated_at: now });
    const line = await add('machines', { tenant_id: acmeId, name: 'Assembly Line', code: 'AL-01', capacity_per_day: 150, is_active: true, updated_at: now });
    const production = (productId: string, machineId: string, quantity: number, offset: number, extra: Record<string, unknown> = {}) =>
      add('production_orders', { tenant_id: acmeId, product_id: productId, machine_id: machineId, quantity, scheduled_date: day(offset), status: 'SCHEDULED', updated_at: now, ...extra });
    await production(chair, line, 80, -6, { status: 'COMPLETED', started_at: day(-6), completed_at: day(-5) });
    await production(chair, line, 100, -1); // late on purpose
    await production(visitor, lathe, 60, 1);
    await production(chair, line, 120, 3);
    await production(visitor, lathe, 200, 4); // needs 200 frames, 180 available

    // The second order needs more backrests than there are (500 vs 420).
    await salesOrder(acmeId, 'Northwind Offices', 'CONFIRMED', 3, [[chair, 250]]);
    await salesOrder(acmeId, 'Harbor Coworking', 'DRAFT', 1, [[chair, 500]]);
    await salesOrder(acmeId, 'City Library', 'CONFIRMED', 5, [[visitor, 90]]);

    const supplier = async (
      tenantId: string, name: string, code: string, leadTimeDays: number, prices: Array<[string, number, number]>,
    ) => {
      const id = await add('suppliers', { tenant_id: tenantId, name, code, contact_name: 'Sales desk', email: `sales@${code.toLowerCase()}.test`, lead_time_days: leadTimeDays, updated_at: now });
      for (const [materialId, unitPrice, days] of prices) {
        await add('supplier_materials', { supplier_id: id, material_id: materialId, unit_price: unitPrice, lead_time_days: days });
      }
    };
    await supplier(acmeId, 'Budget Components', 'BUDGET', 30, [[wheels, 0.9, 30], [frame, 11, 30], [backrest, 5, 30]]);
    await supplier(acmeId, 'Midland Parts', 'MIDLAND', 7, [[wheels, 1.4, 7], [frame, 15, 7], [backrest, 8, 7]]);
    await supplier(acmeId, 'Express Supply', 'EXPRESS', 2, [[wheels, 6, 2], [frame, 60, 2], [backrest, 30, 2]]);

    // Alerts for Ada, so that the bell is not empty on the first login.
    const alert = (type: string, title: string, message: string, materialId: string) =>
      add('notifications', { tenant_id: acmeId, user_id: adaR.rows[0].id, type, title, message, resource_type: 'material', resource_id: materialId, read: false });
    await alert('low_stock', 'Low stock alert', 'BACK-001 (Backrest) is below reorder point: 420 available vs 420 min.', backrest);
    await alert('low_stock', 'Low stock alert', 'WHL-001 (Wheels) is below reorder point: 3000 available vs 5000 min.', wheels);

    // Beta: a small data set of its own, to compare the two tenants.
    const betaHouse = await add('warehouses', { tenant_id: betaId, name: 'Beta store room', code: 'BS-01', address: 'Beta plant', updated_at: now });
    const resin = await material(betaId, 'PP Resin', 'RESIN-01', 800, 'kg');
    const dye = await material(betaId, 'Blue Dye', 'DYE-02', 20, 'kg');
    await move(betaId, resin, betaHouse, 'PURCHASE', 1200, 10, 'Opening purchase');
    await move(betaId, dye, betaHouse, 'PURCHASE', 15, 10, 'Opening purchase');
    const crate = await productWithBom(betaId, 'Storage Crate', 'CRATE-01', 'Moulded storage crate', [[resin, 2], [dye, 0.05]]);
    await salesOrder(betaId, 'Lakeside Farm', 'CONFIRMED', 2, [[crate, 100]]);
    await supplier(betaId, 'Polymer Direct', 'POLYMER', 10, [[resin, 1.8, 10], [dye, 14, 10]]);

    // On-hand stock is the sum of the movements.
    await db.query(
      `UPDATE public.materials m SET current_stock = s.total
       FROM (SELECT material_id, sum(quantity)::int AS total FROM public.stock_movements WHERE tenant_id = ANY($1) GROUP BY material_id) s
       WHERE s.material_id = m.id`,
      [[acmeId, betaId]],
    );
    await client.query('COMMIT');

    // --- report ---
    const tRow = await client!.query(`SELECT count(*) AS c FROM public.tenants`);
    const uRow = await client!.query(`SELECT count(*) AS c FROM public.users`);
    const mRow = await client!.query(`SELECT count(*) AS c FROM public.memberships`);
    const matRow = await client!.query(`SELECT count(*) AS c FROM public.materials`);
    const prodRow = await client!.query(`SELECT count(*) AS c FROM public.products`);
    const bomRow = await client!.query(`SELECT count(*) AS c FROM public.bom_items`);
    console.log(
      `Seed complete: ${tRow.rows[0].c} tenants, ${uRow.rows[0].c} users, ${mRow.rows[0].c} memberships, ` +
        `${matRow.rows[0].c} materials, ${prodRow.rows[0].c} products, ${bomRow.rows[0].c} bom_items. ` +
        `Dev password for all accounts: ${PASSWORD}`,
    );
  } catch (err) {
    await client?.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  });

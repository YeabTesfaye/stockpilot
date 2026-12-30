/**
 * The write paths, through the real API as the `app` role: signup, catalog,
 * orders, stock, transfers, and an alert that comes back from the background
 * worker. Needs a running server, Redis and `pnpm run worker`. It works in a
 * throwaway company and removes it at the end.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { adminPool } from '../isolation/fixtures';

const BASE = process.env['TEST_BASE_URL'] || 'http://localhost:3000';
const admin = adminPool();
const tag = `flow-${randomBytes(4).toString('hex')}`;
const email = `${tag}@isolation.test`;
let cookie = '';
let tenantId = '';
const ids: Record<string, string> = {};

async function call(method: string, path: string, body?: unknown, expected = 201) {
  const res = await fetch(BASE + path, {
    method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  assert.equal(res.status, expected, `${method} ${path}: ${text.slice(0, 200)}`);
  if (method === 'POST') cookie ||= (res.headers.get('set-cookie') ?? '').split(';')[0];
  return text ? JSON.parse(text) : null;
}
/** Create routes answer either with the row or with { material: row }. */
const idOf = (body: Record<string, unknown>) =>
  (body['id'] ?? (Object.values(body).find((v) => v && typeof v === 'object' && 'id' in v) as { id: string }).id) as string;

before(async () => {
  const session = await call('POST', '/api/auth/signup', { name: 'Flow Tester', email, password: `${tag}-password`, companyName: tag });
  tenantId = session.memberships[0].id;
});
after(async () => {
  await admin.query('DELETE FROM public.tenants WHERE id = $1', [tenantId]);
  await admin.query('DELETE FROM public.users WHERE email = $1', [email]);
  await admin.end();
});

test('signup creates an empty company with its owner', async () => {
  const me = await call('GET', '/api/auth/me', undefined, 200);
  assert.deepEqual(me.roleBindings, [{ role: 'OWNER', tenantId }]);
  const o = await call('GET', '/api/dashboard/overview', undefined, 200);
  assert.equal(o.materials.total, 0);
});

test('catalog: material, warehouses, product, BOM, machine, supplier', async () => {
  ids.material = idOf(await call('POST', '/api/materials', { name: 'Bolt', sku: 'BOLT', unit: 'pcs', minStock: 50 }));
  ids.one = idOf(await call('POST', '/api/warehouses', { name: 'One', code: 'W1' }));
  ids.two = idOf(await call('POST', '/api/warehouses', { name: 'Two', code: 'W2' }));
  ids.product = idOf(await call('POST', '/api/products', { name: 'Shelf', sku: 'SHELF' }));
  await call('POST', `/api/products/${ids.product}/bom/versions`, { action: 'create', items: [{ materialId: ids.material, quantityPerUnit: 4, unit: 'pcs' }] });
  ids.machine = idOf(await call('POST', '/api/machines', { name: 'Press', code: 'P1', capacityPerDay: 10 }));
  ids.supplier = idOf(await call('POST', '/api/suppliers', { name: 'Bolts Ltd', leadTimeDays: 3 }));
  await call('POST', `/api/suppliers/${ids.supplier}/materials`, { materialId: ids.material, unitPrice: 0.2, leadTimeDays: 3 });
});

test('stock: movement, replay, transfer, reservation, edit through the ledger', async () => {
  const purchase = { materialId: ids.material, warehouseId: ids.one, type: 'PURCHASE', quantity: 200, idempotencyKey: `${tag}-key` };
  const first = await call('POST', '/api/stock-movements', purchase);
  assert.equal(first.newStock, 200);
  assert.deepEqual(await call('POST', '/api/stock-movements', purchase), first);
  await call('POST', '/api/inventory/transfers', { materialId: ids.material, fromWarehouseId: ids.one, toWarehouseId: ids.two, quantity: 30 });
  await call('POST', '/api/inventory/transfers', { materialId: ids.material, fromWarehouseId: ids.one, toWarehouseId: ids.two, quantity: 500 }, 400);
  await call('POST', `/api/materials/${ids.material}/reserve`, { quantity: 20 });
  await call('POST', `/api/materials/${ids.material}/movements`, { type: 'SALE', quantity: -1000 }, 400);
  await call('PUT', `/api/materials/${ids.material}`, { currentStock: 190 }, 200);

  const { rows: [m] } = await admin.query('SELECT current_stock, reserved_qty FROM public.materials WHERE id = $1', [ids.material]);
  assert.deepEqual(m, { current_stock: 190, reserved_qty: 20 });
  const { rows: [ledger] } = await admin.query('SELECT sum(quantity)::int AS total FROM public.stock_movements WHERE material_id = $1', [ids.material]);
  assert.equal(ledger.total, 190, 'the ledger adds up to the stock on hand');
});

test('orders: sales order, requirements, production order, delete', async () => {
  const order = idOf(await call('POST', '/api/sales-orders', { customer: 'Library', items: [{ productId: ids.product, quantity: 50 }] }));
  const { requirements } = await call('GET', `/api/sales-orders/${order}/requirements`, undefined, 200);
  assert.equal(requirements[0].shortage, 50 * 4 - (190 - 20));
  const production = idOf(await call('POST', '/api/production-orders', { productId: ids.product, machineId: ids.machine, quantity: 5 }));
  await call('PATCH', `/api/production-orders/${production}`, { status: 'STARTED' }, 200);
  await call('DELETE', `/api/sales-orders/${order}`, undefined, 204);
  await call('DELETE', `/api/sales-orders/${order}`, undefined, 404);
});

test('the worker turns low stock into one alert, and it can be marked as read', async () => {
  await call('POST', `/api/materials/${ids.material}/movements`, { type: 'SALE', quantity: -150 });
  let alerts: Array<{ type: string }> = [];
  for (let i = 0; i < 40 && alerts.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 500));
    alerts = (await call('GET', '/api/notifications', undefined, 200)).notifications.filter((n: { type: string }) => n.type === 'low_stock');
  }
  assert.equal(alerts.length, 1, 'no alert after 20 seconds. Is the worker running?');
  await call('POST', '/api/notifications', { markAllRead: true }, 200);
  assert.equal((await call('GET', '/api/notifications', undefined, 200)).unreadCount, 0);
});

test('logout ends the session', async () => {
  await call('POST', '/api/auth/logout', {}, 204);
  await call('GET', '/api/auth/me', undefined, 401);
});

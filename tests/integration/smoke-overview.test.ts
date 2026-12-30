/**
 * Smoke test with the demo data: log in as Ada, open every page, and check the
 * API numbers behind them. Needs a seeded database and a running server
 * (TEST_BASE_URL, default http://localhost:3000).
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env['TEST_BASE_URL'] || 'http://localhost:3000';
const PASSWORD = 'stockpilot-seed';
let cookie = '';

async function login(email: string) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(res.status, 200, `login as ${email}`);
  return (res.headers.get('set-cookie') ?? '').split(';')[0];
}
const get = (path: string, as = cookie) => fetch(BASE + path, { headers: { cookie: as }, redirect: 'manual' });
async function json(path: string, as = cookie) {
  const res = await get(path, as);
  assert.equal(res.status, 200, `GET ${path}`);
  return res.json();
}
/** The API wraps lists in an object, for example { materials: [...] }. */
const list = (body: Record<string, unknown>) => (Array.isArray(body) ? body : Object.values(body).find(Array.isArray)) as Array<Record<string, unknown>>;

before(async () => { cookie = await login('ada@acme.test'); });

test('health and readiness', async () => {
  assert.equal((await get('/api/health')).status, 200);
  assert.equal((await get('/api/ready')).status, 200);
});

test('a wrong password and a missing session are refused', async () => {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'ada@acme.test', password: 'wrong' }),
  });
  assert.equal(res.status, 401);
  assert.equal((await get('/api/dashboard/overview', '')).status, 401);
  assert.equal((await get('/dashboard', '')).status, 307);
});

test('the overview has the demo numbers', async () => {
  const o = await json('/api/dashboard/overview');
  assert.equal(o.materials.total, 7);
  assert.equal(o.materials.outOfStock, 0);
  assert.equal(o.materials.belowReorder, 3);
  assert.equal(o.production.totalOrders, 5);
  assert.equal(o.production.late, 1);
  assert.equal(o.production.atRisk, 2);
  assert.equal(o.production.capacityPerDay, 350);
  assert.equal(o.sales.totalOrders, 3);
  assert.equal(o.purchasing.suppliers, 3);
  assert.ok(o.notifications.unread >= 2);
  for (const n of [o.production.scheduledQty, o.sales.openOrders, o.notifications.total]) {
    assert.equal(typeof n, 'number');
  }
});

test('the README numbers hold: 420 chairs, limited by backrests', async () => {
  const chair = list(await json('/api/products')).find((p) => p.sku === 'CHAIR-001')!;
  const result = await json(`/api/products/${chair.id}/max-buildable`);
  assert.equal(result.maxBuildable, 420);
  assert.deepEqual(result.rows.filter((r: { isConstraint: boolean }) => r.isConstraint).map((r: { materialSku: string }) => r.materialSku), ['BACK-001']);

  const order = list(await json('/api/sales-orders')).find((o) => o.customer === 'Harbor Coworking')!;
  const { requirements } = await json(`/api/sales-orders/${order.id}/requirements`);
  const short = requirements.filter((r: { shortage: number }) => r.shortage > 0);
  assert.deepEqual(short.map((r: { materialSku: string; shortage: number }) => [r.materialSku, r.shortage]), [['BACK-001', 80]]);
});

test('every main page opens as the app role', async () => {
  const id = async (path: string) => list(await json(path))[0].id;
  const [material, product, warehouse, supplier, machine, order] = await Promise.all(
    ['materials', 'products', 'warehouses', 'suppliers', 'machines', 'sales-orders'].map((x) => id(`/api/${x}`)));
  const pages = [
    '/dashboard', '/inventory/materials', `/inventory/materials/${material}`, `/inventory/materials/${material}/edit`,
    `/inventory/materials/${material}/history`, `/inventory/materials/${material}/reserve`, `/materials/${material}/reserve`,
    '/inventory/adjustments', '/inventory/transfers', '/products', `/products/${product}`, `/products/${product}/bom`,
    `/products/${product}/max-buildable`, '/warehouses', `/warehouses/${warehouse}`, '/purchasing/suppliers',
    `/purchasing/suppliers/${supplier}`, '/purchasing/recommendations', `/purchasing/recommendations/${material}/suppliers`,
    '/production/orders', '/production/schedule', '/production/machines', `/production/machines/${machine}`,
    '/sales-orders', `/sales-orders/${order}`, '/reports/forecast', '/reports/overview', '/notifications', '/audit-log', '/settings',
  ];
  for (const page of pages) {
    const res = await get(page);
    const html = await res.text();
    assert.equal(res.status, 200, page);
    assert.doesNotMatch(html, /Overview unavailable|Application error|Internal Server Error/, page);
  }
});

test('the APIs behind the pages return demo data', async () => {
  for (const path of [
    '/api/materials', '/api/products', '/api/warehouses', '/api/suppliers', '/api/machines', '/api/production-orders', '/api/sales-orders',
    '/api/stock-movements', '/api/notifications', '/api/planning/forecast', '/api/planning/production-schedule',
    '/api/planning/reorder-points', '/api/purchasing/recommendations',
  ]) {
    assert.ok(list(await json(path)).length > 0, `${path} is empty`);
  }
});

test('Beta sees its own data, and Sam does not carry the Acme role into Beta', async () => {
  const alan = await login('alan@beta.test');
  assert.deepEqual(list(await json('/api/materials', alan)).map((m) => m.sku).sort(), ['DYE-02', 'RESIN-01']);

  const katherine = await login('katherine@beta.test'); // viewer
  const res = await fetch(`${BASE}/api/materials`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: katherine }, body: JSON.stringify({ name: 'x', sku: 'x', unit: 'pcs' }),
  });
  assert.equal(res.status, 403);

  const sam = await json('/api/auth/me', await login('sam@example.test'));
  assert.equal(sam.memberships.length, 2);
  assert.deepEqual(sam.roleBindings.map((b: { tenantId: string }) => b.tenantId), [sam.memberships[0].id]);
});

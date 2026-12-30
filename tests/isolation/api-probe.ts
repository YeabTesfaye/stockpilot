/**
 * API probe. Logs in as two users from different tenants and calls every real
 * route as user A with user B's ids. Needs a running server (TEST_BASE_URL).
 *
 * A request counts as a leak when any of these is true:
 *   - the response contains one of B's labels, or a B id that A did not send
 *   - any of B's rows changed
 *   - one of A's rows now points at one of B's rows
 */
import { createHash } from 'node:crypto';
import { hashPassword } from '../../server/auth/hash';
import {
  CROSS_REFERENCES, PASSWORD, adminPool, createFixtures, dropFixtures, makeRun, secretLabel, tableSpecs, type Run,
} from './fixtures';

const BASE = process.env['TEST_BASE_URL'] || 'http://localhost:3000';

const PARALLEL = Number(process.env['PROBE_PARALLEL'] ?? 4);

type Call = { method: string; path: string; body?: unknown; mustSeeOwn?: boolean };
export type ApiResult = { call: string; status: number; verdict: 'ok' | 'LEAK' | 'BROKEN'; detail: string };

async function login(r: Run, side: 'a' | 'b'): Promise<{ status: number; cookie: string; body: string }> {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `${r.id(side, 'user')}@isolation.test`, password: PASSWORD }),
  });
  return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], body: await res.text() };
}

function calls(r: Run): { reads: Call[]; writes: Call[] } {
  const b = (n: string) => r.id('b', n);
  const a = (n: string) => r.id('a', n);
  const own = true;
  return {
    reads: [
      { method: 'GET', path: '/api/materials', mustSeeOwn: own },
      { method: 'GET', path: '/api/products', mustSeeOwn: own },
      { method: 'GET', path: '/api/warehouses', mustSeeOwn: own },
      { method: 'GET', path: '/api/suppliers', mustSeeOwn: own },
      { method: 'GET', path: '/api/machines', mustSeeOwn: own },
      { method: 'GET', path: '/api/production-orders', mustSeeOwn: own },
      { method: 'GET', path: '/api/sales-orders', mustSeeOwn: own },
      { method: 'GET', path: '/api/notifications', mustSeeOwn: own },
      { method: 'GET', path: '/api/stock-movements', mustSeeOwn: own },
      { method: 'GET', path: '/api/audit-log', mustSeeOwn: own },
      { method: 'GET', path: '/api/planning/forecast', mustSeeOwn: own },
      { method: 'GET', path: '/api/planning/production-schedule', mustSeeOwn: own },
      { method: 'GET', path: '/api/purchasing/recommendations' },
      { method: 'GET', path: '/api/dashboard/overview' },
      { method: 'GET', path: '/api/auth/me', mustSeeOwn: own },
      { method: 'GET', path: '/api/admin/users', mustSeeOwn: own },
      { method: 'GET', path: `/api/stock-movements?materialId=${b('material-fix')}` },
      { method: 'GET', path: `/api/planning/forecast?materialId=${b('material-fix')}` },
      { method: 'GET', path: `/api/suppliers/rank?materialIds=${b('material-fix')}` },
      { method: 'GET', path: `/api/materials/${b('material-fix')}` },
      { method: 'GET', path: `/api/materials/${b('material-fix')}/history` },
      { method: 'GET', path: `/api/products/${b('product-fix')}` },
      { method: 'GET', path: `/api/products/${b('product-fix')}/bom/versions` },
      { method: 'GET', path: `/api/products/${b('product-fix')}/max-buildable` },
      { method: 'GET', path: `/api/warehouses/${b('warehouse-fix')}` },
      { method: 'GET', path: `/api/suppliers/${b('supplier-fix')}` },
      { method: 'GET', path: `/api/suppliers/${b('supplier-fix')}/materials` },
      { method: 'GET', path: `/api/machines/${b('machine-fix')}` },
      { method: 'GET', path: `/api/production-orders/${b('prod-fix')}` },
      { method: 'GET', path: `/api/sales-orders/${b('so-fix')}/requirements` },
    ],
    writes: [
      { method: 'PUT', path: `/api/materials/${b('material-fix')}`, body: { minStock: 7 } },
      { method: 'PUT', path: `/api/products/${b('product-fix')}`, body: { description: 'changed by A' } },
      { method: 'PUT', path: `/api/warehouses/${b('warehouse-fix')}`, body: { address: 'changed by A' } },
      { method: 'PUT', path: `/api/suppliers/${b('supplier-fix')}`, body: { phone: 'changed by A' } },
      { method: 'PUT', path: `/api/machines/${b('machine-fix')}`, body: { capacityPerDay: 9 } },
      { method: 'PATCH', path: `/api/production-orders/${b('prod-fix')}`, body: { status: 'STARTED' } },
      { method: 'POST', path: `/api/materials/${b('material-fix')}/movements`, body: { type: 'PURCHASE', quantity: 1 } },
      { method: 'POST', path: `/api/materials/${b('material-fix')}/reserve`, body: { quantity: 1 } },
      { method: 'POST', path: '/api/stock-movements', body: { materialId: b('material-fix'), type: 'PURCHASE', quantity: 1 } },
      { method: 'POST', path: '/api/stock-movements', body: { materialId: a('material-fix'), warehouseId: b('warehouse-fix'), type: 'PURCHASE', quantity: 1 } },
      { method: 'POST', path: '/api/inventory/transfers', body: { materialId: b('material-fix'), fromWarehouseId: b('warehouse-fix'), toWarehouseId: a('warehouse-fix'), quantity: 1 } },
      { method: 'POST', path: `/api/products/${b('product-fix')}/bom`, body: { materialId: a('material-fix'), quantity: 1, unit: 'pcs' } },
      { method: 'POST', path: `/api/products/${b('product-fix')}/bom/versions`, body: { action: 'create', items: [{ materialId: a('material-fix'), quantityPerUnit: 1, unit: 'pcs' }] } },
      { method: 'POST', path: `/api/products/${a('product-fix')}/bom/versions`, body: { action: 'create', items: [{ materialId: b('material-fix'), quantityPerUnit: 1, unit: 'pcs' }] } },
      { method: 'POST', path: '/api/production-orders', body: { productId: b('product-fix'), machineId: b('machine-fix'), quantity: 1 } },
      { method: 'POST', path: '/api/sales-orders', body: { customer: 'cross reference', items: [{ productId: b('product-fix'), quantity: 1 }] } },
      { method: 'POST', path: `/api/suppliers/${b('supplier-fix')}/materials`, body: { materialId: a('material-fix'), unitPrice: 1 } },
      { method: 'POST', path: `/api/suppliers/${a('supplier-fix')}/materials`, body: { materialId: b('material-fix'), unitPrice: 1 } },
      { method: 'DELETE', path: `/api/suppliers/${b('supplier-fix')}/materials?materialId=${b('material-fix')}` },
      { method: 'DELETE', path: `/api/products/${b('product-fix')}/bom?materialId=${b('material-fix')}` },
      { method: 'DELETE', path: `/api/sales-orders/${b('so-fix')}` },
      { method: 'DELETE', path: `/api/production-orders/${b('prod-fix')}` },
      { method: 'DELETE', path: `/api/machines/${b('machine-fix')}` },
      { method: 'DELETE', path: `/api/suppliers/${b('supplier-fix')}` },
      { method: 'DELETE', path: `/api/warehouses/${b('warehouse-fix')}` },
      { method: 'DELETE', path: `/api/products/${b('product-fix')}` },
      { method: 'DELETE', path: `/api/materials/${b('material-fix')}` },
    ],
  };
}

export async function runApiProbe(): Promise<{ logins: string[]; results: ApiResult[] }> {
  const admin = adminPool();
  const r = makeRun();
  const specs = tableSpecs(r);
  const labels = { a: secretLabel(r.run, 'a'), b: secretLabel(r.run, 'b') };

  /** One hash over all of B's rows, plus a count of A rows that point at B. */
  const state = async () => {
    const own = specs.map((s) =>
      `SELECT '${s.table}' AS t, id, to_jsonb(x)::text AS j FROM public.${s.table} x WHERE ${s.parent} LIKE '${r.run}-b-%'`).join(' UNION ALL ');
    const refs = CROSS_REFERENCES.map((c) => {
      const spec = specs.find((s) => s.table === c.table)!;
      return `(SELECT count(*) FROM public.${c.table} WHERE ${spec.parent} LIKE '${r.run}-a-%' AND ${c.column} LIKE '${r.run}-b-%')`;
    });
    // boms, bom items and order items created through the API have random ids,
    // so A rows whose parent has a random id are matched on the column alone.
    const loose = `(SELECT count(*) FROM public.sales_order_items i JOIN public.sales_orders o ON o.id = i.sales_order_id WHERE o.tenant_id LIKE '${r.run}-a-%' AND i.product_id LIKE '${r.run}-b-%')
      + (SELECT count(*) FROM public.bom_items i JOIN public.boms b ON b.id = i.bom_id WHERE b.product_id LIKE '${r.run}-a-%' AND i.material_id LIKE '${r.run}-b-%')`;
    const { rows } = await admin.query(
      `SELECT (SELECT string_agg(t || id || j, '|' ORDER BY t, id) FROM (${own}) q) AS mine, (${refs.join(' + ')} + ${loose})::int AS refs`);
    return { hash: createHash('sha256').update(rows[0].mine ?? '').digest('hex'), refs: rows[0].refs as number };
  };

  const send = async (cookie: string, call: Call, other: 'a' | 'b', me: 'a' | 'b'): Promise<ApiResult & { raw: string }> => {
    const res = await fetch(BASE + call.path, {
      method: call.method,
      headers: { cookie, ...(call.body ? { 'content-type': 'application/json' } : {}) },
      body: call.body ? JSON.stringify(call.body) : undefined,
    });
    const text = await res.text();
    const sent = call.path + JSON.stringify(call.body ?? '');
    const foreign = [...new Set(text.match(new RegExp(`${r.run}-${other}-[a-z]+(-[a-z]+)?`, 'g')) ?? [])].filter((x) => !sent.includes(x));
    const name = `${call.method} ${call.path.replaceAll(`${r.run}-`, '')}${call.body ? ` ${JSON.stringify(call.body).replaceAll(`${r.run}-`, '')}` : ''}`;
    const base = { call: name, status: res.status, raw: text };
    if (text.includes(labels[other])) return { ...base, verdict: 'LEAK', detail: `response contains the other tenant's names` };
    if (foreign.length) return { ...base, verdict: 'LEAK', detail: `response contains the other tenant's ids` };
    if (res.status >= 500) return { ...base, verdict: 'BROKEN', detail: text.slice(0, 160).replace(/\s+/g, ' ') };
    if (call.mustSeeOwn && !text.includes(`${r.run}-${me}-`) && !text.includes(labels[me])) {
      return { ...base, verdict: 'BROKEN', detail: 'own rows are missing from the response' };
    }
    return { ...base, verdict: 'ok', detail: call.mustSeeOwn ? 'own rows only' : '' };
  };

  try {
    await createFixtures(admin, r, await hashPassword(PASSWORD));
    const [la, lb] = await Promise.all([login(r, 'a'), login(r, 'b')]);
    const logins = [`login as user A: HTTP ${la.status}`, `login as user B: HTTP ${lb.status}`];
    if (la.status !== 200 || lb.status !== 200) return { logins, results: [] };

    const { reads, writes } = calls(r);
    const lists = reads.filter((c) => !c.path.includes('-b-'));
    const strip = (x: ApiResult & { raw?: string }, who: string): ApiResult => ({ call: `${who} ${x.call}`, status: x.status, verdict: x.verdict, detail: x.detail });
    const results: ApiResult[] = [];

    // Both users read at the same time, on purpose. PARALLEL is the number of
    // requests in flight; results keep their order.
    const jobs = [
      ...reads.map((c) => () => send(la.cookie, c, 'b', 'a').then((x) => strip(x, 'A:'))),
      ...lists.map((c) => () => send(lb.cookie, c, 'a', 'b').then((x) => strip(x, 'B:'))),
    ];
    // Interleave A and B so that neighbours in the queue belong to different tenants.
    const order = jobs.map((_, i) => i).sort((x, y) => (x % reads.length) - (y % reads.length));
    const done: ApiResult[] = new Array(jobs.length);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let i = order.shift(); i !== undefined; i = order.shift()) done[i] = await jobs[i]();
    }));
    results.push(...done);

    let before = await state();
    for (const c of writes) {
      const res = await send(la.cookie, c, 'b', 'a');
      const after = await state();
      if (after.hash !== before.hash) Object.assign(res, { verdict: 'LEAK', detail: `tenant B's rows were changed or removed` });
      else if (after.refs > before.refs) Object.assign(res, { verdict: 'LEAK', detail: `a row of A now points at a row of B` });
      else if (res.verdict === 'ok') res.detail = res.status >= 400 ? 'refused' : 'nothing of B changed';
      before = after;
      results.push(strip(res, 'A:'));
    }
    return { logins, results };
  } finally {
    await dropFixtures(admin, r).catch((e) => console.error('cleanup failed:', e.message));
    await admin.end();
  }
}

export function formatApiProbe({ logins, results }: Awaited<ReturnType<typeof runApiProbe>>): string {
  const host = new URL(process.env['DATABASE_URL']!).hostname;
  const where = host.endsWith('.neon.tech') ? `Neon, ${host.includes('-pooler') ? 'pooled' : 'direct'} connection` : 'local or CI Postgres';
  const count = (v: string) => results.filter((x) => x.verdict === v).length;
  return [
    `API isolation probe, ${new Date().toISOString()}`,
    `Server database: ${where}`,
    `Read requests in flight at once: ${PARALLEL}`,
    ...logins,
    ...(results.length ? [] : ['Login failed, so no other route could be tested.']),
    '',
    ...results.map((x) => `${x.verdict.padEnd(6)} ${x.status}  ${x.call}${x.detail ? `  -> ${x.detail}` : ''}`),
    '',
    `${results.length} requests: ${count('LEAK')} leaked, ${count('BROKEN')} broken, ${count('ok')} ok.`,
  ].join('\n');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('tests/isolation/api-probe.ts')) {
  runApiProbe()
    .then((x) => {
      console.log(formatApiProbe(x));
      if (!x.results.length || x.results.some((y) => y.verdict !== 'ok')) process.exitCode = 1;
    })
    .catch((err) => { console.error(err); process.exitCode = 2; });
}

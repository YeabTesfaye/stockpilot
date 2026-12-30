/** The max-buildable rule the app uses (no database). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maxBuildableFrom } from '../../server/mrp/maxBuildable';

const stock = (...rows: Array<[id: string, sku: string, qty: number]>) =>
  new Map(rows.map(([id, sku, qty]) => [id, { name: sku, sku, stock: qty }]));
const line = (materialId: string, quantityPerUnit: number) => ({ materialId, quantityPerUnit, unit: 'pcs' });
const constraints = (r: ReturnType<typeof maxBuildableFrom>) => r.rows.filter((x) => x.isConstraint).map((x) => x.materialSku);

test('returns Infinity for a product with no BOM', () => {
  assert.equal(maxBuildableFrom([], new Map()).maxBuildable, Infinity);
});

test('finds the binding constraint (420 for the seeded chair, limited by backrests)', () => {
  const result = maxBuildableFrom(
    [line('seat', 1), line('back', 1), line('wheels', 5), line('cylinder', 1), line('screws', 8), line('arm', 1)],
    stock(['seat', 'SEAT-001', 2500], ['back', 'BACK-001', 420], ['wheels', 'WHL-001', 3000],
      ['cylinder', 'CYL-001', 5000], ['screws', 'SCR-M6', 50000], ['arm', 'ARM-001', 600]),
  );
  assert.equal(result.maxBuildable, 420);
  assert.deepEqual(constraints(result), ['BACK-001']);
});

test('rounds down when stock does not divide evenly', () => {
  assert.equal(maxBuildableFrom([line('a', 4)], stock(['a', 'A-001', 11])).maxBuildable, 2);
});

test('handles zero-quantity BOM lines', () => {
  assert.equal(maxBuildableFrom([line('a', 0)], stock(['a', 'A-001', 100])).maxBuildable, 0);
});

test('treats unknown materials as 0 stock', () => {
  assert.equal(maxBuildableFrom([line('missing', 1)], new Map()).maxBuildable, 0);
});

test('never goes below zero when more is reserved than on hand', () => {
  assert.equal(maxBuildableFrom([line('a', 1)], stock(['a', 'A-001', -5])).maxBuildable, 0);
});

test('marks every constraint when they tie', () => {
  const result = maxBuildableFrom([line('a', 1), line('b', 1)], stock(['a', 'A-001', 100], ['b', 'B-001', 100]));
  assert.equal(result.maxBuildable, 100);
  assert.deepEqual(constraints(result), ['A-001', 'B-001']);
});

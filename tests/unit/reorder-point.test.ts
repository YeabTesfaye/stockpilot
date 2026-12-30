/** The reorder rule the app uses (no database). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { belowReorderPoint } from '../../server/planning/belowReorderPoint';

const mat = (id: string, minStock: number, currentStock: number, reservedQty = 0) =>
  ({ id, name: id, sku: `${id}-001`, unit: 'pcs', minStock, currentStock, reservedQty });

test('flags a material below its reorder point', () => {
  const result = belowReorderPoint([mat('A', 10, 8)]);
  assert.equal(result.length, 1);
  assert.equal(result[0].shortage, 3); // 10 - 8 + 1
});

test('flags a material exactly at its reorder point', () => {
  assert.equal(belowReorderPoint([mat('A', 10, 10)]).length, 1);
});

test('does not flag a material above its reorder point', () => {
  assert.equal(belowReorderPoint([mat('A', 10, 15)]).length, 0);
});

test('accounts for reserved quantity', () => {
  const result = belowReorderPoint([mat('A', 10, 20, 12)]);
  assert.equal(result.length, 1);
  assert.equal(result[0].available, 8);
});

test('ignores materials with minStock = 0', () => {
  assert.equal(belowReorderPoint([mat('A', 0, 0)]).length, 0);
});

test('sorts by urgency, lowest available first', () => {
  assert.deepEqual(belowReorderPoint([mat('A', 10, 9), mat('B', 10, 5)]).map((m) => m.id), ['B', 'A']);
});

test('returns an empty array for no materials', () => {
  assert.deepEqual(belowReorderPoint([]), []);
});

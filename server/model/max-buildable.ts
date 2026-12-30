import { db } from '../db';
import { maxBuildableFrom, type MaxBuildableRow } from '../mrp/maxBuildable';

export type { MaxBuildableRow };

export type MaxBuildableResult = {
  productId: string;
  productName: string;
  maxBuildable: number;
  rows: MaxBuildableRow[];
};

/**
 * Compute the maximum number of product units that can be manufactured right
 * now given each material's current available stock.
 *
 * For each BOM line we compute floor(availableStock / quantityPerUnit). The
 * product is limited by the smallest of those ratios — the binding constraint.
 *
 * Notes
 *  - `availableStock` is on-hand minus reserved, so stock that is already
 *    promised to an order is not counted twice.
 *  - If a product has no BOM the answer is +∞ in theory; in practice we
 *    return `Infinity` so callers can decide how to present it.
 *  - Lines whose quantityPerUnit is 0 are skipped (they don't consume stock).
 */
export async function computeMaxBuildable(
  productId: string,
  productName: string,
): Promise<MaxBuildableResult> {
  // 1. Pull the current BOM with material names + quantities
  const bomRows = await db.orm.public.Bom
    .select('id', 'productId', 'version')
    .where((b) => b.productId.eq(productId))
    .all();
  const latest = bomRows.sort((a, b) => b.version - a.version)[0];
  if (!latest) {
    return { productId, productName, maxBuildable: Infinity, rows: [] };
  }

  const items = await db.orm.public.BomItem
    .select('materialId', 'quantityPerUnit', 'unit')
    .where((i) => i.bomId.eq(latest.id))
    .all();

  if (items.length === 0) {
    return { productId, productName, maxBuildable: Infinity, rows: [] };
  }

  const stockRows = await db.orm.public.Material
    .select('id', 'name', 'sku', 'currentStock', 'reservedQty')
    .where((m) => m.id.in(items.map((i) => i.materialId)))
    .all();
  const stockById = new Map(
    stockRows.map((r) => [r.id, { name: r.name, sku: r.sku, stock: r.currentStock - r.reservedQty }]),
  );

  return { productId, productName, ...maxBuildableFrom(items, stockById) };
}

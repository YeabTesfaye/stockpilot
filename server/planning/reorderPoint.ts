import { db } from '../db';
import { belowReorderPoint } from './belowReorderPoint';

/**
 * A material is below its reorder point when available stock (currentStock
 * minus reservedQty) falls at or below the minStock threshold.
 *
 * Returns materials that need replenishment, sorted by urgency (lowest
 * available first).
 */
export async function getMaterialsBelowReorderPoint(tenantId: string) {
  const rows = await db.orm.public.Material
    .select('id', 'name', 'sku', 'unit', 'minStock', 'currentStock', 'reservedQty')
    .all();

  return belowReorderPoint(rows);
}

/**
 * Refresh the reorder point status for all materials. Used by the
 * background job processor (jobs/processors/reorderPointRefresh.ts).
 *
 * Returns a summary: total materials, count below reorder point,
 * and the most critical materials.
 */
export async function refreshReorderPointStatus(tenantId: string) {
  const below = await getMaterialsBelowReorderPoint(tenantId);
  const { total } = await db.orm.public.Material.aggregate((a) => ({ total: a.count() }));

  return {
    totalMaterials: Number(total),
    belowReorderCount: below.length,
    criticalMaterials: below.slice(0, 5),
    refreshedAt: new Date().toISOString(),
  };
}

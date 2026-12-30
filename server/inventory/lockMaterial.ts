import { db } from '../db';
import { requireTenant } from '../tenancy/getCurrentTenant';

/**
 * Locks one material row until the surrounding `withTenant` transaction ends
 * and returns its stock counters. A second request for the same material waits
 * here, then reads the values the first one committed.
 */
export async function lockMaterial(
  materialId: string,
): Promise<{ id: string; currentStock: number; reservedQty: number } | undefined> {
  requireTenant();
  const plan = db.raw
    .sql`SELECT id, current_stock, reserved_qty FROM public.materials WHERE id = ${materialId} FOR NO KEY UPDATE`
    .returnsRow({ id: 'pg/text@1', current_stock: 'pg/int4@1', reserved_qty: 'pg/int4@1' })
    .build();
  const [row] = await db.query<{ id: string; current_stock: number; reserved_qty: number }>(plan);
  return row && { id: row.id, currentStock: row.current_stock, reservedQty: row.reserved_qty };
}

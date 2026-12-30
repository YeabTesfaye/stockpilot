export type StockLevel = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  minStock: number;
  currentStock: number;
  reservedQty: number;
};

export type MaterialToReorder = StockLevel & { available: number; shortage: number };

/**
 * Materials whose available stock (on hand minus reserved) is at or below their
 * reorder point, most urgent first. A minStock of 0 means "no reorder point".
 */
export function belowReorderPoint(materials: readonly StockLevel[]): MaterialToReorder[] {
  return materials
    .map((m) => ({ ...m, available: m.currentStock - m.reservedQty }))
    .filter((m) => m.minStock > 0 && m.available <= m.minStock)
    .map((m) => ({ ...m, shortage: m.minStock - m.available + 1 })) // +1 to get back above the point
    .sort((a, b) => a.available - b.available);
}

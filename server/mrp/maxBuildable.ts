export type MaxBuildableRow = {
  materialId: string;
  materialName: string;
  materialSku: string;
  unit: string;
  quantityPerUnit: number;
  availableStock: number;
  buildableFromMaterial: number;
  isConstraint: boolean;
};

type BomLine = { materialId: string; quantityPerUnit: number; unit: string };
type Stock = { name: string; sku: string; stock: number };

/**
 * How many units the available stock allows: the smallest
 * floor(available / quantityPerUnit) over all BOM lines. No database access, so
 * it can be tested on its own. An empty BOM has no limit.
 */
export function maxBuildableFrom(
  items: readonly BomLine[],
  stockById: ReadonlyMap<string, Stock>,
): { maxBuildable: number; rows: MaxBuildableRow[] } {
  const rows = items.map((item) => {
    const s = stockById.get(item.materialId);
    const available = s?.stock ?? 0;
    const qty = item.quantityPerUnit;
    return {
      materialId: item.materialId,
      materialName: s?.name ?? 'Unknown material',
      materialSku: s?.sku ?? '',
      unit: item.unit,
      quantityPerUnit: qty,
      availableStock: available,
      buildableFromMaterial: qty > 0 ? Math.max(0, Math.floor(available / qty)) : 0,
      isConstraint: false,
    };
  });
  const maxBuildable = Math.min(Infinity, ...rows.map((r) => r.buildableFromMaterial));
  for (const r of rows) r.isConstraint = r.buildableFromMaterial === maxBuildable;
  return { maxBuildable, rows };
}

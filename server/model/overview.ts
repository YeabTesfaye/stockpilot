import { db } from '../db';

export type Overview = Awaited<ReturnType<typeof getOverview>>;

/** The numbers on the dashboard. Must run inside `withTenant`. */
export async function getOverview(userId: string) {
  // Materials: count below reorder point and out of stock
  const allMaterials = await db.orm.public.Material
    .select('id', 'name', 'sku', 'minStock', 'currentStock', 'reservedQty')
    .all();

  let outOfStockCount = 0;
  let belowReorderCount = 0;
  const totalMaterials = allMaterials.length;

  for (const m of allMaterials) {
    const available = m.currentStock - m.reservedQty;
    if (available <= 0) outOfStockCount++;
    else if (m.minStock > 0 && available <= m.minStock) belowReorderCount++;
  }

  // An open production order is at risk when it is past its scheduled date or
  // when a material on its bill of materials is short.
  const now = new Date();
  const orders = await db.orm.public.ProductionOrder
    .select('id', 'productId', 'machineId', 'quantity', 'status', 'scheduledDate')
    .all();
  const open = orders.filter((o) => o.status === 'SCHEDULED' || o.status === 'STARTED');
  const products = await db.orm.public.Product.select('id', 'currentBomId').all();
  const bomItems = await db.orm.public.BomItem.select('bomId', 'materialId', 'quantityPerUnit').all();
  const bomByProduct = new Map(products.map((p) => [p.id, p.currentBomId]));
  const availableById = new Map(allMaterials.map((m) => [m.id, m.currentStock - m.reservedQty]));
  const isShort = (o: (typeof orders)[number]) => bomItems.some((i) =>
    i.bomId === bomByProduct.get(o.productId)
    && Math.ceil(o.quantity * i.quantityPerUnit) > (availableById.get(i.materialId) ?? 0));
  const isLate = (o: (typeof orders)[number]) => o.scheduledDate !== null && new Date(o.scheduledDate) < now;
  const lateCount = open.filter(isLate).length;
  const atRiskCount = open.filter((o) => isLate(o) || isShort(o)).length;

  // Production capacity: sum of active machine capacity per day
  const machines = await db.orm.public.Machine
    .select('capacityPerDay', 'isActive')
    .all();

  let totalCapacity = 0;
  for (const m of machines) {
    if (m.isActive) totalCapacity += m.capacityPerDay;
  }

  const scheduledQty = open.reduce((sum, o) => sum + o.quantity, 0);

  // Sales orders
  const salesOrders = await db.orm.public.SalesOrder
    .select('id', 'status', 'createdAt')
    .all();

  const openSalesOrders = salesOrders.filter(o => o.status === 'DRAFT' || o.status === 'CONFIRMED').length;
  const totalSalesOrders = salesOrders.length;

  // Suppliers
  const suppliers = await db.orm.public.Supplier
    .select('id')
    .all();

  // Notifications for this user
  const notifications = await db.orm.public.Notification
    .select('id', 'read')
    .where((n) => n.userId.eq(userId))
    .all();

  const unreadCount = notifications.filter(n => !n.read).length;

  return {
    materials: {
      total: totalMaterials,
      outOfStock: outOfStockCount,
      belowReorder: belowReorderCount,
    },
    production: {
      totalOrders: orders.length,
      atRisk: atRiskCount,
      late: lateCount,
      capacityPerDay: totalCapacity,
      scheduledQty,
    },
    sales: {
      totalOrders: totalSalesOrders,
      openOrders: openSalesOrders,
    },
    purchasing: {
      suppliers: suppliers.length,
    },
    notifications: {
      unread: unreadCount,
      total: notifications.length,
    },
  };
}

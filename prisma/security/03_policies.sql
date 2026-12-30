-- Row-level security for every tenant table. Safe to run any number of times.
--
-- ENABLE turns policies on. FORCE applies them to the table owner too (but not
-- to a superuser or a BYPASSRLS role, which is why the app must be neither).
-- Each table has one policy FOR ALL: USING decides which existing rows can be
-- read, updated or deleted, and WITH CHECK decides which rows may be written.
--
-- Foreign keys ignore row-level security, so WITH CHECK also makes sure that
-- every row a new row points at belongs to the same tenant.

-- Remove whatever policies exist first, including ones from the old
-- policies.sql. Policies are combined with OR, so a leftover could widen access.
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
  END LOOP;
END
$$;

-- A tenant can see itself. Signup sets the new id before inserting the row.
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tenants FOR ALL
  USING (id = public.current_tenant_id())
  WITH CHECK (id = public.current_tenant_id());

-- ---------------------------------------------------------------------------
-- Tables with a tenant_id column
-- ---------------------------------------------------------------------------

ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.memberships FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.materials FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.materials FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.products FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (
    tenant_id = public.current_tenant_id()
    AND (current_bom_id IS NULL OR public.bom_belongs_to_product(current_bom_id, id))
  );

ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.warehouses FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.suppliers FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.machines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.machines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.machines FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_orders FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.production_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.production_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.production_orders FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (
    tenant_id = public.current_tenant_id()
    AND EXISTS (SELECT 1 FROM public.products r WHERE r.id = product_id AND r.tenant_id = public.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.machines r WHERE r.id = machine_id AND r.tenant_id = public.current_tenant_id())
  );

ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.purchase_orders FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (
    tenant_id = public.current_tenant_id()
    AND EXISTS (SELECT 1 FROM public.suppliers r WHERE r.id = supplier_id AND r.tenant_id = public.current_tenant_id())
  );

ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.stock_movements FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (
    tenant_id = public.current_tenant_id()
    AND EXISTS (SELECT 1 FROM public.materials r WHERE r.id = material_id AND r.tenant_id = public.current_tenant_id())
    AND (warehouse_id IS NULL OR EXISTS (SELECT 1 FROM public.warehouses r WHERE r.id = warehouse_id AND r.tenant_id = public.current_tenant_id()))
  );

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.notifications FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.audit_logs FOR ALL
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());

-- ---------------------------------------------------------------------------
-- Child tables: the parent row decides
-- ---------------------------------------------------------------------------

ALTER TABLE public.boms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.boms FOR ALL
  USING (EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND p.tenant_id = public.current_tenant_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND p.tenant_id = public.current_tenant_id()));

ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bom_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.bom_items FOR ALL
  USING (EXISTS (SELECT 1 FROM public.boms b JOIN public.products p ON p.id = b.product_id WHERE b.id = bom_id AND p.tenant_id = public.current_tenant_id()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.boms b JOIN public.products p ON p.id = b.product_id WHERE b.id = bom_id AND p.tenant_id = public.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.materials r WHERE r.id = material_id AND r.tenant_id = public.current_tenant_id())
  );

ALTER TABLE public.sales_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_order_items FOR ALL
  USING (EXISTS (SELECT 1 FROM public.sales_orders p WHERE p.id = sales_order_id AND p.tenant_id = public.current_tenant_id()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.sales_orders p WHERE p.id = sales_order_id AND p.tenant_id = public.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.products r WHERE r.id = product_id AND r.tenant_id = public.current_tenant_id())
  );

ALTER TABLE public.supplier_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_materials FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.supplier_materials FOR ALL
  USING (EXISTS (SELECT 1 FROM public.suppliers p WHERE p.id = supplier_id AND p.tenant_id = public.current_tenant_id()))
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.suppliers p WHERE p.id = supplier_id AND p.tenant_id = public.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.materials r WHERE r.id = material_id AND r.tenant_id = public.current_tenant_id())
  );

-- This one has tenant_id and a parent. Both must agree.
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.purchase_order_items FOR ALL
  USING (tenant_id = public.current_tenant_id() AND EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.id = purchase_order_id AND p.tenant_id = public.current_tenant_id()))
  WITH CHECK (
    tenant_id = public.current_tenant_id() AND EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.id = purchase_order_id AND p.tenant_id = public.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.materials r WHERE r.id = material_id AND r.tenant_id = public.current_tenant_id())
  );

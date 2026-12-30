-- Role and grants for the application. Safe to run any number of times.
-- There is no password here: `pnpm db:app-role` sets it, outside migrations.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
    CREATE ROLE app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = 'app'::regrole) THEN
    RAISE EXCEPTION 'role app has more rights than it should; remove them before migrating';
  END IF;
END
$$;

-- Start from nothing, then grant only what the code uses. A new table has no
-- grants until it is added here, so forgetting one fails closed.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, app;
REVOKE ALL ON SCHEMA public FROM app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app;

-- Login data. These two tables are global, not tenant-owned.
GRANT SELECT, INSERT ON public.users TO app;
GRANT SELECT, INSERT ON public.sessions TO app;
GRANT UPDATE (revoked_at) ON public.sessions TO app;

-- Created at signup, never changed by the app afterwards.
GRANT SELECT, INSERT ON public.tenants, public.memberships TO app;

-- Ordinary tenant data.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.materials, public.products, public.warehouses, public.suppliers,
  public.machines, public.production_orders
TO app;
GRANT SELECT, INSERT, DELETE ON
  public.bom_items, public.sales_orders, public.sales_order_items, public.supplier_materials
TO app;
GRANT SELECT, INSERT ON public.boms TO app;
GRANT SELECT, INSERT ON public.notifications TO app;
GRANT UPDATE (read) ON public.notifications TO app;

-- Append-only: the app cannot rewrite the ledger or the audit log.
GRANT SELECT, INSERT ON public.stock_movements, public.audit_logs TO app;

-- purchase_orders and purchase_order_items have no feature behind them yet, so
-- app gets no access. Their policies are already in place in 03_policies.sql.

-- No access to any other schema, such as Prisma's own bookkeeping.
DO $$
DECLARE s record;
BEGIN
  FOR s IN SELECT nspname FROM pg_namespace
           WHERE nspname NOT LIKE 'pg\_%' AND nspname NOT IN ('information_schema', 'public')
             AND has_schema_privilege('app', oid, 'USAGE') LOOP
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM app', s.nspname);
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM app', s.nspname);
  END LOOP;
END
$$;

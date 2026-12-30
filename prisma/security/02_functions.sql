-- Functions used by the policies and by login. Safe to run any number of times.

-- The tenant of the current transaction, or NULL when none is set. After a
-- transaction-local setting ends, Postgres leaves '' behind on a reused
-- connection, so '' is treated as "no tenant" as well.
CREATE OR REPLACE FUNCTION public.current_tenant_id() RETURNS text
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.current_tenant_id', true), '') $$;

-- products.current_bom_id must be a BOM of the same product. This is PL/pgSQL
-- on purpose: the boms policy reads products, so a plain subquery in the
-- products policy would be rejected as infinite recursion. It runs with the
-- caller's rights, so row-level security still applies inside it.
CREATE OR REPLACE FUNCTION public.bom_belongs_to_product(p_bom_id text, p_product_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.boms b WHERE b.id = p_bom_id AND b.product_id = p_product_id);
END
$$;

-- Login has to find a user's tenants before any tenant is set, which row-level
-- security correctly refuses. This function is the one exception. It returns
-- only tenant id, tenant name and role, and only for the user id it is given.
-- The owner must be able to bypass RLS (neondb_owner can; so can the CI
-- superuser). If it cannot, this returns no rows and login fails closed.
DROP FUNCTION IF EXISTS public.get_user_role_bindings(text);
CREATE FUNCTION public.get_user_role_bindings(p_user_id text)
RETURNS TABLE (tenant_id text, tenant_name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.tenant_id, t.name, m.role
  FROM public.memberships m
  JOIN public.tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id
  ORDER BY m.created_at, t.name, m.tenant_id
$$;

REVOKE ALL ON FUNCTION public.current_tenant_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bom_belongs_to_product(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_user_role_bindings(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_tenant_id() TO app;
GRANT EXECUTE ON FUNCTION public.bom_belongs_to_product(text, text) TO app;
GRANT EXECUTE ON FUNCTION public.get_user_role_bindings(text) TO app;

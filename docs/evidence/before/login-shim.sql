-- NOT part of the repo. Login could not work without these two objects, which
-- the original code expects but nothing creates. They are added by hand, as the
-- comment in the old policies.sql describes them, only so that the "before" run
-- can get past login and reach the other routes.
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS role_bindings jsonb;
CREATE OR REPLACE FUNCTION public.get_user_role_bindings(p_user_id text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('role', role, 'tenantId', tenant_id)), '[]'::jsonb)
  FROM public.memberships WHERE user_id = p_user_id
$$;

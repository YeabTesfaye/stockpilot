-- Grants used for the "before" run only. The repo had no grants at all, so this
-- is the least that lets the original code run as a plain role: ordinary table
-- access, no ownership, no superuser, no BYPASSRLS.
GRANT USAGE ON SCHEMA public TO app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app;
GRANT USAGE ON SCHEMA prisma_contract TO app;
GRANT SELECT ON ALL TABLES IN SCHEMA prisma_contract TO app;

-- The system-principal mapping is private and has no direct client-role grants.
-- Keep access closed to API roles. Internal SECURITY DEFINER routines owned by
-- postgres retain the privileged access required for system-principal resolution.
-- No client policies are intentionally defined for this private table.
ALTER TABLE private.agent_system_principals ENABLE ROW LEVEL SECURITY;

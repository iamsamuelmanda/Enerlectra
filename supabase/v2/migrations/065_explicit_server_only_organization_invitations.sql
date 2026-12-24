-- The browser must not read invitation tokens or mutate invitation state.
-- Invitation creation and acceptance run only through trusted server RPCs.
-- Restrictive deny policy preserves this boundary if permissive policies are
-- introduced later; service_role bypasses RLS for the trusted API.
create policy organization_invitations_server_only
on public.organization_invitations
as restrictive
for all
to anon, authenticated
using (false)
with check (false);

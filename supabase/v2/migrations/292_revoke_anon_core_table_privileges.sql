-- 292: a visitor who is not signed in holds no permissions on the first eight tables.
-- They were created before anonymous access was revoked table by table (152 did the same for parties), so a
-- database built from these files still carried Supabase's broad default grants. Row-level security already
-- refused every row, and production was tightened by hand; this records it, and changes nothing there.
revoke all privileges on table
  public.customers, public.sites, public.assets, public.observations,
  public.events, public.situations, public.situation_event_links, public.situation_history
from anon, public;

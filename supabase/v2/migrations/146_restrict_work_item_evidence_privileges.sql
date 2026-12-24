-- 146: remove inherited broad table privileges from append-only completion evidence.
-- Reads remain tenant-scoped through the work.read RLS policy; only the
-- trusted runtime may append evidence. No client role may mutate or truncate it.
revoke all on public.work_item_evidence from public, anon, authenticated, service_role;
grant select on public.work_item_evidence to authenticated;
grant select, insert on public.work_item_evidence to service_role;

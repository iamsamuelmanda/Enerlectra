-- 116: add supporting indexes for tenant-scoped Ellie notification foreign keys.
-- These indexes support source-event lookups and actor membership cleanup/joins.

create index if not exists organization_notifications_org_source_event_idx
  on public.organization_notifications (organization_id, source_event_id)
  where source_event_id is not null;

create index if not exists organization_notification_reads_org_actor_idx
  on public.organization_notification_reads (organization_id, actor_id);

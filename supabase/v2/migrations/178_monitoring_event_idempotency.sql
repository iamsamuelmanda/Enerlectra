-- Add provider event identity without rewriting the original capability table migration.
alter table public.monitoring_alerts
 add column if not exists source_event_id text;

-- Existing manually-created alerts have no provider event identity; only enforce
-- uniqueness for ingested events that supply one.
create unique index if not exists monitoring_alerts_source_event_unique
 on public.monitoring_alerts (organization_id, source_key, source_event_id);

alter table public.monitoring_alerts
 add constraint monitoring_alerts_source_event_id_nonempty
 check (source_event_id is null or length(btrim(source_event_id)) between 1 and 200);

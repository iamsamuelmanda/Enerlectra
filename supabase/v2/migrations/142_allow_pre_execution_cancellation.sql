-- 142: allow cancellation before execution without fabricating a start time.
-- A cancellation is a terminal decision, not evidence that execution began.

alter table public.actions
  drop constraint if exists actions_lifecycle_timestamps_ck;
alter table public.actions
  add constraint actions_lifecycle_timestamps_ck check (
    (started_at is null or authorized_at is not null)
    and (completed_at is null or status in ('SUCCEEDED','FAILED','CANCELLED'))
    and (completed_at is null or started_at is not null or status='CANCELLED')
  );

alter table public.action_attempts
  drop constraint if exists action_attempts_lifecycle_timestamps_ck;
alter table public.action_attempts
  add constraint action_attempts_lifecycle_timestamps_ck check (
    (started_at is null or status <> 'CREATED')
    and (finished_at is null or status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN','CANCELLED'))
    and (finished_at is null or started_at is not null or status='CANCELLED')
  );

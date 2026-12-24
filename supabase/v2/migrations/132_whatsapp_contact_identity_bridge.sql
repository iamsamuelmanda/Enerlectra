-- 131: make WhatsApp source observations idempotent by Meta event identity.
-- The source record is still external evidence; canonical identity confirmation remains human-governed.

create unique index if not exists integration_record_observations_whatsapp_event_uidx
  on public.integration_record_observations (
    organization_id,
    source_record_id,
    (field_provenance ->> 'source_event_id')
  )
  where field_provenance ->> 'source' = 'WHATSAPP_BUSINESS'
    and nullif(field_provenance ->> 'source_event_id', '') is not null;

comment on index public.integration_record_observations_whatsapp_event_uidx is
  'Prevents duplicate WhatsApp source observations when Meta retries the same inbound message event.';

-- A single selected customer record, not a customer portal or reusable workspace token.
-- The opaque bearer link expires after seven days. Only coarse status words leave
-- the database; no names, addresses, amounts, serials, notes, identifiers or token codes.
create table public.customer_status_check_links (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,
 customer_id uuid not null,contact_id uuid not null,connection_id uuid not null,recipient_binding text not null check(recipient_binding~'^[a-f0-9]{32}$'),
 message_id uuid not null,purpose text not null check(purpose in ('COLLECTION_PAYMENT_REMINDER','PAYGO_PAYMENT_RECEIVED','WARRANTY_CLAIM_UPDATE','WARRANTY_COVERAGE_EXPIRY','INSTALLATION_STATUS_UPDATE','COMMISSIONING_STATUS_UPDATE','SERVICE_VISIT_STATUS_UPDATE')),
 source_id uuid not null,token_hash text not null unique check(token_hash~'^[0-9a-f]{64}$'),
 created_by uuid not null references public.actors(id),created_at timestamptz not null default now(),
 expires_at timestamptz not null default (now()+interval '7 days'),revoked_at timestamptz,
 unique(organization_id,message_id),
 foreign key(organization_id,customer_id) references public.customers(organization_id,id) on delete cascade,
 foreign key(organization_id,contact_id) references public.communication_contacts(organization_id,id) on delete cascade,
 foreign key(organization_id,connection_id) references public.integration_connections(organization_id,id) on delete cascade,
 foreign key(organization_id,message_id) references public.communication_messages(organization_id,id) on delete cascade,
 check(expires_at>created_at)
);
create index customer_status_check_source_idx on public.customer_status_check_links(organization_id,purpose,source_id) where revoked_at is null;
alter table public.customer_status_check_links enable row level security;
revoke all on public.customer_status_check_links from public,anon,authenticated,service_role;
grant select on public.customer_status_check_links to service_role;

create function private.customer_status_check_capability(p_purpose text) returns text language sql immutable set search_path='' as $$
 select case p_purpose when 'COLLECTION_PAYMENT_REMINDER' then 'COLLECTIONS' when 'PAYGO_PAYMENT_RECEIVED' then 'PAYGO'
 when 'WARRANTY_CLAIM_UPDATE' then 'WARRANTY' when 'WARRANTY_COVERAGE_EXPIRY' then 'WARRANTY'
 when 'INSTALLATION_STATUS_UPDATE' then 'INSTALLATION' when 'COMMISSIONING_STATUS_UPDATE' then 'COMMISSIONING'
 when 'SERVICE_VISIT_STATUS_UPDATE' then 'FIELD_SERVICE' else null end
$$;
revoke all on function private.customer_status_check_capability(text) from public,anon,authenticated;

create function private.customer_status_check_projection(p_org uuid,p_customer uuid,p_purpose text,p_source uuid)
returns jsonb language plpgsql stable security definer set search_path='' set row_security=off as $$
declare v_status text;v_title text;v_extra text;v_check uuid;v_date date;v_site uuid;v_install uuid;
begin
 if not exists(select 1 from public.organizations where id=p_org and status='ACTIVE')
 or not exists(select 1 from public.customers where organization_id=p_org and id=p_customer and status='ACTIVE')
 or not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key=private.customer_status_check_capability(p_purpose) and status='ENABLED')
 then return null;end if;
 case p_purpose
 when 'COLLECTION_PAYMENT_REMINDER' then
   select status into v_status from public.collection_obligations where organization_id=p_org and id=p_source and customer_id=p_customer;
   v_title:='Payment status';
   v_status:=case v_status when 'OPEN' then 'Payment is still due.' when 'PARTIALLY_PAID' then 'Part of the payment is recorded; a balance remains.'
     when 'PAID' then 'The balance is recorded as paid.' when 'DISPUTED' then 'The payment record is under review.'
     when 'CANCELLED' then 'This payment request was cancelled.' when 'WRITTEN_OFF' then 'This payment request was closed. Contact the business if you have questions.' end;
 when 'PAYGO_PAYMENT_RECEIVED' then
   select 'recorded',p.payment_check_id into v_status,v_check from public.paygo_payments p join public.paygo_accounts a on a.organization_id=p.organization_id and a.id=p.account_id
     where p.organization_id=p_org and p.id=p_source and a.customer_id=p_customer;
   if v_status is null then return null;end if;
   v_title:='Payment and token status';
   if v_check is not null and (not exists(select 1 from public.payment_reconciliation_cases where organization_id=p_org and id=v_check)
     or exists(select 1 from public.payment_reconciliation_cases where organization_id=p_org and id=v_check and details#>>'{statementEvidence,status}'='REVERSED')) then
     v_status:='The payment record needs review.';v_extra:='Contact the business for assistance.';
   else
     v_status:='A payment is recorded.';
     if exists(select 1 from public.paygo_tokens where organization_id=p_org and payment_id=p_source and delivery_status='CONFIRMED') then v_extra:='Token delivery is recorded as confirmed.';
     elsif exists(select 1 from public.paygo_tokens where organization_id=p_org and payment_id=p_source and delivery_status='SENT') then v_extra:='The token is recorded as sent. Receipt has not been confirmed.';
     else v_extra:='Token delivery has not been confirmed.';end if;
   end if;
 when 'INSTALLATION_STATUS_UPDATE' then
   select i.status into v_status from public.installation_orders i where i.organization_id=p_org and i.id=p_source and i.customer_id=p_customer
    and (i.site_id is null or exists(select 1 from public.sites s where s.organization_id=p_org and s.id=i.site_id and (s.customer_id is null or s.customer_id=p_customer)));
   v_title:='Installation status';
   if v_status is not null and v_status not in ('INSTALLED','CANCELLED') and exists(select 1 from public.quote_installation_deliveries d where d.organization_id=p_org and d.installation_id=p_source) then
     v_status:='The quoted equipment has been recorded as installed.';v_extra:='The formal installation handover has not been recorded.';
   else
     v_status:=case v_status when 'OPEN' then 'Installation requested.' when 'PLANNED' then 'Installation is being planned.' when 'SCHEDULED' then 'Installation is scheduled.'
      when 'IN_PROGRESS' then 'Installation is in progress.' when 'ON_HOLD' then 'Installation is on hold.' when 'INSTALLED' then 'Installation handover is recorded as complete.'
      when 'CANCELLED' then 'Installation was cancelled.' end;
   end if;
 when 'COMMISSIONING_STATUS_UPDATE' then
   select c.status into v_status from public.commissioning_runs c join public.sites s on s.organization_id=c.organization_id and s.id=c.site_id
   where c.organization_id=p_org and c.id=p_source and s.customer_id=p_customer and
   (c.installation_order_id is null or exists(select 1 from public.installation_orders i where i.organization_id=p_org and i.id=c.installation_order_id and i.site_id=c.site_id and i.customer_id=p_customer));
   v_title:='Equipment testing status';
   v_status:=case v_status when 'OPEN' then 'Testing is planned.' when 'IN_PROGRESS' then 'Testing is in progress.' when 'PASSED' then 'Recorded tests passed; acceptance is still pending.'
    when 'FAILED' then 'Some checks did not pass.' when 'REQUIRES_RETEST' then 'Further checks are needed.' when 'ACCEPTED' then 'Commissioning results have been reviewed and accepted.' end;
 when 'SERVICE_VISIT_STATUS_UPDATE' then
   select v.status into v_status from public.field_service_orders v where v.organization_id=p_org and v.id=p_source and v.customer_id=p_customer
    and exists(select 1 from public.sites s where s.organization_id=p_org and s.id=v.site_id and (s.customer_id is null or s.customer_id=p_customer));
   v_title:='Service visit status';
   v_status:=case v_status when 'OPEN' then 'Service visit requested.' when 'DISPATCHED' then 'A technician has been assigned.' when 'ACCEPTED' then 'The technician has accepted the visit.'
     when 'EN_ROUTE' then 'The technician is on the way.' when 'ON_SITE' then 'The technician recorded arrival.' when 'IN_PROGRESS' then 'The service visit is in progress.'
     when 'COMPLETED' then 'The visit is recorded as complete. Contact the business if the problem remains.' when 'FAILED' then 'The visit could not be completed.'
     when 'CANCELLED' then 'The visit was cancelled.' end;
 when 'WARRANTY_CLAIM_UPDATE' then
   select status into v_status from public.warranty_claims where organization_id=p_org and id=p_source and customer_id=p_customer;
   v_title:='Warranty claim status';
   v_status:=case v_status when 'OPEN' then 'Warranty claim received.' when 'UNDER_REVIEW' then 'The claim is under review.' when 'APPROVED' then 'The claim is approved.'
     when 'REJECTED' then 'The claim was not approved.' when 'IN_REPAIR' then 'Repair is in progress.' when 'RESOLVED' then 'The claim is recorded as resolved.'
     when 'CLOSED' then 'The claim is closed.' end;
 when 'WARRANTY_COVERAGE_EXPIRY' then
   select c.status,c.ends_on into v_status,v_date from public.asset_warranty_coverages c join public.assets a on a.organization_id=c.organization_id and a.id=c.asset_id
    where c.organization_id=p_org and c.id=p_source and a.customer_id=p_customer;
   v_title:='Warranty coverage status';
   v_status:=case when v_status='VOID' then 'This coverage record was voided.' when v_status='ACTIVE' and v_date<(now() at time zone 'Africa/Lusaka')::date then 'The recorded coverage has ended.'
     when v_status='ACTIVE' then 'The coverage is recorded as active.' else null end;
 else return null;
 end case;
 if v_status is null then return null;end if;
 return jsonb_strip_nulls(jsonb_build_object('title',v_title,'status',v_status,'detail',v_extra,'checkedAt',now()));
end $$;
revoke all on function private.customer_status_check_projection(uuid,uuid,text,uuid) from public,anon,authenticated;

create function private.customer_status_check_recipient(p_org uuid,p_customer uuid,p_contact uuid,p_connection uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(
  select 1 from public.communication_contacts c join public.integration_connections i on i.organization_id=c.organization_id and i.id=c.connection_id
   where c.organization_id=p_org and c.id=p_contact and c.connection_id=p_connection and c.customer_id=p_customer and c.verification_status='VERIFIED'
   and c.channel='WHATSAPP' and c.external_contact_id~'^wa:[1-9][0-9]{7,14}$' and i.provider_key='WHATSAPP_BUSINESS' and i.status='ACTIVE'
   and i.credential_ciphertext is not null and i.access_scopes->>'read'='true' and (i.configuration->'granted_provider_scopes')?'whatsapp_business_messaging')
 and not exists(select 1 from public.customer_message_opt_outs where organization_id=p_org and customer_id=p_customer and channel in ('ALL','WHATSAPP') and withdrawn_at is null);
$$;
revoke all on function private.customer_status_check_recipient(uuid,uuid,uuid,uuid) from public,anon,authenticated;

-- Only the worker that already durably claimed an explicitly requested,
-- verified business reply may bind a link to that queued message.
create function public.issue_customer_status_check(p_org uuid,p_actor uuid,p_message uuid,p_hash text)
returns jsonb language plpgsql security definer set search_path='' set row_security=off as $$
declare m public.communication_messages%rowtype;v_purpose text;v_source uuid;v_customer uuid;v_id uuid;v_expiry timestamptz;
begin
 if not private.stock_actor_can(p_org,p_actor,'communication.send') or not private.stock_actor_can(p_org,p_actor,'communication.read') then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 select * into m from public.communication_messages where organization_id=p_org and id=p_message for update;
 if not found or m.direction<>'OUTBOUND' or m.channel<>'WHATSAPP' or m.message_type<>'text' or m.delivery_status<>'QUEUED'
  or m.provenance->>'source' is distinct from 'ENERLECTRA_CUSTOMER_NOTICE' or m.provenance->>'actor_id' is distinct from p_actor::text
  or m.provenance->>'include_status_link' is distinct from 'true' or p_hash is null or p_hash!~'^[0-9a-f]{64}$' then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 v_purpose:=m.provenance->>'notice_purpose';v_source:=(m.provenance->>'notice_source_id')::uuid;v_customer:=(m.provenance->>'customer_id')::uuid;
 if v_purpose='COLLECTION_PAYMENT_REMINDER' then
   if not private.stock_actor_can(p_org,p_actor,'organization.manage') then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 elsif not private.stock_actor_can(p_org,p_actor,'customer.read') then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 if v_purpose in ('INSTALLATION_STATUS_UPDATE','COMMISSIONING_STATUS_UPDATE','SERVICE_VISIT_STATUS_UPDATE') and
   (not private.stock_actor_can(p_org,p_actor,'site.read') or not private.stock_actor_can(p_org,p_actor,'work.read') or
    not (private.stock_actor_can(p_org,p_actor,'work.assign') or private.stock_actor_can(p_org,p_actor,'organization.manage'))) then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 if v_purpose='WARRANTY_COVERAGE_EXPIRY' and not private.stock_actor_can(p_org,p_actor,'asset.read') then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 if private.customer_status_check_projection(p_org,v_customer,v_purpose,v_source) is null
   or not private.customer_status_check_recipient(p_org,v_customer,m.contact_id,m.connection_id) then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 insert into public.customer_status_check_links(organization_id,customer_id,contact_id,connection_id,recipient_binding,message_id,purpose,source_id,token_hash,created_by)
 select p_org,v_customer,m.contact_id,m.connection_id,md5(c.external_contact_id),p_message,v_purpose,v_source,p_hash,p_actor
 from public.communication_contacts c where c.organization_id=p_org and c.id=m.contact_id
 returning id,expires_at into v_id,v_expiry;
 return jsonb_build_object('id',v_id,'expiresAt',v_expiry);
end $$;
revoke all on function public.issue_customer_status_check(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.issue_customer_status_check(uuid,uuid,uuid,text) to service_role;

create function public.resolve_customer_status_check(p_token_hash text)
returns jsonb language plpgsql stable security definer set search_path='' set row_security=off as $$
declare l public.customer_status_check_links%rowtype;v_projection jsonb;
begin
 if p_token_hash is null or p_token_hash!~'^[0-9a-f]{64}$' then return null;end if;
 select * into l from public.customer_status_check_links where token_hash=p_token_hash and revoked_at is null and expires_at>now();
 if not found or not private.customer_status_check_recipient(l.organization_id,l.customer_id,l.contact_id,l.connection_id)
 or not exists(select 1 from public.communication_messages m where m.organization_id=l.organization_id and m.id=l.message_id and m.delivery_status in ('QUEUED','UNKNOWN','SENT','DELIVERED','READ'))
 or not exists(select 1 from public.communication_contacts c where c.organization_id=l.organization_id and c.id=l.contact_id and md5(c.external_contact_id)=l.recipient_binding) then return null;end if;
 v_projection:=private.customer_status_check_projection(l.organization_id,l.customer_id,l.purpose,l.source_id);
 if v_projection is null then return null;end if;
 return v_projection||jsonb_build_object('expiresAt',l.expires_at);
end $$;
revoke all on function public.resolve_customer_status_check(text) from public,anon,authenticated;
grant execute on function public.resolve_customer_status_check(text) to service_role;

create function public.revoke_customer_status_checks(p_org uuid,p_actor uuid,p_purpose text,p_source uuid)
returns integer language plpgsql security definer set search_path='' set row_security=off as $$
declare n integer;
begin
 if not private.stock_actor_can(p_org,p_actor,'communication.send') then raise exception 'CUSTOMER_STATUS_UNAVAILABLE';end if;
 update public.customer_status_check_links set revoked_at=now() where organization_id=p_org and purpose=p_purpose and source_id=p_source and revoked_at is null;
 get diagnostics n=row_count;return n;
end $$;
revoke all on function public.revoke_customer_status_checks(uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.revoke_customer_status_checks(uuid,uuid,text,uuid) to service_role;

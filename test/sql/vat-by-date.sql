-- VAT by date (migration 301). Everything, including confirming a change, is rolled back.
begin;
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();customer uuid:=gen_random_uuid();today date:=(now() at time zone 'Africa/Lusaka')::date;
 old_inv uuid:=gen_random_uuid();q uuid:=gen_random_uuid();zq uuid:=gen_random_uuid();i public.invoices;n public.credit_notes;v_tax numeric:=0;v_sub numeric:=0;v_total numeric:=0;before text;found_count int;member uuid:=gen_random_uuid();owner_role uuid;
 mixed jsonb:=jsonb_build_array(jsonb_build_object('description','Inverter','quantity',3,'unitPrice',33.33,'taxRate',16),jsonb_build_object('description','Panel','quantity',1,'unitPrice',100,'vatCategory','C3'),jsonb_build_object('description','Training','quantity',1,'unitPrice',50,'vatCategory','D'),jsonb_build_object('description','Unregistered','quantity',1,'unitPrice',10,'taxRate',0));
begin
 select id into strict owner_role from public.roles where key='OWNER';
 insert into public.actors(id) values(owner);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback VAT',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,owner,owner_role);
 insert into public.membership_roles(membership_id,role_id) values(member,owner_role) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'SALES','ENABLED') on conflict(organization_id,capability_key) do update set status='ENABLED';
 insert into public.customers(id,organization_id,name) values(customer,org,'VAT customer');

 assert public.standard_vat_rate('2026-12-31')=16 and public.standard_vat_rate('2027-06-01')=16,'A prepared change is not in force';
 assert public.zero_rating_review_day('2027-06-01') is null,'Zero-rating is unchanged until confirmed';
 assert not has_table_privilege('service_role','public.vat_changes','UPDATE') and not has_function_privilege('service_role','private.confirm_vat_change(text,date,date,text)','EXECUTE'),'The app cannot switch VAT';

 i:=public.create_invoice(org,owner,old_inv,jsonb_build_object('customerId',customer,'lines',mixed));
 assert i.issue_date=today and i.tax_total=16.00,'Only the standard line is taxed';
 assert (select array_agg(coalesce(vat_category,'-') order by line_number) from public.sales_document_lines where document_id=old_inv)=array['A','C3','D','-'],'Zero-rated, exempt and none are told apart';
 begin perform public.create_invoice(org,owner,gen_random_uuid(),jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','x','quantity',1,'unitPrice',10,'taxRate',16,'vatCategory','C3'))));raise exception 'Expected mismatch';
 exception when raise_exception then if sqlerrm<>'SALES_LINE_INVALID' then raise;end if;end;
 perform public.save_quote(org,owner,q,jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','Inverter','quantity',1,'unitPrice',1000,'vatCategory','A','taxRate',16))));
 perform public.set_quote_status(org,owner,q,'SENT');
 perform public.save_quote(org,owner,zq,jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','Panel','quantity',1,'unitPrice',1000,'vatCategory','C3'))));
 update public.sales_document_lines set vat_checked_on=today-1 where document_id=zq;
 select md5(string_agg(l::text,'|' order by line_number)) into before from public.sales_document_lines l where document_id=old_inv;

 begin perform private.confirm_vat_change('STANDARD_RATE','2027-01-01',today,' ');raise exception 'Expected a reference';
 exception when raise_exception then if sqlerrm<>'VAT_LEGAL_REFERENCE_REQUIRED' then raise;end if;end;
 select count(*) into found_count from private.confirm_vat_change('STANDARD_RATE','2027-01-01',today,'Test Act, section 1') c where c.organization_id=org;
 assert found_count=1,'Lists the invoice issued at the old rate that day';
 assert public.standard_vat_rate(today)=16.5 and public.standard_vat_rate(today-1)=16,'The day decides';
 begin perform private.confirm_vat_change('STANDARD_RATE','2027-01-01',today,'Test Act, section 1');raise exception 'Expected once';
 exception when raise_exception then if sqlerrm<>'VAT_CHANGE_NOT_PREPARED' then raise;end if;end;

 -- What was issued stays, to the ngwee.
 assert (select md5(string_agg(l::text,'|' order by line_number)) from public.sales_document_lines l where document_id=old_inv)=before,'An issued invoice never changes';
 -- A credit note uses the VAT of its invoice, and three parts return exactly the whole.
 for k in 1..3 loop
  n:=public.create_credit_note(org,owner,gen_random_uuid(),jsonb_build_object('invoiceId',old_inv,'reason','One returned','lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',1))));
  v_sub:=v_sub+n.subtotal;v_tax:=v_tax+n.tax_total;
 end loop;
 assert v_sub=99.99 and v_tax=16.00,'Credited at 16%, no ngwee over: '||v_sub||' '||v_tax;
 n:=public.create_credit_note(org,owner,gen_random_uuid(),jsonb_build_object('invoiceId',old_inv,'reason','Panel returned','lines',jsonb_build_array(jsonb_build_object('lineNumber',2,'quantity',1))));
 assert n.tax_total=0 and n.total=100,'A zero-rated line is credited without VAT';

 -- A screen left open, with or without the VAT type, is told instead of charging the old rate.
 begin perform public.create_invoice(org,owner,gen_random_uuid(),jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','x','quantity',1,'unitPrice',10,'taxRate',16))));raise exception 'Expected old rate refused';
 exception when raise_exception then if sqlerrm<>'SALES_VAT_RATE_CHANGED' then raise;end if;end;
 begin perform public.create_invoice(org,owner,gen_random_uuid(),jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','x','quantity',1,'unitPrice',10,'taxRate',16,'vatCategory','A'))));raise exception 'Expected old rate refused';
 exception when raise_exception then if sqlerrm<>'SALES_VAT_RATE_CHANGED' then raise;end if;end;
 i:=public.create_invoice(org,owner,gen_random_uuid(),jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','x','quantity',1,'unitPrice',1000,'vatCategory','A'))));
 assert i.total=1165,'New invoices use the new rate';

 -- A quote at the old rate does not become an invoice for a total nobody agreed to.
 begin perform public.accept_quote(org,owner,q,gen_random_uuid(),jsonb_build_object('acceptedByName','Someone'));raise exception 'Expected quote refused';
 exception when raise_exception then if sqlerrm<>'SALES_QUOTE_VAT_CHANGED' then raise;end if;end;
 perform public.set_quote_status(org,owner,q,'DRAFT');
 perform public.save_quote(org,owner,q,jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','Inverter','quantity',1,'unitPrice',1000,'vatCategory','A','taxRate',16.5))));
 assert (public.accept_quote(org,owner,q,gen_random_uuid(),jsonb_build_object('acceptedByName','Someone'))).total=1165,'Saved again, it can be accepted';

 -- Zero-rating is its own decision.
 assert not private.quote_vat_outdated(org,zq),'A new rate does not touch zero-rated goods';
 perform private.confirm_vat_change('ZERO_RATING_REVIEW','2027-01-01',today,'Test Order, schedule 2');
 begin perform public.accept_quote(org,owner,zq,gen_random_uuid(),jsonb_build_object('acceptedByName','Someone'));raise exception 'Expected zero-rating refused';
 exception when raise_exception then if sqlerrm<>'SALES_QUOTE_VAT_CHANGED' then raise;end if;end;
 perform public.save_quote(org,owner,zq,jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','Panel','quantity',1,'unitPrice',1000,'vatCategory','C3'))));
 assert (public.accept_quote(org,owner,zq,gen_random_uuid(),jsonb_build_object('acceptedByName','Someone'))).total=1000,'Chosen again after the change, zero-rated is allowed';
end $test$;
rollback;

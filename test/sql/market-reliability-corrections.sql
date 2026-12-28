-- Market (migration 285): one project keeps every report, duplicates are never pruned, and corrections
-- are applied only after approval and only if the record still holds the value they were written against.
begin;
do $test$
declare mailo uuid:=gen_random_uuid(); mailo_twin uuid:=gen_random_uuid(); mailo_built uuid:=gen_random_uuid(); old_skip uuid:=gen_random_uuid();
 aegis uuid:=gen_random_uuid(); company uuid:=gen_random_uuid(); fix uuid; hold uuid; stale uuid; rename uuid; link uuid; early uuid;
 r record; n integer; outcome text;
begin
 insert into public.market_sources(id,name,kind,feed_url,region) values('ci-feed','CI feed','FEED','https://ci.example/feed','AFRICA');
 insert into public.market_items(id,source_id,url,url_hash,title_hash,source_title,publisher,status,headline,deal_type,countries,technologies,parties,published_at,project_key,milestone,evidence_quote)
 values(mailo,'ci-feed','https://ci.example/1',repeat('1',64),repeat('b',63)||'1','Mailo 3 closes','ESI Africa','PUBLISHED','Mailo 3 solar reaches financial close','FINANCING','{Zambia}','{solar}','{Solarcentury Africa}',now()-interval '3 days','zambia:mailo:3','FINANCIAL_CLOSE','Solarcentury Africa has reached financial close on the 23 MWp Mailo 3 solar project in Zambia.'),
       (mailo_twin,'ci-feed','https://ci.example/2',repeat('2',64),repeat('b',63)||'2','Mailo third plant funded','Energy News','PUBLISHED','Mailo solar plant funded','FINANCING','{Zambia}','{solar}','{}',now()-interval '2 days',null,null,null),
       (mailo_built,'ci-feed','https://ci.example/3',repeat('3',64),repeat('b',63)||'3','Mailo 3 commissioned','ESI Africa','PUBLISHED','Mailo 3 solar commissioned','PROJECT','{Zambia}','{solar}','{}',now()-interval '1 day','zambia:mailo:3','COMMISSIONED',null),
       (aegis,'ci-feed','https://ci.example/4',repeat('4',64),repeat('b',63)||'4','Aegis storage','TipRanks','PUBLISHED','Aegis enters African market','PROJECT','{}','{storage}','{}',now(),null,null,null);
 -- A report skipped long ago as a duplicate, and an ordinary skipped story.
 insert into public.market_items(id,source_id,url,url_hash,title_hash,source_title,status,collected_at,duplicate_of)
 values(old_skip,'ci-feed','https://ci.example/5',repeat('5',64),repeat('b',63)||'5','Mailo again','SKIPPED',now()-interval '30 days',mailo);
 insert into public.market_items(source_id,url,url_hash,title_hash,source_title,status,collected_at)
 values('ci-feed','https://ci.example/6',repeat('6',64),repeat('b',63)||'6','Unrelated','SKIPPED',now()-interval '30 days');

 n:=public.market_prune();
 assert n=1, 'Only the unrelated skipped story is pruned, got '||n;
 assert exists(select 1 from public.market_items where id=old_skip), 'A duplicate report is kept as evidence';

 -- Corrections: merge the twin into the Mailo card, take Aegis off, rename a company, link a company.
 insert into public.market_companies(id,slug,name,status) values(company,'orascom','Orascom','PUBLISHED');
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','ITEM',mailo_twin,'project_key','null','"zambia:mailo:3"','Same project as Mailo 3','ci') returning id into fix;
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','ITEM',mailo_twin,'duplicate_of','null',to_jsonb(mailo::text),'Same deal as the Mailo 3 card','ci');
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','ITEM',mailo_twin,'status','"PUBLISHED"','"HELD"','Same deal as the Mailo 3 card','ci');
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,evidence,proposed_by)
 values('ci-batch','ITEM',aegis,'status','"PUBLISHED"','"HELD"','The buyer is US-based; no African site','new U.S.-based client','ci') returning id into hold;
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','ITEM',aegis,'headline','"An older headline"','"Changed"','Written against an old value','ci') returning id into stale;
 insert into public.market_corrections(batch,target,company_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','COMPANY',company,'company_name','"Orascom"','"Orascom Investment Holding"','Source names the holding company','ci') returning id into rename;
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','ITEM',mailo,'company_link','null',jsonb_build_object('deal_id',mailo,'company_id',company,'party_text','Orascom'),'Reviewed link','ci') returning id into link;
 insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
 values('ci-batch','ITEM',aegis,'technologies','["storage"]','["storage","solar"]','Not approved yet','ci') returning id into early;

 begin insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
   values('ci-batch','ITEM',aegis,'source_text','null','"x"','Not a correctable field','ci'); raise exception 'source_text accepted';
 exception when check_violation then null; end;
 begin insert into public.market_corrections(batch,target,item_id,field,old_value,new_value,reason,proposed_by)
   values('ci-batch','ITEM',aegis,'company_name','null','"x"','Company field on an item','ci'); raise exception 'company field on item accepted';
 exception when check_violation then null; end;

 begin perform public.market_apply_correction(early); raise exception 'applied without approval';
 exception when others then assert sqlerrm='MARKET_CORRECTION_NOT_APPROVED', 'Unapproved corrections are refused, got '||sqlerrm; end;

 update public.market_corrections set status='APPROVED', decided_by='Saint', decided_at=now() where batch='ci-batch' and id<>early;
 for r in select id from public.market_corrections where batch='ci-batch' and status='APPROVED' order by (field='status'), proposed_at, id loop
   perform public.market_apply_correction(r.id);
 end loop;

 select * into r from public.market_items where id=mailo_twin;
 assert r.status='HELD' and r.duplicate_of=mailo and r.project_key='zambia:mailo:3', 'The twin is held and points at the Mailo card';
 assert r.skip_reason like 'Correction: Same deal%', 'The reason is kept on the held card';
 select * into r from public.market_items where id=aegis;
 assert r.status='HELD' and r.headline='Aegis enters African market', 'Aegis held; the stale headline change did not apply';
 assert (select status from public.market_corrections where id=stale)='STALE', 'Drifted correction marked STALE';
 assert (select status from public.market_corrections where id=early)='PROPOSED', 'Unapproved correction untouched';
 assert (select applied_at is not null from public.market_corrections where id=hold), 'Applied time recorded';
 assert (select name from public.market_companies where id=company)='Orascom Investment Holding', 'Company renamed';
 assert exists(select 1 from public.market_deal_companies where deal_id=mailo and company_id=company and matched_by='REVIEWED'), 'Reviewed link added';
 begin outcome:=public.market_apply_correction(link); raise exception 'applied twice';
 exception when others then assert sqlerrm='MARKET_CORRECTION_NOT_APPROVED', 'An applied correction is not applied twice, got '||sqlerrm; end;

 -- The feed shows one Mailo financial-close card with the other report under it; the commissioning is its own card.
 select count(*) into n from public.market_deal_feed(30,null,null,null,null) where project_key='zambia:mailo:3';
 assert n=2, 'Two stages of Mailo 3 on the feed, got '||n;
 select * into r from public.market_deal_feed(30,null,null,null,null) where id=mailo;
 assert jsonb_array_length(r.also_reported)=2, 'Both other reports listed under the card, got '||r.also_reported;
 select * into r from public.market_deal(mailo_twin);
 assert r.id=mailo, 'Opening the held twin shows the card it repeats';
 assert jsonb_array_length(r.project_stages)=1 and r.project_stages->0->>'milestone'='COMMISSIONED', 'The commissioning is listed as another stage';
 assert r.companies->0->>'name'='Orascom Investment Holding', 'Reviewed company shown on the deal';
 select count(*) into n from public.market_deal(aegis); assert n=0, 'A held card has no public page';
end;
$test$;
rollback;

-- Enerlectra Market: only published deals are public; skipped stories are pruned.
begin;
do $$
declare n integer; r record;
begin
 insert into public.market_items(source_id,url,url_hash,title_hash,source_title,status,published_at,deal_type,headline,countries,technologies,collected_at)
 values
  ('esi-africa','https://a.example/1',repeat('a',64),repeat('1',64),'Published deal','PUBLISHED','2026-12-15T08:00Z','FINANCING','SunCo raises $12m','{Zambia}','{solar}',now()),
  ('esi-africa','https://a.example/2',repeat('b',64),repeat('2',64),'Older deal','PUBLISHED','2026-12-10T08:00Z','PPA','Kenya PPA','{Kenya}','{solar}',now()),
  ('linkedin-shared','https://www.linkedin.com/posts/x',repeat('c',64),repeat('3',64),'Shared','NEW',now(),null,null,'{}','{}',now()),
  ('esi-africa','https://a.example/4',repeat('d',64),repeat('4',64),'Skipped long ago','SKIPPED',null,null,null,'{}','{}',now()-interval '20 days'),
  ('esi-africa','https://a.example/5',repeat('e',64),repeat('5',64),'Skipped today','SKIPPED',null,null,null,'{}','{}',now());
 set local role anon;
 select count(*) into n from public.market_deal_feed(30,null,null,null,null);
 if n <> 2 then raise exception 'feed must show only published deals, got %', n; end if;
 select * into r from public.market_deal_feed(1,null,null,null,null);
 if r.headline <> 'SunCo raises $12m' or r.source_kind <> 'FEED' then raise exception 'newest first'; end if;
 if (select count(*) from public.market_deal_feed(30,null,'ppa','kenya',null)) <> 1 then raise exception 'type and country filters'; end if;
 if (select count(*) from public.market_deal_feed(30,'2026-12-12T00:00Z',null,null,null)) <> 1 then raise exception 'paging'; end if;
 begin perform 1 from public.market_items limit 1; raise exception 'anon read raw items'; exception when insufficient_privilege then null; end;
 begin perform public.market_prune(); raise exception 'anon pruned'; exception when insufficient_privilege then null; end;
 reset role;
 if public.market_prune() <> 1 then raise exception 'prune removes only old skipped stories'; end if;
 if (select count(*) from public.market_items where url like 'https://a.example/%' or url like '%linkedin%') <> 4 then raise exception 'prune removed too much'; end if;
 begin
  insert into public.market_sources(id,name,kind,feed_url) values('bad-source','Bad','SHARED_POST','https://x.example/feed');
  raise exception 'shared-post source with a feed accepted';
 exception when check_violation then null; end;
 raise notice 'market deal feed: ok';
end $$;
rollback;

-- Google Sheets list: private to the service, carried forward from the one-file
-- preview, and forgotten when the Google account is disconnected or changed.
begin;
do $$
declare
 org uuid := gen_random_uuid(); conn uuid := gen_random_uuid(); actor uuid := gen_random_uuid();
begin
 insert into public.actors(id,display_name) values(actor,'Owner');
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback Google Sheets',actor);
 insert into public.integration_connections(id,organization_id,connector_key,provider_key,display_name,status,access_scopes,configuration)
 values(conn,org,'ci-google-sheets-'||conn,'GOOGLE_WORKSPACE','Sheets fixture','ACTIVE','{"read":true}','{"provider_identity":{"subject":"sub-1"}}');
 insert into public.google_sheets_picker_files(organization_id,connection_id,google_subject,file_id,title,added_by)
 values(org,conn,'sub-1','returnsSheet-0123','Returns',actor),(org,conn,'sub-1','stockLedger-4567','Stock',actor);
 insert into public.google_sheets_picker_edits(organization_id,connection_id,actor_id,file_id,sheet_id,row_index,column_index,cell_count)
 values(org,conn,actor,'returnsSheet-0123',5,1,1,1);
 begin
  insert into public.google_sheets_picker_files(organization_id,connection_id,google_subject,file_id,title) values(org,conn,'sub-1','bad id!','x');
  raise exception 'invalid file id accepted';
 exception when check_violation then null; end;
 if (select count(*) from public.google_sheets_picker_files where connection_id=conn)<>2 then raise exception 'files not kept'; end if;
 update public.integration_connections set configuration='{"provider_identity":{"subject":"sub-2"}}' where id=conn;
 if exists(select 1 from public.google_sheets_picker_files where connection_id=conn) then raise exception 'relink must forget chosen spreadsheets'; end if;
 if has_table_privilege('authenticated','public.google_sheets_picker_files','select')
   or has_table_privilege('anon','public.google_sheets_picker_edits','select') then raise exception 'sheets tables must be service only'; end if;
 raise notice 'google sheets workbooks: ok';
end $$;
rollback;

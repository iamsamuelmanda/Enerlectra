import type { SupabaseClient } from '@supabase/supabase-js';

export type GmailSyncLease = { connection_id: string; organization_id: string; lease_token: string };
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function gmailDurableScheduleEnabled(env=process.env) {return env.PLATFORM_GMAIL_DURABLE_SYNC_ENABLED==='true';}
export async function claimGmailSync(db:SupabaseClient, options:{limit?:number;connectionId?:string;organizationId?:string}={}):Promise<GmailSyncLease[]> {
  if(Boolean(options.connectionId)!==Boolean(options.organizationId)) throw new Error('GMAIL_SYNC_TENANT_REQUIRED');
  const { data, error }=await db.rpc('claim_gmail_sync',{p_limit:options.limit??5,p_connection_id:options.connectionId??null,p_organization_id:options.organizationId??null});
  if(error||!Array.isArray(data)) throw new Error('GMAIL_SYNC_SCHEDULE_CLAIM_FAILED');
  if(data.some(x=>!x||!UUID.test(x.connection_id)||!UUID.test(x.organization_id)||!UUID.test(x.lease_token))) throw new Error('GMAIL_SYNC_SCHEDULE_BAD_LEASE');
  if(options.connectionId && data.some(x=>x.connection_id!==options.connectionId||x.organization_id!==options.organizationId)) throw new Error('GMAIL_SYNC_SCHEDULE_BAD_LEASE');
  return data as GmailSyncLease[];
}
export async function finishGmailSync(db:SupabaseClient,lease:GmailSyncLease,hasWork:boolean):Promise<void> {
  const {data,error}=await db.rpc('finish_gmail_sync',{p_organization_id:lease.organization_id,p_connection_id:lease.connection_id,p_lease_token:lease.lease_token,p_has_work:hasWork});
  if(error)throw new Error('GMAIL_SYNC_SCHEDULE_FINISH_FAILED');
  if(data!==true)throw new Error('GMAIL_SYNC_LEASE_LOST');
}

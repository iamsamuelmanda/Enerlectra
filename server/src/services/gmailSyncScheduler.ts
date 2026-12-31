import type { SupabaseClient } from '@supabase/supabase-js';
import { startAdaptivePoller } from './adaptivePoller.js';
import { googleWorkspaceAdapter } from './googleWorkspaceAdapter.js';
import { syncIntegrationConnection } from './integrationSyncWorker.js';
import { claimGmailSync,gmailDurableScheduleEnabled } from './gmailDurableSchedule.js';
import { GOOGLE_SIGN_IN_AGAIN_CODES } from './googleSignIn.js';

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const BATCH_SIZE = 5;
const POLL_MS = 60_000;
const ACCOUNT_INTERVAL_MS = 120_000;
const IDLE_ACCOUNT_INTERVAL_MS = 300_000;

// One low-cost indexed scan per minute, with round-robin selection so a failed
// or busy account cannot prevent other organisations from receiving mail.
export function createGmailSyncCycle(db: SupabaseClient, onError: (error: unknown) => void = () => undefined,
  sync = syncIntegrationConnection, clock = Date.now) {
  let after: string | undefined;
  const attempted = new Map<string, number>();
  return async () => {
      const now = clock();
      for (const [id, due] of attempted) if (now >= due) attempted.delete(id);
      let query = db.from('integration_connections').select('id,last_sync_at,last_error_code')
        .eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE')
        .eq('access_scopes->>read', 'true')
        .contains('configuration', { granted_provider_scopes: [GMAIL_SCOPE] })
        .not('credential_ciphertext', 'is', null)
        .order('id').limit(BATCH_SIZE);
      if (after) query = query.gt('id', after);
      const { data, error } = await query;
      if (error) throw new Error('GMAIL_SCHEDULE_LOOKUP_FAILED');
      const rows = data ?? [];
      after = rows.length === BATCH_SIZE ? rows[rows.length - 1].id : undefined;
      for (const row of rows) {
        if (GOOGLE_SIGN_IN_AGAIN_CODES.has(row.last_error_code ?? '') ||
            attempted.has(row.id) ||
            (row.last_sync_at && now - Date.parse(row.last_sync_at) < ACCOUNT_INTERVAL_MS)) continue;
        attempted.set(row.id, now+IDLE_ACCOUNT_INTERVAL_MS);
        try {
          const result = await sync(db,row.id,{GOOGLE_WORKSPACE:googleWorkspaceAdapter},
            {resourceKey:'gmail_messages',pageSize:25,maxPagesPerResource:1,automatic:true});
          if (result.recordsSeen>0 || result.moreAvailable) attempted.set(row.id, clock()+ACCOUNT_INTERVAL_MS);
        } catch (error) {
          const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'GMAIL_SCHEDULE_SYNC_FAILED';
          if (code !== 'GMAIL_SYNC_IN_PROGRESS') onError(new Error(code));
        }
      }
      return rows.length;
  };
}

// One bounded pass; persistent lease/due state replaces process-local cursor/cooldown.
// Workers use one account and an 8-message page to leave room for history, backfill and DB requests.
export function createDurableGmailSyncCycle(db:SupabaseClient,onError:(error:unknown)=>void=()=>undefined,sync=syncIntegrationConnection,{limit=5,pageSize=25}:{limit?:number;pageSize?:number}={}) {
  return async()=>{
    const leases=await claimGmailSync(db,{limit});
    for(const lease of leases){try{await sync(db,lease.connection_id,{GOOGLE_WORKSPACE:googleWorkspaceAdapter},{resourceKey:'gmail_messages',pageSize,maxPagesPerResource:1,automatic:true,gmailLease:lease});}catch(error){const code=error instanceof Error&&/^[A-Z0-9_]{3,80}$/.test(error.message)?error.message:'GMAIL_DURABLE_SYNC_FAILED';onError(new Error(code));}}
    return leases.length;
  };
}

export function startGmailSyncWorker(db: SupabaseClient, onError: (error: unknown) => void = () => undefined) {
  return startAdaptivePoller({activeMs:POLL_MS,idleMaxMs:POLL_MS,runAtStart:false,onError,run:gmailDurableScheduleEnabled()?createDurableGmailSyncCycle(db,onError):createGmailSyncCycle(db,onError)}).stop;
}

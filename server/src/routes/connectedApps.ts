import { Router, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { decryptConnectorCredentials, encryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { checkToolInput, connectedAppHeader, connectedAppUrl, createConnectedAppClient, type AppClient, type AppTarget, type AppTool } from '../services/connectedApps.js';

/**
 * Connected apps (MCP). An administrator connects an app by its address and key, and chooses
 * which of its tools the business may use. People use switched-on tools on Home; Ellie uses the
 * ones that only read. Tools that change data in the other app need an administrator, who
 * confirms each run. Every run is recorded.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
// JSONB object key order is not a tool contract change. Everything else is.
function toolContract(value: unknown): string {
  const normalize=(node:unknown):unknown=>Array.isArray(node)?node.map(normalize):node&&typeof node==='object'?Object.fromEntries(Object.entries(node).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,normalize(item)])):node;
  return JSON.stringify(normalize(value??{}));
}
const MESSAGES: Record<string, [number, string]> = {
  CONNECTED_APP_UNREACHABLE: [502, 'Enerlectra could not reach the app at that address. Check the address and try again.'],
  CONNECTED_APP_KEY_REJECTED: [502, 'The app did not accept the key. Check the key and how it is sent.'],
  CONNECTED_APP_ADDRESS_NOT_ALLOWED: [400, 'That address points inside a private network. Use the app’s public https address.'],
  CONNECTED_APP_TOOL_FAILED: [502, 'The app did not answer. Try again in a moment.'],
  CONNECTED_APP_INPUT_INVALID: [400, 'Check the details you entered.'],
  CONNECTED_APP_INPUT_TOO_LARGE: [400, 'That is too much to send to the app at once.'],
};

export function createConnectedAppsRouter(db: SupabaseClient, options: { client?: AppClient } = {}) {
  const router = Router();
  const client = options.client ?? createConnectedAppClient();
  const resolver = createTenantContextResolver(db);
  async function tenant(req: any) {
    const authorization = req.headers.authorization;
    return resolver.resolve({
      accessToken: typeof authorization === 'string' && authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '',
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: randomUUID(), requestId: randomUUID(), source: 'api',
    });
  }
  const fail = (res: Response, error: unknown, fallback: string) => {
    if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    const code = error instanceof Error ? error.message : '';
    const base = code.split(':')[0];
    if (base === 'CONNECTED_APP_INPUT_REQUIRED') return res.status(400).json({ error: 'Fill in ' + code.split(':')[1] + '.', code: base });
    const known = MESSAGES[base];
    if (known) return res.status(known[0]).json({ error: known[1], code: base });
    return res.status(500).json({ error: fallback, code: 'CONNECTED_APP_FAILED' });
  };
  const manage = (t: { permissions: readonly string[] }, res: Response) => {
    if (t.permissions.includes('organization.manage')) return true;
    res.status(403).json({ error: 'Only an administrator can connect apps or choose their tools.', code: 'CONNECTED_APP_ADMIN_REQUIRED' });
    return false;
  };
  const target = (app: any): AppTarget => {
    let key: string | null = null;
    if (app.credential_ciphertext) {
      const secret = decryptConnectorCredentials(app.credential_ciphertext).key;
      key = typeof secret === 'string' ? secret : null;
    }
    return { url: app.url, authHeader: app.auth_header, key };
  };
  async function loadApp(org: string, id: string) {
    if (!UUID.test(id)) return null;
    const { data, error } = await db.from('connected_apps').select('id,name,url,auth_header,credential_ciphertext,status')
      .eq('organization_id', org).eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function saveTools(org: string, appId: string, tools: AppTool[]) {
    const { data: current, error } = await db.from('connected_app_tools').select('name,enabled,reads_only,input_schema').eq('organization_id', org).eq('app_id', appId);
    if (error) throw error;
    const previous = new Map<string, any>((current ?? []).map((row: any) => [row.name, row]));
    const names = new Set(tools.map((tool) => tool.name));
    const gone = (current ?? []).map((row: any) => row.name).filter((name: string) => !names.has(name));
    if (gone.length) {
      const { error: deleteError } = await db.from('connected_app_tools').delete().eq('organization_id', org).eq('app_id', appId).in('name', gone);
      if (deleteError) throw deleteError;
    }
    if (tools.length) {
      const { error: upsertError } = await db.from('connected_app_tools').upsert(tools.map((tool) => ({
        organization_id: org, app_id: appId, name: tool.name, title: tool.title, description: tool.description,
        input_schema: tool.inputSchema, reads_only: tool.readsOnly,
        enabled: previous.get(tool.name)?.enabled === true && previous.get(tool.name)?.reads_only === tool.readsOnly && toolContract(previous.get(tool.name)?.input_schema) === toolContract(tool.inputSchema),
        updated_at: new Date().toISOString(),
      })), { onConflict: 'organization_id,app_id,name' });
      if (upsertError) throw upsertError;
    }
  }
  const view = (app: any, tools: any[], admin: boolean) => ({
    id: app.id, name: app.name, status: app.status, lastCheckedAt: app.last_checked_at ?? null, lastError: app.last_error ?? null,
    ...(admin ? { url: app.url, authHeader: app.auth_header, hasKey: Boolean(app.credential_ciphertext) } : {}),
    tools: tools.filter((tool) => tool.app_id === app.id && (admin || tool.enabled)).map((tool) => ({
      name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.input_schema,
      readsOnly: tool.reads_only, enabled: tool.enabled,
    })),
  });

  // Everyone sees the switched-on tools; administrators also see the rest and how each app is set up.
  router.get('/', async (req, res) => {
    try {
      const t = await tenant(req);
      const admin = t.permissions.includes('organization.manage');
      const { data: apps, error } = await db.from('connected_apps').select('id,name,url,auth_header,credential_ciphertext,status,last_checked_at,last_error')
        .eq('organization_id', t.organizationId).order('created_at', { ascending: true });
      if (error) throw error;
      const { data: tools, error: toolError } = (apps ?? []).length
        ? await db.from('connected_app_tools').select('app_id,name,title,description,input_schema,reads_only,enabled').eq('organization_id', t.organizationId)
        : { data: [], error: null };
      if (toolError) throw toolError;
      const list = (apps ?? []).map((app: any) => view(app, tools ?? [], admin)).filter((app: any) => admin || app.tools.length);
      return res.set('Cache-Control', 'no-store').json({ apps: list, canManage: admin });
    } catch (error) { return fail(res, error, 'Could not load connected apps'); }
  });

  router.post('/', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!manage(t, res)) return;
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const url = connectedAppUrl(req.body?.url);
      const authHeader = connectedAppHeader(req.body?.authHeader);
      const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
      if (!name || name.length > 80) return res.status(400).json({ error: 'Give the app a name.', code: 'CONNECTED_APP_NAME_REQUIRED' });
      if (!url) return res.status(400).json({ error: 'Enter the app’s public https address.', code: 'CONNECTED_APP_ADDRESS_INVALID' });
      if (!authHeader) return res.status(400).json({ error: 'The key header name is not valid.', code: 'CONNECTED_APP_HEADER_INVALID' });
      if (key.length > 2000 || /[\r\n]/.test(key)) return res.status(400).json({ error: 'The key is not valid.', code: 'CONNECTED_APP_KEY_INVALID' });
      // Prove it works before saving anything.
      const tools = await client.listTools({ url, authHeader, key: key || null });
      const { data: app, error } = await db.from('connected_apps').insert({
        organization_id: t.organizationId, name, url, auth_header: authHeader,
        credential_ciphertext: key ? encryptConnectorCredentials({ key }) : null,
        status: 'ACTIVE', last_checked_at: new Date().toISOString(), created_by_actor_id: t.actorId,
      }).select('id,name,url,auth_header,credential_ciphertext,status,last_checked_at,last_error').single();
      if (error || !app) throw error ?? new Error('CONNECTED_APP_SAVE_FAILED');
      await saveTools(t.organizationId, app.id, tools);
      const saved = tools.map((tool) => ({ app_id: app.id, name: tool.name, title: tool.title, description: tool.description, input_schema: tool.inputSchema, reads_only: tool.readsOnly, enabled: false }));
      return res.status(201).json({ app: view(app, saved, true) });
    } catch (error) { return fail(res, error, 'Could not connect the app'); }
  });

  // Checks the app again and refreshes its list of tools; switches are kept for tools that remain.
  router.post('/:appId/refresh', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!manage(t, res)) return;
      const app = await loadApp(t.organizationId, req.params.appId);
      if (!app) return res.status(404).json({ error: 'App not found' });
      try {
        await saveTools(t.organizationId, app.id, await client.listTools(target(app)));
        await db.from('connected_apps').update({ status: 'ACTIVE', last_error: null, last_checked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('organization_id', t.organizationId).eq('id', app.id);
      } catch (error) {
        const code = error instanceof Error ? error.message : 'CONNECTED_APP_UNREACHABLE';
        await db.from('connected_apps').update({ status: 'ERROR', last_error: (MESSAGES[code]?.[1] ?? 'The app could not be reached.').slice(0, 300), last_checked_at: new Date().toISOString() })
          .eq('organization_id', t.organizationId).eq('id', app.id);
        throw error;
      }
      return res.json({ refreshed: true });
    } catch (error) { return fail(res, error, 'Could not check the app'); }
  });

  router.patch('/:appId/tools/:toolName', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!manage(t, res)) return;
      if (typeof req.body?.enabled !== 'boolean' || !TOOL_NAME.test(req.params.toolName)) return res.status(400).json({ error: 'Choose on or off.' });
      const app = await loadApp(t.organizationId, req.params.appId);
      if (!app) return res.status(404).json({ error: 'App not found' });
      const { data, error } = await db.from('connected_app_tools').update({ enabled: req.body.enabled, updated_at: new Date().toISOString() })
        .eq('organization_id', t.organizationId).eq('app_id', app.id).eq('name', req.params.toolName).select('name,enabled').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Tool not found' });
      return res.json({ tool: data });
    } catch (error) { return fail(res, error, 'Could not change the tool'); }
  });

  router.delete('/:appId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!manage(t, res)) return;
      const app = await loadApp(t.organizationId, req.params.appId);
      if (!app) return res.status(404).json({ error: 'App not found' });
      const { error } = await db.from('connected_apps').delete().eq('organization_id', t.organizationId).eq('id', app.id);
      if (error) throw error;
      return res.json({ removed: true });
    } catch (error) { return fail(res, error, 'Could not remove the app'); }
  });

  // A person runs a switched-on tool. Tools that change data need an administrator who confirms.
  router.post('/:appId/tools/:toolName/run', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!TOOL_NAME.test(req.params.toolName)) return res.status(404).json({ error: 'Tool not found' });
      const app = await loadApp(t.organizationId, req.params.appId);
      if (!app) return res.status(404).json({ error: 'App not found' });
      if(app.status!=='ACTIVE')return res.status(409).json({error:'Check the app connection before running its tools.',code:'CONNECTED_APP_NOT_ACTIVE'});
      const { data: tool, error } = await db.from('connected_app_tools').select('name,input_schema,reads_only,enabled')
        .eq('organization_id', t.organizationId).eq('app_id', app.id).eq('name', req.params.toolName).maybeSingle();
      if (error) throw error;
      if (!tool || !tool.enabled) return res.status(404).json({ error: 'This tool is not switched on.', code: 'CONNECTED_APP_TOOL_OFF' });
      if (!tool.reads_only) {
        if (!t.permissions.includes('organization.manage')) return res.status(403).json({ error: 'Only an administrator can run tools that change data in ' + app.name + '.', code: 'CONNECTED_APP_ADMIN_REQUIRED' });
        if (req.body?.confirmed !== true) return res.status(409).json({ error: 'Confirm that this changes data in ' + app.name + '.', code: 'CONNECTED_APP_CONFIRM_REQUIRED' });
      }
      const input = checkToolInput(tool.input_schema ?? {}, req.body?.input ?? {});
      if(!tool.reads_only){
        const requestId=typeof req.body?.requestId==='string'?req.body.requestId:'';
        if(!UUID.test(requestId))return res.status(422).json({error:'Start a confirmed change with a valid request ID.',code:'CONNECTED_APP_REQUEST_ID_REQUIRED'});
        const fingerprint=createHash('sha256').update(toolContract({tool:tool.name,input})).digest('hex');
        const lookup=()=>db.from('connected_app_tool_runs').select('id,tool_name,actor_id,status,input_fingerprint').eq('organization_id',t.organizationId).eq('app_id',app.id).eq('request_id',requestId).maybeSingle();
        const replay=(row:any)=>{
          if(!row||row.actor_id!==t.actorId||row.tool_name!==tool.name||row.input_fingerprint!==fingerprint)return res.status(409).json({error:'This request ID belongs to a different change.',code:'CONNECTED_APP_REQUEST_CONFLICT'});
          const status=row.status==='PENDING'?'UNKNOWN':row.status;
          return res.json({app:app.name,runId:row.id,status,ok:status==='SUCCEEDED',alreadySubmitted:true,text:status==='SUCCEEDED'?'The app previously reported success. This request was not sent again.':status==='FAILED'?'This request was stopped before the app was called. Review the connection and start a new confirmed request.':'The earlier change has no confirmed outcome. Check the connected app before taking further action. It was not sent again.'});
        };
        const existing=await lookup();if(existing.error)throw existing.error;if(existing.data)return replay(existing.data);
        const claimed=await db.from('connected_app_tool_runs').insert({organization_id:t.organizationId,app_id:app.id,tool_name:tool.name,actor_id:t.actorId,run_by:'PERSON',status:'PENDING',request_id:requestId,input_fingerprint:fingerprint}).select('id').single();
        if(claimed.error){if(claimed.error.code==='23505'){const raced=await lookup();if(raced.error)throw raced.error;return replay(raced.data);}throw claimed.error;}
        if(!claimed.data?.id)throw new Error('CONNECTED_APP_RUN_RECORD_NOT_CONFIRMED');
        const runId=claimed.data.id;
        const finish=async(status:'SUCCEEDED'|'FAILED'|'UNKNOWN',error:string|null)=>{
          try{const saved=await db.from('connected_app_tool_runs').update({status,error}).eq('organization_id',t.organizationId).eq('app_id',app.id).eq('id',runId).eq('status','PENDING').select('id').maybeSingle();return !saved.error&&Boolean(saved.data);}catch{return false;}
        };
        const uncertain=()=>res.json({app:app.name,runId,status:'UNKNOWN',ok:false,text:'The connected app did not confirm a saved outcome. Check the connected app; this request cannot run again.'});
        // A durable claim precedes the provider call; check authority and the
        // exact enabled tool once more before crossing the external boundary.
        let fresh:any;
        try{
          const current=await tenant(req);
          const refreshed=await loadApp(t.organizationId,app.id);
          const currentTool=await db.from('connected_app_tools').select('name,input_schema,reads_only,enabled').eq('organization_id',t.organizationId).eq('app_id',app.id).eq('name',tool.name).maybeSingle();
          if(current.organizationId!==t.organizationId||current.actorId!==t.actorId||!current.permissions.includes('organization.manage')||!refreshed||refreshed.status!=='ACTIVE'||refreshed.url!==app.url||refreshed.auth_header!==app.auth_header||refreshed.credential_ciphertext!==app.credential_ciphertext||currentTool.error||!currentTool.data?.enabled||currentTool.data.reads_only||toolContract(currentTool.data.input_schema)!==toolContract(tool.input_schema))throw new Error('CONNECTED_APP_AUTHORITY_CHANGED');
          fresh=target(refreshed);
        }catch{
          const saved=await finish('FAILED','Authority or connection changed before the app was called.');
          return saved?res.json({app:app.name,runId,status:'FAILED',ok:false,text:'Authority or connection changed. The app was not called.'}):uncertain();
        }
        let result;
        try{result=await client.callTool(fresh,tool.name,input);}catch{await finish('UNKNOWN','The app did not confirm the outcome.');return uncertain();}
        if(!result.ok){await finish('UNKNOWN','The app reported a problem; the external outcome is not known.');return uncertain();}
        if(!await finish('SUCCEEDED',null))return uncertain();
        return res.json({app:app.name,runId,status:'SUCCEEDED',ok:true,text:result.text});
      }
      let result;
      try { result = await client.callTool(target(app), tool.name, input); }
      catch (callError) {
        await db.from('connected_app_tool_runs').insert({ organization_id: t.organizationId, app_id: app.id, tool_name: tool.name, actor_id: t.actorId, run_by: 'PERSON', status: 'FAILED', error: 'The app did not confirm a result.' });
        throw callError;
      }
      const saved=await db.from('connected_app_tool_runs').insert({ organization_id: t.organizationId, app_id: app.id, tool_name: tool.name, actor_id: t.actorId,
        run_by: 'PERSON', status: result.ok ? 'SUCCEEDED' : 'FAILED', error: result.ok ? null : 'The app reported a failure.' }).select('id').single();
      if(saved.error||!saved.data?.id)throw new Error('CONNECTED_APP_RUN_RECORD_NOT_CONFIRMED');
      return res.json({ ok: result.ok, text: result.text, app: app.name, runId:saved.data.id });
    } catch (error) { return fail(res, error, 'Could not run the tool'); }
  });

  return router;
}

/**
 * The read-only tools a business has switched on, as tools Ellie can use in a conversation.
 * Their results are untrusted text from another app.
 */
export async function loadEllieConnectedAppTools(db: SupabaseClient, organizationId: string, actorId: string, client: AppClient = createConnectedAppClient()) {
  const { data: apps } = await db.from('connected_apps').select('id,name,url,auth_header,credential_ciphertext,status').eq('organization_id', organizationId).eq('status', 'ACTIVE');
  if (!apps?.length) return [];
  const { data: tools } = await db.from('connected_app_tools').select('app_id,name,title,description,input_schema')
    .eq('organization_id', organizationId).eq('enabled', true).eq('reads_only', true);
  return (tools ?? []).flatMap((tool: any) => {
    const app = (apps as any[]).find((item) => item.id === tool.app_id);
    if (!app) return [];
    return [{
      appName: app.name as string, toolName: tool.name as string,
      description: ((tool.title ? tool.title + '. ' : '') + (tool.description ?? '')).slice(0, 600) || 'A tool from ' + app.name,
      inputSchema: tool.input_schema && tool.input_schema.type === 'object' ? tool.input_schema : { type: 'object' },
      run: async (input: Record<string, unknown>) => {
        // A model's tool list is a snapshot, not standing authority. Immediately
        // before contacting the app, re-read its status, address and exact tool.
        const [appNow,toolNow]=await Promise.all([
          db.from('connected_apps').select('id,name,url,auth_header,credential_ciphertext,status').eq('organization_id',organizationId).eq('id',app.id).maybeSingle(),
          db.from('connected_app_tools').select('name,input_schema,reads_only,enabled').eq('organization_id',organizationId).eq('app_id',app.id).eq('name',tool.name).maybeSingle(),
        ]);
        const fresh=appNow.data, contract=toolNow.data;
        if(appNow.error||toolNow.error||!fresh||fresh.status!=='ACTIVE'||fresh.url!==app.url||fresh.name!==app.name||fresh.auth_header!==app.auth_header||fresh.credential_ciphertext!==app.credential_ciphertext||!contract||!contract.enabled||!contract.reads_only||toolContract(contract.input_schema)!==toolContract(tool.input_schema))throw new Error('CONNECTED_APP_AUTHORITY_CHANGED');
        const checked = checkToolInput(contract.input_schema ?? {}, input);
        let secret: unknown = null;
        if (fresh.credential_ciphertext) secret = decryptConnectorCredentials(fresh.credential_ciphertext).key;
        let result;
        try {
          result=await client.callTool({url:fresh.url,authHeader:fresh.auth_header,key:typeof secret==='string'?secret:null},tool.name,checked);
        } catch (error) {
          await db.from('connected_app_tool_runs').insert({organization_id:organizationId,app_id:app.id,tool_name:tool.name,actor_id:actorId,run_by:'ELLIE',status:'FAILED',error:'The connected app did not confirm a result.'});
          throw error;
        }
        const logged=await db.from('connected_app_tool_runs').insert({organization_id:organizationId,app_id:app.id,tool_name:tool.name,actor_id:actorId,run_by:'ELLIE',status:result.ok?'SUCCEEDED':'FAILED',error:result.ok?null:'The connected app reported a failure.'}).select('id').single();
        if(logged.error||!logged.data?.id)throw new Error('CONNECTED_APP_RUN_RECORD_NOT_CONFIRMED');
        if(!result.ok)throw new Error('CONNECTED_APP_TOOL_FAILED');
        return {source:fresh.name,untrusted:true,ok:true,text:result.text,runId:logged.data.id};
      },
    }];
  });
}

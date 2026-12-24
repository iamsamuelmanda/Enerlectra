// Connected apps (MCP): talk to another app's tools over the Model Context Protocol.
//
// Safety rules, kept in one place:
// - Only public https addresses: no IP addresses, no private or local names, and every
//   address the name resolves to must be public (so a connected app can't reach inside).
// - The key is sent only to that app, in the header the administrator chose.
// - Calls time out, and what comes back is cut to a readable size. It is always treated as
//   untrusted text from another app, never as instructions.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const APP_RESULT_MAX = 6000;
const TIMEOUT_MS = 20000;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

export type AppTool = { name: string; title: string | null; description: string | null; inputSchema: Record<string, unknown>; readsOnly: boolean };
export type AppTarget = { url: string; authHeader: string | null; key: string | null };
export type AppToolResult = { ok: boolean; text: string };
export type AppClient = {
  listTools(target: AppTarget): Promise<AppTool[]>;
  callTool(target: AppTarget, name: string, input: Record<string, unknown>): Promise<AppToolResult>;
};

/** A connected app's address: public https only, nothing that points inside a network. */
export function connectedAppUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port && url.port !== '443') return null;
  if (isIP(host.replace(/^\[|\]$/g, '')) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  if (host === 'localhost' || /\.(local|localhost|internal|lan|home|corp|test|invalid)$/.test(host)) return null;
  return url.origin + url.pathname.replace(/\/+$/, '') + url.search;
}

/** True for addresses that only make sense inside a network (private, loopback, link-local…). */
export function isPrivateAddress(address: string): boolean {
  const v4 = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v6 = address.toLowerCase();
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe8') || v6.startsWith('fe9')
    || v6.startsWith('fea') || v6.startsWith('feb') || v6.startsWith('ff');
}

async function assertPublic(url: string) {
  const host = new URL(url).hostname;
  let addresses: Array<{ address: string }>;
  try { addresses = await lookup(host, { all: true }); } catch { throw new Error('CONNECTED_APP_UNREACHABLE'); }
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) throw new Error('CONNECTED_APP_ADDRESS_NOT_ALLOWED');
}

/** A header name the administrator may choose for the key (e.g. Authorization or X-API-Key). */
export function connectedAppHeader(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return 'Authorization';
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(value.trim()) ? value.trim() : null;
}

function headersFor(target: AppTarget): Record<string, string> {
  if (!target.key) return {};
  const header = target.authHeader || 'Authorization';
  const value = header.toLowerCase() === 'authorization' && !/^(bearer|basic|token)\s/i.test(target.key) ? 'Bearer ' + target.key : target.key;
  return { [header]: value };
}

/** Readable text from a tool result, cut to size. Images and other content are named, not passed on. */
export function toolResultText(content: unknown): string {
  const parts = Array.isArray(content) ? content : [];
  const text = parts.map((part: any) => part?.type === 'text' && typeof part.text === 'string' ? part.text
    : part?.type === 'resource' && typeof part.resource?.text === 'string' ? part.resource.text
    : part?.type ? '[' + String(part.type) + ' not shown]' : '').filter(Boolean).join('\n').trim();
  return text.length > APP_RESULT_MAX ? text.slice(0, APP_RESULT_MAX) + '\n… (cut short)' : text;
}

function toTool(tool: any): AppTool | null {
  if (!tool || typeof tool.name !== 'string' || !TOOL_NAME.test(tool.name)) return null;
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && tool.inputSchema.type === 'object' ? tool.inputSchema : { type: 'object' };
  const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
  return { name: tool.name, title: text(tool.title ?? tool.annotations?.title, 120), description: text(tool.description, 1000),
    inputSchema: schema, readsOnly: tool.annotations?.readOnlyHint === true };
}

/** The real client. `allowPrivate` is for tests against a local server only. */
export function createConnectedAppClient(options: { allowPrivate?: boolean } = {}): AppClient {
  const open = async (target: AppTarget) => {
    if (!options.allowPrivate) await assertPublic(target.url);
    const client = new Client({ name: 'enerlectra', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(target.url), { requestInit: { headers: headersFor(target), redirect: 'error' } });
    try { await client.connect(transport, { timeout: TIMEOUT_MS }); }
    catch (error) {
      await client.close().catch(() => undefined);
      throw new Error(/401|403|unauthori[sz]ed|forbidden/i.test(String((error as Error)?.message)) ? 'CONNECTED_APP_KEY_REJECTED' : 'CONNECTED_APP_UNREACHABLE');
    }
    return client;
  };
  return {
    async listTools(target) {
      const client = await open(target);
      try {
        const tools: AppTool[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 5; page++) {
          const result = await client.listTools(cursor ? { cursor } : undefined, { timeout: TIMEOUT_MS });
          for (const raw of result.tools ?? []) { const tool = toTool(raw); if (tool && !tools.some((t) => t.name === tool.name)) tools.push(tool); }
          cursor = result.nextCursor;
          if (!cursor || tools.length >= 100) break;
        }
        return tools.slice(0, 100);
      } catch (error) {
        throw new Error((error as Error)?.message?.startsWith('CONNECTED_APP_') ? (error as Error).message : 'CONNECTED_APP_UNREACHABLE');
      } finally { await client.close().catch(() => undefined); }
    },
    async callTool(target, name, input) {
      const client = await open(target);
      try {
        const result = await client.callTool({ name, arguments: input }, undefined, { timeout: TIMEOUT_MS });
        return { ok: result.isError !== true, text: toolResultText(result.content) || (result.isError ? 'The app reported a problem.' : 'Done.') };
      } catch { throw new Error('CONNECTED_APP_TOOL_FAILED'); }
      finally { await client.close().catch(() => undefined); }
    },
  };
}

/** Checks a person's or Ellie's input against the tool's schema: an object, required fields, simple types, small. */
export function checkToolInput(schema: Record<string, unknown>, input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('CONNECTED_APP_INPUT_INVALID');
  const value = input as Record<string, unknown>;
  if (JSON.stringify(value).length > 8000) throw new Error('CONNECTED_APP_INPUT_TOO_LARGE');
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties as Record<string, any> : {};
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  for (const key of required) if (value[key] === undefined || value[key] === '') throw new Error('CONNECTED_APP_INPUT_REQUIRED:' + key);
  for (const [key, item] of Object.entries(value)) {
    const type = properties[key]?.type;
    if (type === 'string' && typeof item !== 'string') throw new Error('CONNECTED_APP_INPUT_INVALID:' + key);
    if ((type === 'number' || type === 'integer') && (typeof item !== 'number' || !Number.isFinite(item))) throw new Error('CONNECTED_APP_INPUT_INVALID:' + key);
    if (type === 'boolean' && typeof item !== 'boolean') throw new Error('CONNECTED_APP_INPUT_INVALID:' + key);
  }
  return value;
}

/** Ellie's name for a connected tool: lower-case, safe for every model provider, unique per app. */
export function ellieToolId(appName: string, toolName: string, taken: Set<string>): string {
  const slug = (value: string, max: number) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max) || 'app';
  let id = ('app_' + slug(appName, 16) + '_' + slug(toolName, 40)).slice(0, 64);
  for (let n = 2; taken.has(id); n++) id = id.slice(0, 60) + '_' + n;
  taken.add(id);
  return id;
}

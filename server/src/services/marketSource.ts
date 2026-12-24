import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

// Enerlectra Market reads the original announcement before Ellie writes anything.
// This module finds that original (news aggregators hide it behind their own link)
// and reads its text. It only fetches public web pages: never a private or local
// address, never with credentials, never more than a few redirects.

type Fetch = typeof fetch;
export type Resolve = (hostname: string) => Promise<Array<{ address: string }>>;
export type SourceOptions = { fetcher?: Fetch; resolve?: Resolve; timeoutMs?: number };
export type ArticleText = { url: string; title: string; description: string; text: string };

const PAGE_BYTES = 1_500_000;
const TEXT_CHARS = 8000;
const UA = 'EnerlectraMarket/1.0 (+https://enerlectra.com/market/)';
const defaultResolve: Resolve = async host => lookup(host, { all: true, verbatim: true });

/** True for loopback, private, link-local, carrier-grade NAT, multicast and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (isIP(ip) === 6) return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith('ff');
  return true;
}

/** A URL that is safe to fetch from the server: http(s), no credentials, standard port, public address. */
export async function publicHttpUrl(value: string, resolve: Resolve = defaultResolve): Promise<URL | null> {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!(url.protocol === 'https:' || url.protocol === 'http:') || url.username || url.password || url.href.length > 2000) return null;
  if (url.port && url.port !== '443' && url.port !== '80') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(local|internal|localhost|lan|home|corp)$/.test(host)) return null;
  if (isIP(host)) return isPrivateAddress(host) ? null : url;
  try {
    const addresses = await resolve(host);
    if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) return null;
  } catch { return null; }
  return url;
}

/** Fetches a public page, checking every redirect hop. Returns null when anything is off. */
async function fetchPublic(value: string, init: RequestInit, options: SourceOptions): Promise<{ url: string; response: Response } | null> {
  const fetcher = options.fetcher ?? fetch;
  let current = value;
  for (let hop = 0; hop < 5; hop++) {
    const url = await publicHttpUrl(current, options.resolve);
    if (!url) return null;
    const response = await fetcher(url.href, { ...init, redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs ?? 12_000) });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location');
      if (!next) return null;
      current = new URL(next, url).href;
      continue;
    }
    return response.ok ? { url: url.href, response } : null;
  }
  return null;
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    }
    return entities[code.toLowerCase()] ?? match;
  });
}
const clean = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function meta(html: string, names: string[]): string {
  for (const name of names) {
    const tag = html.match(new RegExp('<meta\\b[^>]*(?:name|property)=["\']' + name.replace(/[.:]/g, '\\$&') + '["\'][^>]*>', 'i'))?.[0];
    const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
    if (content) return clean(content);
  }
  return '';
}

/** The readable text of an article page: its title, description and paragraphs. No scripts are run. */
export function articleText(html: string): Omit<ArticleText, 'url'> {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  const title = meta(html, ['og:title', 'twitter:title']) || clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const description = meta(html, ['og:description', 'description', 'twitter:description']);
  const scope = body.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ?? body;
  const paragraphs = Array.from(scope.matchAll(/<(p|li|h2|h3|td)\b[^>]*>([\s\S]*?)<\/\1>/gi), m => clean(m[2]))
    .filter(p => p.length >= 30 && !/cookie|subscribe|newsletter|sign up|all rights reserved|javascript/i.test(p));
  const text = Array.from(new Set(paragraphs)).join('\n').slice(0, TEXT_CHARS);
  return { title: title.slice(0, 500), description: description.slice(0, 1000), text };
}

/** Reads an article. Null when the page cannot be fetched or has too little text to check a deal against. */
export async function readArticle(url: string, options: SourceOptions = {}): Promise<ArticleText | null> {
  let page: Awaited<ReturnType<typeof fetchPublic>>;
  try {
    page = await fetchPublic(url, { headers: { Accept: 'text/html,application/xhtml+xml;q=0.9', 'User-Agent': UA } }, options);
  } catch { return null; }
  if (!page) return null;
  const type = page.response.headers.get('content-type') ?? '';
  if (type && !/html|xml/i.test(type)) return null;
  const html = (await page.response.text()).slice(0, PAGE_BYTES);
  const article = articleText(html);
  if ((article.description.length + article.text.length) < 200) return null;
  return { url: page.url, ...article };
}

// Google News links (news.google.com/rss/articles/<id>) hide the publisher's URL.
// Older ids carry it inside the id; newer ones are exchanged through Google's page.
export function googleNewsArticleId(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.hostname !== 'news.google.com') return null;
    return url.pathname.match(/^\/(?:rss\/)?articles\/([A-Za-z0-9_-]{20,})$/)?.[1] ?? null;
  } catch { return null; }
}

/** Reads the publisher URL straight out of an older Google News id; null for newer ids. */
export function decodeLegacyGoogleNewsId(id: string): string | null {
  let bytes: Buffer;
  try { bytes = Buffer.from(id.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); } catch { return null; }
  let i = 0;
  if (bytes[0] === 0x08 && bytes[1] === 0x13 && bytes[2] === 0x22) i = 3;
  else return null;
  let length = 0, shift = 0;
  while (i < bytes.length) {
    const byte = bytes[i++];
    length |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
    shift += 7;
  }
  const inner = bytes.subarray(i, i + length).toString('latin1');
  return /^https?:\/\//.test(inner) ? inner : null;
}

/** The publisher URL behind a Google News link, or null when it cannot be found. */
export async function decodeGoogleNewsUrl(value: string, options: SourceOptions = {}): Promise<string | null> {
  const id = googleNewsArticleId(value);
  if (!id) return null;
  const legacy = decodeLegacyGoogleNewsId(id);
  if (legacy) return legacy;
  const fetcher = options.fetcher ?? fetch;
  try {
    const page = await fetcher('https://news.google.com/rss/articles/' + id, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(options.timeoutMs ?? 12_000) });
    if (!page.ok) return null;
    const html = (await page.text()).slice(0, PAGE_BYTES);
    const signature = html.match(/data-n-a-sg="([^"]+)"/)?.[1];
    const timestamp = html.match(/data-n-a-ts="([^"]+)"/)?.[1];
    if (!signature || !timestamp) return null;
    const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0],
      id, Number(timestamp), signature]);
    const body = new URLSearchParams({ 'f.req': JSON.stringify([[['Fbv4je', inner, null, 'generic']]]) });
    const response = await fetcher('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'User-Agent': UA }, body, signal: AbortSignal.timeout(options.timeoutMs ?? 12_000) });
    if (!response.ok) return null;
    const text = await response.text();
    const found = text.match(/\\"garturlres\\",\\"(https?:\/\/[^"\\]+)\\"/)?.[1];
    if (!found) return null;
    const url = new URL(found);
    return url.hostname.endsWith('google.com') ? null : url.href;
  } catch { return null; }
}

/** Where the original announcement lives: the link itself, or the publisher URL behind an aggregator link. */
export async function originalSourceUrl(value: string, options: SourceOptions = {}): Promise<string | null> {
  if (googleNewsArticleId(value)) return decodeGoogleNewsUrl(value, options);
  try { return new URL(value).hostname === 'news.google.com' ? null : value; } catch { return null; }
}

import { Worker } from 'node:worker_threads';
import { publicHttpUrl } from './marketSource.js';
import { DEMAND_USER_AGENT } from './marketDemandLeads.js';
import { robotsAllows } from './marketSourcingSearch.js';

const MAX_BYTES = 6 * 1024 * 1024;
const PARSE_MS = 6_000;
export const isDemandPdf = (raw: string) => {
  try { return /\.pdf$/i.test(new URL(raw).pathname); } catch { return false; }
};

const parseWorker = new URL('data:text/javascript,' + encodeURIComponent(`
import { parentPort, workerData } from 'node:worker_threads';
const { getDocument } = await import(workerData.pdfModule);
const task = getDocument({
  data: workerData.bytes, stopAtErrors: true, useSystemFonts: false,
  disableFontFace: true, useWasm: false, verbosity: 0
});
try {
  const pdf = await task.promise;
  if (pdf.numPages < 1 || pdf.numPages > 160) throw new Error('PDF page limit');
  const pages = [];
  let total = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) {
      if (!('str' in item)) continue;
      text += item.str + (item.hasEOL ? '\\n' : ' ');
      if (text.length > 20_000) throw new Error('PDF page text limit');
    }
    total += text.length;
    if (total > 650_000) throw new Error('PDF text limit');
    pages.push(text.trim());
    page.cleanup();
  }
  parentPort.postMessage(pages);
} finally { await task.destroy(); }
`));

/** Text only. No rendering, OCR, attachment processing, network loading, or execution of document actions. */
export async function demandPdfPages(bytes: Uint8Array): Promise<string[] | null> {
  if (bytes.length < 8 || bytes.length > MAX_BYTES || Buffer.from(bytes.subarray(0, 5)).toString() !== '%PDF-') return null;
  return new Promise(resolve => {
    const worker = new Worker(parseWorker, {
      execArgv: [], env: {}, workerData: { bytes, pdfModule: import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs') },
      resourceLimits: { maxOldGenerationSizeMb: 80, maxYoungGenerationSizeMb: 16 },
    });
    const finish = (pages: string[] | null) => { clearTimeout(timer); void worker.terminate().catch(() => {}); resolve(pages); };
    const timer = setTimeout(() => finish(null), PARSE_MS);
    worker.once('message', pages => finish(Array.isArray(pages) ? pages : null));
    worker.once('error', () => finish(null));
    worker.once('exit', () => finish(null));
  });
}

async function boundedBody(response: Response, limit: number): Promise<Uint8Array | null> {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Uint8Array.from(Buffer.concat(chunks, size));
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
}

/** Only fetches a known buyer's PDF from the approved publication host. Fails closed on missing rules. */
export function publicDemandPdf(fetchImpl: typeof fetch = fetch, validateUrl = publicHttpUrl) {
  return async (raw: string, sourceUrl: string): Promise<string[] | null> => {
    const source = new URL(sourceUrl);
    const signal = AbortSignal.timeout(12_000);
    const request = async (url: URL, accept: string) => {
      if (url.protocol !== 'https:' || url.origin !== source.origin || !(await validateUrl(url.href))) return null;
      return fetchImpl(url.href, { redirect: 'manual', signal, headers: { 'User-Agent': DEMAND_USER_AGENT, Accept: accept } });
    };
    if (!isDemandPdf(raw) || new URL(raw).origin !== source.origin) return null;
    const robotsResponse = await request(new URL('/robots.txt', source), 'text/plain');
    if (!robotsResponse?.ok) { await robotsResponse?.body?.cancel(); return null; }
    const robotsBytes = await boundedBody(robotsResponse, 500_000);
    if (!robotsBytes) return null;
    const rules = new TextDecoder().decode(robotsBytes);
    if (/<(?:!doctype|html)\b/i.test(rules)) return null;
    let current = new URL(raw);
    for (let i = 0; i < 3; i++) {
      if (!robotsAllows(rules, current.pathname, 'EnerlectraMarketDemand')) return null;
      const response = await request(current, 'application/pdf');
      if (!response) return null;
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        current = new URL(location, current);
        if (current.origin !== source.origin) return null;
        continue;
      }
      if (!response.ok || !/^(?:application\/(?:pdf|octet-stream))(?:$|;)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        return null;
      }
      const bytes = await boundedBody(response, MAX_BYTES);
      return bytes ? demandPdfPages(bytes) : null;
    }
    return null;
  };
}

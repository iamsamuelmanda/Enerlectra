import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

/** ZRA's own product types, 149,834 of them, as DigiTax publishes the list. Unpacked when someone searches and let go after. */
const FILE = new URL('../../assets/zra-item-classes.csv.gz', import.meta.url);
const KEEP_MS = 5 * 60_000;
export type ItemClass = { code: string; name: string };
let held: Promise<{ rows: string[]; low: string[] }> | null = null;
let letGo: ReturnType<typeof setTimeout> | undefined;

function list() {
  held ??= readFile(FILE).then(raw => promisify(gunzip)(raw)).then(raw => {
    const rows = raw.toString('utf8').split('\n').filter(row => /^\d{8},/.test(row));
    return { rows, low: rows.map(row => row.toLowerCase()) };
  }).catch(error => { held = null; throw error; });
  clearTimeout(letGo);
  letGo = setTimeout(() => { held = null; }, KEEP_MS); letGo.unref?.();
  return held;
}
/** What people in this trade write, and where ZRA's list files it. Only puts these first; the person still chooses. */
const EVERYDAY: Array<[RegExp, string[]]> = [
  [/\b(panels?|pv|modules?)\b/, ['32111701', '26111607']], [/\binverters?\b/, ['32121705', '39121006']], [/\bbatter(y|ies)\b/, ['26111711', '26111707', '26111701']],
  [/\b(mppt|charge controllers?|regulators?)\b/, ['26111733', '39121635']], [/\bcables?\b/, ['26121629']], [/\bbreakers?\b/, ['39121603']], [/\bpumps?\b/, ['40151510']],
  [/\b(labour|labor|install\w*|wiring|fitting)\b/, ['72151502', '72151524']], [/\b(commissioning|inspections?|testing)\b/, ['72151515']], [/\b(maintenance|servic\w*|repairs?)\b/, ['73152108']],
  [/\b(transport\w*|deliver\w*)\b/, ['78101808']],
];
const parse = (row: string): ItemClass => ({ code: row.slice(0, 8), name: row.slice(9).trim().replace(/^"|"$/g, '').replaceAll('""', '"').replace(/,$/, '').trim() });

export async function itemClass(code: string): Promise<ItemClass | null> {
  if (!/^\d{8}$/.test(code)) return null;
  const { rows } = await list(), found = rows.find(row => row.startsWith(code + ','));
  return found ? parse(found) : null;
}

/** Whole words count for more than parts of words, then the shortest name, which is the most general one. */
export async function searchItemClasses(query: string, limit = 20): Promise<ItemClass[]> {
  const words = [...new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1))].slice(0, 8);
  if (!words.length) return [];
  const stems = words.map(word => word.length > 4 ? word.replace(/(ies|y|es|s)$/, '') : word);
  const { rows, low } = await list();
  const first = new Set(EVERYDAY.flatMap(([said, codes]) => said.test(query.toLowerCase()) ? codes : []));
  const found: Array<{ row: string; score: number }> = [];
  for (let index = 0; index < low.length; index++) {
    let score = 0;
    for (const stem of stems) {
      const at = low[index].indexOf(stem);
      if (at < 0) continue;
      score += /[a-z0-9]/.test(low[index][at - 1] ?? ' ') ? 1 : 3;
    }
    if (first.has(low[index].slice(0, 8))) score += 1000 - 50 * [...first].indexOf(low[index].slice(0, 8));
    if (score) found.push({ row: rows[index], score });
  }
  return found.sort((a, b) => b.score - a.score || a.row.length - b.row.length || (a.row < b.row ? -1 : 1)).slice(0, limit).map(entry => parse(entry.row));
}

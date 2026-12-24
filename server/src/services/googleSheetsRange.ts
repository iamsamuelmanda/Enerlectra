import { createHash } from 'node:crypto';

export const GOOGLE_SHEETS_READ_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
// Preview is fail-closed: one full organization UUID; never match a display name, prefix or arbitrary list.
const organizationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function googleSheetsEnabled(organizationId?: string): boolean {
  if (process.env.PLATFORM_GOOGLE_SHEETS_ENABLED === 'true') return true;
  const preview = process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID?.trim();
  return Boolean(preview && organizationId && organizationUuid.test(preview) &&
    organizationId.toLowerCase() === preview.toLowerCase());
}
type GoogleSheetsRange = { spreadsheetId: string; sheetTitle: string; range: string };
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function decode(v: string) { return [...v].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0); }

export function parseGoogleSheetsRange(value: unknown): GoogleSheetsRange | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const x=value as Record<string,unknown>;
  if (Object.keys(x).sort().join(',') !== 'range,sheetTitle,spreadsheetId' ||
      typeof x.spreadsheetId !== 'string' || !/^[a-zA-Z0-9_-]{12,128}$/.test(x.spreadsheetId) ||
      typeof x.sheetTitle !== 'string' || !x.sheetTitle.trim() || x.sheetTitle.length>100 || /[\x00-\x1f\x7f]/.test(x.sheetTitle) ||
      typeof x.range !== 'string') return null;
  const range=x.range.trim().toUpperCase(), m=/^([A-Z]{1,2})([1-9]\d{0,5}):([A-Z]{1,2})([1-9]\d{0,5})$/.exec(range);
  if (!m) return null;
  const width=decode(m[3])-decode(m[1])+1, height=Number(m[4])-Number(m[2])+1;
  if(width<1||width>26||height<2||height>101) return null;
  return {spreadsheetId:x.spreadsheetId,sheetTitle:x.sheetTitle,range};
}
export function sheetsSelection(configuration: unknown) {
  if (!configuration || typeof configuration!=='object' || Array.isArray(configuration)) return null;
  const input=configuration as Record<string,unknown>;
  const config=parseGoogleSheetsRange(input.google_sheets_range);
  const revision=input.google_sheets_range_revision;
  const identity=input.provider_identity;
  const subject=identity && typeof identity==='object' ? (identity as {subject?:unknown}).subject : undefined;
  if (!config || typeof revision!=='string' || !/^[0-9a-f-]{36}$/.test(revision) ||
      typeof subject!=='string' || !subject || subject!==input.google_sheets_range_subject) return null;
  return {config,revision};
}
export function succeededSheetsSelection(configuration:unknown) {
  const selection=sheetsSelection(configuration);
  const sync=(configuration as {google_sheets_sync?:{revision?:unknown;succeededAt?:unknown;runId?:unknown}}|null)?.google_sheets_sync;
  const lastSyncAt=sync?.succeededAt;
  const runId=sync?.runId;
  return selection && sync?.revision===selection.revision && typeof lastSyncAt==='string' && Number.isFinite(Date.parse(lastSyncAt))
    && typeof runId==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)
    ? {...selection,lastSyncAt,runId} : null;
}
export function sheetsSnapshotId(config:GoogleSheetsRange, revision:string, runId?:string) { return 'range-v2:' + digest([config,revision,runId]); }
export function sheetsValuesUrl(config:GoogleSheetsRange) {
  const a1="'" + config.sheetTitle.replaceAll("'","''") + "'!" + config.range;
  return 'https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(config.spreadsheetId)+'/values/'+encodeURIComponent(a1)+'?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE';
}
export function normalizeSheetsSnapshot(config: GoogleSheetsRange, value: unknown, revision: string, runId: string) {
  const m=/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(config.range)!;
  const width=decode(m[3])-decode(m[1])+1, first=Number(m[2]), height=Number(m[4])-first+1;
  if (value !== undefined && (!Array.isArray(value) || value.length>height)) throw new Error('GOOGLE_SHEETS_INVALID_RESPONSE');
  const raw=Array.isArray(value)?value:[];
  function cells(row: unknown) {
    if (!Array.isArray(row) || row.length>width || row.some(v=>typeof v!=='string'||v.length>500)) throw new Error('GOOGLE_SHEETS_CELL_LIMIT');
    return Array.from({length:width},(_,i)=>(row[i] as string|undefined)??'');
  }
  const headers=raw.length?cells(raw[0]):[];
  const seen = new Set<string>();
  const rows=raw.slice(1).flatMap((row,i)=>{
    const values=cells(row);
    if (!values.some(v=>v.trim())) return [];
    const key=values[0].trim();
    if (!key || key.length>128 || seen.has(key)) throw new Error('GOOGLE_SHEETS_ROW_ID_REQUIRED');
    seen.add(key);
    return [{rowKey:digest([config.spreadsheetId,config.sheetTitle,key]),rowNumber:first+i+1,values}];
  });
  if (rows.length && !headers[0]?.trim()) throw new Error('GOOGLE_SHEETS_HEADER_REQUIRED');
  return {id:sheetsSnapshotId(config,revision,runId), name:config.sheetTitle, firstSheetTitle:config.sheetTitle, range:config.range, headers, rows, resourceKind:'google_sheets',
    epistemicStatus:'REPORTED', sourceUri:'https://docs.google.com/spreadsheets/d/'+encodeURIComponent(config.spreadsheetId)+'/edit'};
}

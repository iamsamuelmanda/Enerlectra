export const PICKER_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
export type PickerConfig = {clientId:string; key:string; projectNumber:string};

export function acceptsPickerToken(response:{access_token?:string;scope?:string;error?:string}) {
 const scopes = new Set(response.scope?.trim().split(/\s+/));
 return !response.error && Boolean(response.access_token) && scopes.size===1 && scopes.has(PICKER_SCOPE);
}

export function pickedSheetId(doc: {id?:unknown; mimeType?:unknown} | undefined) {
 return doc?.mimeType===SHEET_MIME && typeof doc.id==='string' && /^[A-Za-z0-9_-]{12,128}$/.test(doc.id) ? doc.id : null;
}

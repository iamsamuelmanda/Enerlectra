export type GoogleSheetRange = {spreadsheetId:string;sheetTitle:string;range:string};

const idShape = /^[A-Za-z0-9_-]{12,128}$/;
export function readGoogleSpreadsheetId(input:string): string | null {
 const trimmed=input.trim();
 if(idShape.test(trimmed))return trimmed;
 try {
   const url=new URL(trimmed), match=/^\/spreadsheets\/d\/([A-Za-z0-9_-]{12,128})(?:\/|$)/.exec(url.pathname);
   return url.origin==='https://docs.google.com' && !url.username && !url.password && match ? match[1] : null;
 } catch {return null;}
}

export function parseGoogleSheetRange(input:{spreadsheet:string;sheetTitle:string;range:string}): GoogleSheetRange | null {
 const spreadsheetId=readGoogleSpreadsheetId(input.spreadsheet),sheetTitle=input.sheetTitle.trim(),range=input.range.trim().toUpperCase();
 const match=/^([A-Z]{1,2})([1-9][0-9]{0,5}):([A-Z]{1,2})([1-9][0-9]{0,5})$/.exec(range);
 if(!spreadsheetId || !sheetTitle || sheetTitle.length>100 || !match)return null;
 const column=(letters:string)=>[...letters].reduce((result,char)=>result*26+char.charCodeAt(0)-64,0);
 const width=column(match[3])-column(match[1])+1, height=Number(match[4])-Number(match[2])+1;
 if(width<1||width>26||height<2||height>101)return null;
 return {spreadsheetId,sheetTitle,range};
}

type Cell=string|number|boolean|null;
export function readGoogleSheetSnapshot(value:Record<string,unknown>) {
 if(value.epistemicStatus!=='REPORTED' || !Array.isArray(value.headers) || !Array.isArray(value.rows))return null;
 if(value.headers.length>26||value.rows.length>100||value.headers.some(x=>typeof x!=='string'))return null;
 const headers=value.headers.map((x,index)=>x.trim()||'Column '+(index+1));
 if(!headers.length&&value.rows.length)return null;
 const rows:Array<{rowKey:string;values:Cell[]}>=[], keys=new Set<string>();
 const all=value.rows.slice(0,100);
 for(const row of all) {
   if(!row || typeof row!=='object' || typeof row.rowKey!=='string' || !row.rowKey.trim() || keys.has(row.rowKey) || !Array.isArray(row.values) || row.values.length>headers.length) return null;
   const values:Cell[]=row.values.map((v:unknown)=>typeof v==='string'||typeof v==='number'||typeof v==='boolean'?v:null);
   keys.add(row.rowKey);
   rows.push({rowKey:row.rowKey,values});
 }
 return {headers,rows,sheetTitle:typeof value.firstSheetTitle==='string'?value.firstSheetTitle:typeof value.sheetTitle==='string'?value.sheetTitle:'',range:typeof value.range==='string'?value.range:''};
}

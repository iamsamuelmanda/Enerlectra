import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';

// Read only explicit equipment quantity columns in a buyer-published table. No electrical sizing,
// conversion of kWp to module count, inferred make/model, tender status, supplier contact or order.
export type EquipmentRequirement = { id:string; description:string; quantity:number; unit:'EACH'|'UNSTATED'; model:string|null; sourceUrl:string; page:number|null; row:number; guideline:boolean };
export type EquipmentRead = { rows:EquipmentRequirement[]; state:'PARTIAL'|'MISSING'; note:string };
const LIMIT=40, sourceLimit=160;
const compact=(v:string)=>v.replace(/\s+/g,' ').trim();
const equipment=/\b(?:pv (?:module|panel)s?|solar (?:module|panel)s?|photovoltaic (?:module|panel)s?|inverter(?:[- /]charger)?s?|(?:lithium|li[- ]ion|lead[- ]acid|solar|storage|deep[- ]cycle)\s+(?:ion\s+)?batter(?:y|ies)|batter(?:y|ies)|charge controllers?|mppt controllers?|solar (?:submersible )?pumps?)\b/i;
const bundled=/\b(?:lot|lump sum|allowance|labour|labor|cable|cabinet|breaker|surge protector|fuse|connector|rack|support structure|mounting structure|accessories|contingency|sub[- ]?total|grand total|assessment|testing|commissioning|wiring|installation service|training)\b/i;
const uncertain=/\b(?:tbc|tbd|to be determined|to be confirmed|as required|minimum quantity|up to|approximate quantity|estimated quantity|quantity TBD)\b/i;
const safeText=(v:string)=>v.length>0&&v.length<=240&&!/[@<>{}\x00-\x1f]|https?:\/\/|\b\+?260\s?\d{8,}/i.test(v);
const safeSource=(v:string)=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password&&u.href.length<=2000?u.href:null;}catch{return null;}};
const quantity=(v:string)=>{const q=compact(v);if(!/^(?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3}){1,2})$/.test(q))return null;const n=Number(q.replace(/,/g,''));return n>0&&n<=100000?n:null;};
const unit=(v:string):EquipmentRequirement['unit']|null=>{const u=compact(v).toLowerCase();return !u?'UNSTATED':/^(?:each|ea\.?|pcs?\.?|pieces?|units?|nos?\.?|number)$/.test(u)?'EACH':null;};
const exactModel=(v:string|null)=>{if(!v)return null;const s=compact(v);return s.length<=100&&/\d/.test(s)&&/^[a-z0-9][a-z0-9 _./+-]*$/i.test(s)&&!/(?:\bor\b|equivalent|alternative|\bk(?:w|va|wh)\b|\b(?:volts?|watts?)\b)/i.test(s)&&!/^(?:\d+(?:\.\d+)?\s*(?:kw|kva|kwh|v|ah|w))$/i.test(s)?s:null;};
function marker(description:string){const m=description.match(/\b(?:model|sku|part (?:number|no\.?))\s*:\s*([a-z0-9][a-z0-9./_+-]{2,80})(?=\s*(?:[;,)]|$))/i);return exactModel(m?.[1]??null);}
type Header={description:number;qty:number;unit:number;model:number;size:number;trailingPrices:number};
function header(cells:string[]):Header|null{
 const list=cells.map(c=>compact(c).toLowerCase().replace(/[:.]/g,''));
 const q=list.flatMap((v,i)=>/^(?:qty|quantity|quantity required|required quantity)$/.test(v)?[i]:[]);
 const d=list.flatMap((v,i)=>/^(?:description|item description|equipment description|equipment|item|material description|specification|description of goods)$/.test(v)?[i]:[]);
 // Item number is not the description; prefer explicitly named description columns.
 const desc=d.find(i=>/description|equipment|specification/.test(list[i]))??d[0];
 if(q.length!==1||desc===undefined||desc===q[0]||list.some(v=>/^(?:qty|quantity)\s+.+/.test(v)&&!['quantity required'].includes(v)))return null;
 let trailingPrices=0;for(let i=list.length-1;i>q[0]&&/^(?:rate|unit rate|price|unit price|amount|total amount|total price|supply rate|install rate)$/.test(list[i]);i--)trailingPrices++;
 return {description:desc,qty:q[0],unit:list.findIndex(v=>/^(?:unit|uom|unit of measure)$/.test(v)),model:list.findIndex(v=>/^(?:model|exact model|part number|sku|make and model)$/.test(v)),size:list.length,trailingPrices};
}
function fromCells(cells:string[],h:Header,sourceUrl:string,page:number|null,row:number,guideline:boolean):EquipmentRequirement|null{
 if(cells.length>h.size||cells.length<h.size-h.trailingPrices)return null;
 const description=compact(cells[h.description]??'');
 const count=quantity(cells[h.qty]??''); const u=unit(h.unit<0?'':cells[h.unit]??'');
 if(!count||!u||!safeText(description)||!equipment.test(description)||bundled.test(description)||uncertain.test(description))return null;
 const model=exactModel(h.model<0?null:cells[h.model]??null)??marker(description);
 const id=createHash('sha256').update(JSON.stringify([sourceUrl,page,row,description,count,u,model,guideline])).digest('hex').slice(0,24);
 return {id,description,quantity:count,unit:u,model,sourceUrl,page,row,guideline};
}
const result=(rows:EquipmentRequirement[]):EquipmentRead=>({rows:rows.slice(0,LIMIT),state:rows.length?'PARTIAL':'MISSING',note:rows.length?'These are explicit equipment rows only. Check the latest full bill of quantities and technical specification; no model or complete project scope is inferred.':'No unambiguous equipment quantity rows were extracted. Obtain the actual bill of quantities.'});
function splitRow(line:string){return line.includes('|')?line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(compact):line.trim().split(/[ \t]{2,}/).map(compact).filter(Boolean);}
/** PDF reader keeps actual page provenance. Only explicit table headers and row boundaries are trusted. */
export function pdfEquipmentRequirements(pages:string[],rawUrl:string):EquipmentRead{
 const sourceUrl=safeSource(rawUrl);const rows:EquipmentRequirement[]=[];if(!sourceUrl)return result(rows);
 for(let p=0;p<Math.min(pages.length,sourceLimit);p++){
  let h:Header|null=null, guideline=false;let n=0;
  for(const line of pages[p].slice(0,20000).split(/\r?\n/)){
   n++;const clean=compact(line);if(!clean)continue;
   if(/\b(?:bill of quantities|schedule of requirements|equipment quantities)\b/i.test(clean)){guideline=/\b(?:guideline|sample|indicative|recommended|example)\b/i.test(clean);h=null;continue;}
   const cells=splitRow(line);
   const next=header(cells);if(next){h=next;continue;}
   if(!h)continue;
   if(/^(?:evaluation criteria|technical criteria|appendix\s+[a-z0-9]+|sub[- ]?total|grand total|notes?:|terms and conditions|general conditions)\b/i.test(clean)){h=null;continue;}
   const r=fromCells(cells,h,sourceUrl,p+1,n,guideline);if(r)rows.push(r);
   else if(cells.length>h.size||cells.length<h.size-h.trailingPrices){ h=null; } // ambiguous wrapped rows are not guessed or joined
   if(rows.length>=LIMIT)return result(rows);
  }
 }
 return result(rows);
}
type Node=Tree.Node;type Element=Tree.Element;
const isElement=(n:Node):n is Element=>'tagName' in n;
const children=(n:Node):Node[]=>'childNodes' in n?n.childNodes:[];
function nodes(root:Node,tag:string):Element[]{const out:Element[]=[];const walk=(x:Node,depth:number)=>{if(depth>40||out.length>500)return;if(isElement(x)){if(['script','style','template','noscript','iframe','form','nav','header','footer'].includes(x.tagName)||x.attrs.some(a=>a.name==='hidden'||a.name==='aria-hidden'&&a.value==='true'))return;if(x.tagName===tag)out.push(x);}for(const c of children(x))walk(c,depth+1);};walk(root,0);return out;}
function text(n:Node):string{return n.nodeName==='#text'&&'value'in n?n.value:children(n).map(text).join(' ');}
export function htmlEquipmentRequirements(html:string,rawUrl:string):EquipmentRead{
 const sourceUrl=safeSource(rawUrl);const rows:EquipmentRequirement[]=[];if(!sourceUrl)return result(rows);
 const doc=parse(html.slice(0,1_500_000));
 let tableNo=0;
 for(const table of nodes(doc,'table').slice(0,30)){
  tableNo++;if(nodes(table,'table').length!==1)continue; // no nested layouts
  const caption=nodes(table,'caption').map(text).join(' ');
  const guideline=/\b(?:guideline|sample|indicative|recommended|example)\b/i.test(caption)||/\bbill of quantities[^<]{0,70}\b(?:guideline|sample|indicative|recommended|example)\b/i.test(html);
  let h:Header|null=null;let row=0;
  for(const tr of nodes(table,'tr')){
   row++;
   const cols=children(tr).filter(isElement).filter(c=>c.tagName==='td'||c.tagName==='th');
   if(cols.some(c=>c.attrs.some(a=>['rowspan','colspan'].includes(a.name)&&a.value!=='1'))){h=null;continue;}
   const cells=cols.map(c=>compact(text(c)));const next=header(cells);if(next){h=next;continue;}
   if(!h)continue;
   const r=fromCells(cells,h,sourceUrl,null,tableNo*10000+row,guideline);if(r)rows.push(r);
   if(rows.length>=LIMIT)return result(rows);
  }
 }
 return result(rows);
}
/** Only one unambiguous explicitly labelled, same-origin public PDF may be considered.
 * The existing bounded reader separately checks robots, DNS and response bytes. Never follow an external or ambiguous link. */
export function linkedEquipmentPdf(html:string,rawUrl:string):string|null{
 const sourceUrl=safeSource(rawUrl);if(!sourceUrl)return null;
 const source=new URL(sourceUrl);const urls=new Set<string>();
 for(const a of nodes(parse(html.slice(0,1_500_000)),'a')){
  if(!/\b(?:bill of quantities|boq|equipment schedule|technical specifications|schedule of requirements)\b/i.test(compact(text(a))))continue;
  try{const u=new URL(a.attrs.find(x=>x.name==='href')?.value??'',source);if(u.origin===source.origin&&u.protocol==='https:'&&!u.username&&!u.password&&/\.pdf$/i.test(u.pathname)){u.hash='';urls.add(u.href);}}catch{}
 }
 return urls.size===1?[...urls][0]:null;
}
/** Sanitize stored data before public projection; never expose raw notices, email addresses or private review state. */
export function publicEquipmentRows(value:unknown,noticeUrl:string):EquipmentRequirement[]{
 if(!Array.isArray(value)||!safeSource(noticeUrl))return [];
 const origin=new URL(noticeUrl).origin;const out:EquipmentRequirement[]=[];
 for(const r of value.slice(0,LIMIT)){
  const s=safeSource(String(r?.sourceUrl??''));
  if(!s||new URL(s).origin!==origin||typeof r.description!=='string'||!safeText(r.description)||!equipment.test(r.description)||bundled.test(r.description)||!/^([0-9a-f]{24})$/.test(r.id??'')||quantity(String(r.quantity))!==r.quantity||!['EACH','UNSTATED'].includes(r.unit)||!Number.isSafeInteger(r.row)||r.row<1||!(r.page===null||Number.isInteger(r.page)&&r.page>0&&r.page<=160))continue;
  out.push({id:r.id,description:r.description,quantity:r.quantity,unit:r.unit,model:exactModel(typeof r.model==='string'?r.model:null),sourceUrl:s,page:r.page,row:r.row,guideline:r.guideline===true});
 }return out;
}

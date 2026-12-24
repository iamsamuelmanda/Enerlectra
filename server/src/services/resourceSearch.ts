// PostgREST filter values are quoted so names containing commas, parentheses,
// quotes or backslashes remain data rather than additional filter expressions.
export function resourceSearchFilter(fields:readonly string[],search:string, mode: 'contains' | 'exact' = 'contains'):string {
  const escaped = search.replace(/[\\%_]/g,'\\$&');
  const pattern=JSON.stringify(mode === 'exact' ? escaped : '%'+escaped+'%');
  return fields.map(field=>`${field}.ilike.${pattern}`).join(',');
}
export function resourceSearchOptions(query:Record<string,unknown>){
  const paged=['search','page','pageSize','siteId','recordId'].some(key=>query[key]!==undefined);
  const integer=(value:unknown,fallback:number,max:number)=>value===undefined?fallback:typeof value==='string'&&/^[1-9]\d*$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)<=max?Number(value):null;
  const page=integer(query.page,1,100000),pageSize=integer(query.pageSize,20,100);
  if(page===null||pageSize===null||(query.search!==undefined&&typeof query.search!=='string')||(typeof query.search==='string'&&query.search.length>120))return null;
  if(query.siteId!==undefined&&(typeof query.siteId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(query.siteId)))return null;
  if(query.recordId!==undefined&&(typeof query.recordId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(query.recordId)))return null;
  return {recordId:query.recordId as string|undefined,paged,page,pageSize,search:typeof query.search==='string'?query.search.trim().replace(/\s+/g,' '):'',siteId:query.siteId as string|undefined};
}
export async function resourcePage(query:any,countQuery:()=>PromiseLike<any>,page:number,pageSize:number){
  const result=await query.range((page-1)*pageSize,page*pageSize-1);
  if(result.error?.code==='PGRST103'&&page>1){
    const total=await countQuery();if(total.error)throw total.error;
    return {data:[],total:total.count??0};
  }
  if(result.error)throw result.error;
  return {data:result.data??[],total:result.count??0};
}

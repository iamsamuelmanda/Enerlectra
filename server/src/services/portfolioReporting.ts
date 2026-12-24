import type {SupabaseClient} from '@supabase/supabase-js';

export const PORTFOLIO_METRICS=[
  {key:'customers',label:'Customer records',table:'customers',capability:'CUSTOMER_MANAGEMENT',permission:'customer.read'},
  {key:'sites',label:'Sites',table:'sites',capability:'SITE_MANAGEMENT',permission:'site.read'},
  {key:'assets',label:'Equipment',table:'assets',capability:'SITE_MANAGEMENT',permission:'asset.read'},
  {key:'open_installations',label:'Open installation orders',table:'installation_orders',capability:'INSTALLATION',permission:'site.read',statuses:['OPEN','PLANNED','SCHEDULED','IN_PROGRESS','ON_HOLD']},
  {key:'open_commissioning',label:'Open commissioning runs',table:'commissioning_runs',capability:'COMMISSIONING',permission:'site.read',statuses:['OPEN','IN_PROGRESS','FAILED','REQUIRES_RETEST']},
  {key:'open_warranty',label:'Open warranty claims',table:'warranty_claims',capability:'WARRANTY',permission:'customer.read',statuses:['OPEN','UNDER_REVIEW','APPROVED','IN_REPAIR']},
  {key:'active_maintenance',label:'Active maintenance plans',table:'maintenance_plans',capability:'MAINTENANCE',permission:'site.read',statuses:['ACTIVE']},
  {key:'open_field_service',label:'Open field visits',table:'field_service_orders',capability:'FIELD_SERVICE',permission:'site.read',statuses:['OPEN','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS']},
  {key:'open_reconciliation',label:'Unresolved payment checks',table:'payment_reconciliation_cases',capability:'PAYMENT_RECONCILIATION',permission:'organization.manage',statuses:['OPEN','UNMATCHED','PARTIALLY_MATCHED','DISPUTED']},
  {key:'overdue_collections',label:'Overdue payment obligations',table:'collection_obligations',capability:'COLLECTIONS',permission:'organization.manage',statuses:['OPEN','PARTIALLY_PAID'],dueBeforeNow:true},
  {key:'open_support_cases',label:'Open customer cases',table:'customer_support_cases',capability:'CUSTOMER_SUPPORT',permission:'customer.read',statuses:['OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER']},
  {key:'open_remote_service',label:'Open remote service sessions',table:'remote_service_sessions',capability:'REMOTE_SERVICE',permission:'site.read',statuses:['REQUESTED','APPROVAL_PENDING','APPROVED','ACTIVE']},
  {key:'open_monitoring_alerts',label:'Open monitoring alerts',table:'monitoring_alerts',capability:'MONITORING',permission:'situation.read',statuses:['OPEN','ACKNOWLEDGED','INVESTIGATING','ESCALATED']},
  {key:'active_contracts',label:'Active contracts',table:'contracts',capability:'CONTRACT_MANAGEMENT',permission:'customer.read',statuses:['ACTIVE']},
  {key:'open_work',label:'Open work',table:'work_items',permission:'work.read',statuses:['OPEN','ASSIGNED','IN_PROGRESS']},
  {key:'overdue_work',label:'Overdue work',table:'work_items',permission:'work.read',statuses:['OPEN','ASSIGNED','IN_PROGRESS'],dueBeforeNow:true},
] as const;
export const PORTFOLIO_STATUS_GROUPS:Record<string,readonly string[]>={
  customers:['ACTIVE','INACTIVE','ARCHIVED'],sites:['ACTIVE','INACTIVE','ARCHIVED'],assets:['ACTIVE','INACTIVE','FAULTED','RETIRED'],
  open_installations:['OPEN','PLANNED','SCHEDULED','IN_PROGRESS','ON_HOLD'],open_commissioning:['OPEN','IN_PROGRESS','FAILED','REQUIRES_RETEST'],
  open_warranty:['OPEN','UNDER_REVIEW','APPROVED','IN_REPAIR'],active_maintenance:['ACTIVE'],open_field_service:['OPEN','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS'],
  open_reconciliation:['OPEN','UNMATCHED','PARTIALLY_MATCHED','DISPUTED'],overdue_collections:['OPEN','PARTIALLY_PAID'],
  open_support_cases:['OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER'],open_remote_service:['REQUESTED','APPROVAL_PENDING','APPROVED','ACTIVE'],
  open_monitoring_alerts:['OPEN','ACKNOWLEDGED','INVESTIGATING','ESCALATED'],active_contracts:['ACTIVE'],open_work:['OPEN','ASSIGNED','IN_PROGRESS'],overdue_work:['OPEN','ASSIGNED','IN_PROGRESS'],
};
export type PortfolioFilters={createdFrom?:string;createdTo?:string};
export function validPortfolioDimensions(value:unknown,metrics:readonly string[]): value is string[]{
  return Array.isArray(value)&&value.length<=1&&value.every(item=>item==='status')&&(!value.includes('status')||metrics.every(key=>Boolean(PORTFOLIO_STATUS_GROUPS[key])));
}
export async function runPortfolioMetrics(serviceDb:SupabaseClient,organizationId:string,selected:readonly string[],generatedAt:string,filters:PortfolioFilters,dimensions:readonly string[]=[]){
  return Promise.all(selected.map(async key=>{
   const spec=PORTFOLIO_METRICS.find(item=>item.key===key)!;
   const makeQuery=(status?:string)=>{let query:any=serviceDb.from(spec.table).select('id',{count:'exact',head:true}).eq('organization_id',organizationId);if('statuses'in spec&&spec.statuses)query=query.in('status',spec.statuses);if(status)query=query.eq('status',status);if('dueBeforeNow'in spec&&spec.dueBeforeNow)query=query.lt('due_at',generatedAt);if(filters.createdFrom)query=query.gte('created_at',filters.createdFrom+'T00:00:00.000Z');if(filters.createdTo)query=query.lt('created_at',new Date(Date.parse(filters.createdTo+'T00:00:00.000Z')+86400000).toISOString());return query;};
   const result=await makeQuery();if(result.error)throw result.error;
   if(!dimensions.includes('status'))return {key:spec.key,label:spec.label,value:result.count??0,available:true};
   const statuses=PORTFOLIO_STATUS_GROUPS[key];
   const grouped=await Promise.all(statuses.map(async status=>{const item=await makeQuery(status);if(item.error)throw item.error;return {key:status,label:status.replaceAll('_',' ').toLowerCase().replace(/\b\w/g,char=>char.toUpperCase()),value:item.count??0};}));
   const classified=grouped.reduce((sum,item)=>sum+item.value,0),other=(result.count??0)-classified;
   if(other>0)grouped.push({key:'OTHER',label:'Other',value:other});
   return {key:spec.key,label:spec.label,value:result.count??0,available:true,breakdown:grouped};
  }));
}

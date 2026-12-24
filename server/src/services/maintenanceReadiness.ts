import type {SupabaseClient} from '@supabase/supabase-js';

type Plan={site_id:string|null;asset_id:string|null;owner_id:string|null};
export type MaintenanceSourceSetup='SITE_UNAVAILABLE'|'EQUIPMENT_CHANGED'|'CUSTOMER_UNAVAILABLE'|'OWNER_UNAVAILABLE';

// Read-only guidance for the workspace. The scheduling transaction rechecks
// these sources under its own authority before creating any work.
export async function maintenanceSourceSetup(db:SupabaseClient,organizationId:string,plan:Plan):Promise<MaintenanceSourceSetup|null>{
  const [site,asset,owner,membership]=await Promise.all([
    plan.site_id?db.from('sites').select('id,customer_id,status').eq('organization_id',organizationId).eq('id',plan.site_id).maybeSingle():Promise.resolve({data:null,error:null}),
    plan.asset_id?db.from('assets').select('id,site_id,customer_id').eq('organization_id',organizationId).eq('id',plan.asset_id).maybeSingle():Promise.resolve({data:null,error:null}),
    plan.owner_id?db.from('actors').select('id,status').eq('id',plan.owner_id).maybeSingle():Promise.resolve({data:null,error:null}),
    plan.owner_id?db.from('memberships').select('id').eq('organization_id',organizationId).eq('actor_id',plan.owner_id).eq('status','ACTIVE').maybeSingle():Promise.resolve({data:null,error:null}),
  ]);
  for(const result of [site,asset,owner,membership])if(result.error)throw result.error;
  if(!site.data||site.data.status!=='ACTIVE')return 'SITE_UNAVAILABLE';
  if(plan.asset_id&&(!asset.data||asset.data.site_id!==plan.site_id||(asset.data.customer_id&&site.data.customer_id&&asset.data.customer_id!==site.data.customer_id)))return 'EQUIPMENT_CHANGED';
  const customerId=site.data.customer_id??asset.data?.customer_id;
  if(customerId){
    const customer=await db.from('customers').select('id,status').eq('organization_id',organizationId).eq('id',customerId).maybeSingle();
    if(customer.error)throw customer.error;
    if(!customer.data||customer.data.status!=='ACTIVE')return 'CUSTOMER_UNAVAILABLE';
  }
  if(plan.owner_id&&(!owner.data||owner.data.status!=='ACTIVE'||!membership.data))return 'OWNER_UNAVAILABLE';
  return null;
}

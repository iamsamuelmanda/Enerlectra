import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

function bearer(req:Request):string {
  const value=req.headers.authorization;
  return typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7).trim():'';
}
async function identity(db:SupabaseClient,value:string):Promise<User|null> {
  if(!value)return null;
  const {data,error}=await db.auth.getUser(value);
  return error||!data.user?.email_confirmed_at?null:data.user;
}
function fail(error:unknown,res:Response) {
  if(error instanceof TenantContextError) return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
  return res.status(500).json({error:'Billing operation failed',code:'BILLING_OPERATION_FAILED'});
}
function validAmount(value:unknown):number|null {
  const amount=typeof value==='number'?value:Number(value);
  return Number.isFinite(amount)&&amount>0&&amount<=100000000&&Math.round(amount*100)===amount*100?Number(amount.toFixed(2)):null;
}
export function addBillingPeriod(start:Date,interval:'QUARTERLY'|'ANNUAL'):string {
  const months=interval==='QUARTERLY'?3:12;
  const target=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+months,1));
  const lastDay=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
  target.setUTCDate(Math.min(start.getUTCDate(),lastDay));
  return target.toISOString().slice(0,10);
}
function invoiceNumber():string {
  return 'ENE-'+new Date().getUTCFullYear()+'-'+crypto.randomUUID().replaceAll('-','').slice(0,10).toUpperCase();
}

export function createOrganizationBillingRouter(authDb:SupabaseClient,serviceDb:SupabaseClient):Router {
  const router=Router();
  const resolver=createTenantContextResolver(authDb);
  async function context(req:Request,permission:'billing.read'|'billing.manage'='billing.read') {
    const accessToken=bearer(req);
    const user=await identity(authDb,accessToken);
    if(!user)throw new TenantContextError('UNAUTHENTICATED','A verified session is required');
    const tenant=await resolver.resolve({
      accessToken,organizationId:req.header('x-organization-id')||undefined,
      correlationId:req.header('x-correlation-id')||crypto.randomUUID(),
      requestId:req.header('x-request-id')||crypto.randomUUID(),source:'api'
    });
    if(!tenant.permissions.includes(permission)&&!tenant.permissions.includes('organization.manage'))
      throw new TenantContextError('MEMBERSHIP_NOT_FOUND','Billing permission is required');
    return {tenant};
  }

  router.get('/',async(req,res)=>{
    try {
      const {tenant}=await context(req);
      const org=tenant.organizationId;
      const [profile,subscriptions,invoices]=await Promise.all([
        serviceDb.from('organization_billing_profiles').select('*').eq('organization_id',org).maybeSingle(),
        serviceDb.from('organization_subscriptions').select('*').eq('organization_id',org).in('status',['PENDING','ACTIVE','PAST_DUE']).order('created_at',{ascending:false}).limit(1),
        serviceDb.from('organization_billing_invoices').select('*').eq('organization_id',org).order('issued_at',{ascending:false}).limit(50)
      ]);
      if(profile.error||subscriptions.error||invoices.error)return res.status(500).json({error:'Billing records could not be loaded',code:'BILLING_READ_FAILED'});
      const invoiceIds=(invoices.data||[]).map((x:any)=>x.id);
      const payments=invoiceIds.length?await serviceDb.from('organization_billing_payments').select('id,invoice_id,amount,payment_method,reference,notes,recorded_by_actor_id,created_at').eq('organization_id',org).in('invoice_id',invoiceIds).order('created_at',{ascending:false}):{data:[],error:null};
      if(payments.error)return res.status(500).json({error:'Payment records could not be loaded',code:'BILLING_PAYMENTS_READ_FAILED'});
      const byInvoice=new Map<string,any[]>();
      for(const payment of payments.data||[]){const rows=byInvoice.get(payment.invoice_id)||[];rows.push(payment);byInvoice.set(payment.invoice_id,rows);}
      const shaped=(invoices.data||[]).map((invoice:any)=>{
        const rows=byInvoice.get(invoice.id)||[];
        const paid=rows.reduce((sum:number,row:any)=>sum+Number(row.amount),0);
        return {...invoice,paidAmount:Number(paid.toFixed(2)),balance:Number(Math.max(0,Number(invoice.amount)-paid).toFixed(2)),payments:rows};
      });
      return res.json({organizationId:org,canManage:tenant.permissions.includes('billing.manage')||tenant.permissions.includes('organization.manage'),
        profile:profile.data||null,subscription:(subscriptions.data||[])[0]||null,invoices:shaped});
    } catch(error){return fail(error,res);}
  });

  router.put('/profile',async(req,res)=>{
    try {
      const {tenant}=await context(req,'billing.manage');
      const body=req.body||{};
      const legalName=typeof body.legalName==='string'?body.legalName.trim():'';
      const billingEmail=typeof body.billingEmail==='string'?body.billingEmail.trim():'';
      const currency=typeof body.currency==='string'?body.currency.trim().toUpperCase():'ZMW';
      if(legalName.length>200||billingEmail.length>254||(billingEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail))||! /^[A-Z]{3}$/.test(currency))
        return res.status(400).json({error:'Billing profile details are invalid',code:'BILLING_PROFILE_INVALID'});
      const values={organization_id:tenant.organizationId,legal_name:legalName,billing_email:billingEmail,
        billing_phone:typeof body.billingPhone==='string'?body.billingPhone.trim().slice(0,40):'',
        tax_identifier:typeof body.taxIdentifier==='string'?body.taxIdentifier.trim().slice(0,100):'',
        billing_address:typeof body.billingAddress==='string'?body.billingAddress.trim().slice(0,1000):'',
        currency,updated_at:new Date().toISOString()};
      const {data,error}=await serviceDb.from('organization_billing_profiles').upsert(values,{onConflict:'organization_id'}).select('*').single();
      if(error)return res.status(500).json({error:'Billing profile could not be saved',code:'BILLING_PROFILE_SAVE_FAILED'});
      return res.json({profile:data});
    } catch(error){return fail(error,res);}
  });

  router.post('/subscription',async(req,res)=>{
    try {
      const {tenant}=await context(req,'billing.manage');
      const body=req.body||{};
      const planName=typeof body.planName==='string'?body.planName.trim():'';
      const interval=body.billingInterval;
      const amount=validAmount(body.amount);
      const currency=typeof body.currency==='string'?body.currency.trim().toUpperCase():'ZMW';
      if(planName.length<2||planName.length>100||!['QUARTERLY','ANNUAL'].includes(interval)||!amount||! /^[A-Z]{3}$/.test(currency))
        return res.status(400).json({error:'Subscription details are invalid',code:'BILLING_SUBSCRIPTION_INVALID'});
      const start=typeof body.periodStart==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(body.periodStart)?new Date(body.periodStart+'T00:00:00Z'):new Date();
      if(Number.isNaN(start.getTime()))return res.status(400).json({error:'Subscription start date is invalid',code:'BILLING_SUBSCRIPTION_INVALID'});
      const periodStart=start.toISOString().slice(0,10);
      const periodEnd=addBillingPeriod(start,interval);
      const {data,error}=await serviceDb.from('organization_subscriptions').insert({
        organization_id:tenant.organizationId,plan_name:planName,billing_interval:interval,amount,currency,
        status:'PENDING',current_period_start:periodStart,current_period_end:periodEnd,created_by_actor_id:tenant.actorId
      }).select('*').single();
      if(error?.code==='23505')return res.status(409).json({error:'An open subscription already exists. Cancel it before creating another.',code:'BILLING_SUBSCRIPTION_EXISTS'});
      if(error)return res.status(500).json({error:'Subscription could not be saved',code:'BILLING_SUBSCRIPTION_SAVE_FAILED'});
      return res.status(201).json({subscription:data});
    } catch(error){return fail(error,res);}
  });

  router.post('/subscription/invoice',async(req,res)=>{
    try {
      const {tenant}=await context(req,'billing.manage');
      const {data:subscription,error}=await serviceDb.from('organization_subscriptions').select('id')
        .eq('organization_id',tenant.organizationId).in('status',['PENDING','ACTIVE','PAST_DUE'])
        .order('created_at',{ascending:false}).limit(1).maybeSingle();
      if(error)return res.status(500).json({error:'Subscription could not be loaded',code:'BILLING_SUBSCRIPTION_READ_FAILED'});
      if(!subscription)return res.status(404).json({error:'Create a subscription before issuing its invoice',code:'BILLING_SUBSCRIPTION_NOT_FOUND'});
      const dueAt=new Date(Date.now()+14*86400000).toISOString();
      const {data,error:issueError}=await serviceDb.rpc('issue_organization_subscription_invoice',{
        p_organization_id:tenant.organizationId,p_subscription_id:subscription.id,
        p_actor_id:tenant.actorId,p_due_at:dueAt
      });
      if(issueError){
        const known=['BILLING_SUBSCRIPTION_NOT_FOUND','BILLING_SUBSCRIPTION_STATUS_INVALID',
          'BILLING_ACTOR_NOT_ACTIVE_MEMBER','BILLING_PERIOD_ALREADY_INVOICED'];
        const code=known.find(value=>issueError.message.includes(value));
        const status=code==='BILLING_SUBSCRIPTION_NOT_FOUND'?404:
          code==='BILLING_ACTOR_NOT_ACTIVE_MEMBER'?403:
          code==='BILLING_PERIOD_ALREADY_INVOICED'||code==='BILLING_SUBSCRIPTION_STATUS_INVALID'?409:500;
        return res.status(status).json({error:code||'Subscription invoice could not be issued',code:code||'BILLING_INVOICE_CREATE_FAILED'});
      }
      const invoice=data as Record<string,unknown>;
      return res.status(201).json({invoice:{...invoice,paidAmount:0,balance:Number(invoice.amount),payments:[]}});
    } catch(error){return fail(error,res);}
  });

  router.post('/invoices',async(req,res)=>{
    try {
      const {tenant}=await context(req,'billing.manage');
      const body=req.body||{};
      const description=typeof body.description==='string'?body.description.trim():'';
      const amount=validAmount(body.amount);
      const currency=typeof body.currency==='string'?body.currency.trim().toUpperCase():'ZMW';
      const dueAt=typeof body.dueAt==='string'?new Date(body.dueAt):new Date(Date.now()+14*86400000);
      if(description.length<2||description.length>500||!amount||! /^[A-Z]{3}$/.test(currency)||Number.isNaN(dueAt.getTime()))
        return res.status(400).json({error:'Invoice details are invalid',code:'BILLING_INVOICE_INVALID'});
      const {data,error}=await serviceDb.from('organization_billing_invoices').insert({
        organization_id:tenant.organizationId,invoice_number:invoiceNumber(),description,currency,amount,
        status:'ISSUED',due_at:dueAt.toISOString(),created_by_actor_id:tenant.actorId
      }).select('*').single();
      if(error)return res.status(500).json({error:'Invoice could not be issued',code:'BILLING_INVOICE_CREATE_FAILED'});
      return res.status(201).json({invoice:{...data,paidAmount:0,balance:Number(data.amount),payments:[]}});
    } catch(error){return fail(error,res);}
  });

  router.post('/invoices/:invoiceId/payments',async(req,res)=>{
    try {
      const {tenant}=await context(req,'billing.manage');
      const amount=validAmount(req.body?.amount);
      const method=req.body?.paymentMethod;
      const reference=typeof req.body?.reference==='string'?req.body.reference.trim().slice(0,200):'';
      const notes=typeof req.body?.notes==='string'?req.body.notes.trim().slice(0,1000):'';
      if(!amount||!['BANK_TRANSFER','MOBILE_MONEY','CASH','CARD','OTHER'].includes(method))
        return res.status(400).json({error:'Payment details are invalid',code:'BILLING_PAYMENT_INVALID'});
      const {data,error}=await serviceDb.rpc('record_organization_billing_payment',{
        p_organization_id:tenant.organizationId,p_invoice_id:req.params.invoiceId,p_amount:amount,
        p_payment_method:method,p_reference:reference,p_notes:notes,p_actor_id:tenant.actorId
      });
      if(error){
        const known=['BILLING_PAYMENT_AMOUNT_INVALID','BILLING_PAYMENT_METHOD_INVALID','BILLING_ACTOR_NOT_ACTIVE_MEMBER',
          'BILLING_INVOICE_NOT_FOUND','BILLING_INVOICE_VOID','BILLING_INVOICE_ALREADY_PAID','BILLING_PAYMENT_EXCEEDS_BALANCE'];
        const code=known.find(value=>error.message.includes(value));
        const status=code==='BILLING_INVOICE_NOT_FOUND'?404:code?400:500;
        return res.status(status).json({error:code||'Payment could not be recorded',code:code||'BILLING_PAYMENT_RECORD_FAILED'});
      }
      return res.status(201).json({payment:data});
    } catch(error){return fail(error,res);}
  });

  router.post('/subscription/cancel',async(req,res)=>{
    try {
      const {tenant}=await context(req,'billing.manage');
      const {data,error}=await serviceDb.from('organization_subscriptions').update({status:'CANCELLED',updated_at:new Date().toISOString()})
        .eq('organization_id',tenant.organizationId).in('status',['PENDING','ACTIVE','PAST_DUE']).select('*').maybeSingle();
      if(error)return res.status(500).json({error:'Subscription could not be cancelled',code:'BILLING_SUBSCRIPTION_CANCEL_FAILED'});
      if(!data)return res.status(404).json({error:'No open subscription was found',code:'BILLING_SUBSCRIPTION_NOT_FOUND'});
      return res.json({subscription:data});
    } catch(error){return fail(error,res);}
  });

  return router;
}

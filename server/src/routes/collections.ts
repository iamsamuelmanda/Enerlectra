import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { validateNewCollectionObligation, validateCollectionAttempt, isValidCollectionAmount } from '../services/collectionsDomain.js';
import { checkProviderPayment, PAYMENT_VIEWS_AT_ONCE, paymentRequestViews, PaymentRequestError, requestPayment, stopWaitingForPayment, type PaymentProviderOptions } from '../services/providerPayments.js';

function bearer(req: Request): string {
  const value=req.headers.authorization;
  return typeof value==='string' && value.startsWith('Bearer ')?value.slice(7).trim():'';
}
function object(value: unknown): value is Record<string,unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value);
}
function tenantError(error: unknown,res: Response) {
  if(error instanceof TenantContextError) {
    res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
    return true;
  }
  return false;
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function createCollectionsRouter(authDb: SupabaseClient, serviceDb: SupabaseClient, options: PaymentProviderOptions = {}): Router {
  const router=Router();
  const resolver=createTenantContextResolver(authDb);
  async function context(req: Request) {
    return resolver.resolve({
      accessToken:bearer(req),
      organizationId:req.header('x-organization-id')||undefined,
      correlationId:req.header('x-correlation-id')||crypto.randomUUID(),
      requestId:req.header('x-request-id')||crypto.randomUUID(),
      source:'api',
    });
  }
  function authorize(tenant: Awaited<ReturnType<typeof context>>,res: Response) {
    if(!tenant.operatingContext.capabilities.includes('COLLECTIONS')) {
      res.status(409).json({error:'Collections is not enabled for this organisation',code:'CAPABILITY_NOT_ENABLED'});
      return false;
    }
    // Money owed belongs to the owner and the finance role; customer permissions alone are not enough.
    if(!tenant.permissions.includes('payments.manage')) {
      res.status(403).json({error:'Your role cannot open payment follow-ups',code:'MISSING_FINANCIAL_AUTHORITY'});
      return false;
    }
    return true;
  }
  router.get('/reminders',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      const {data,error}=await serviceDb.from('collection_obligation_reminders').select('*')
        .eq('organization_id',tenant.organizationId).order('reminder_at',{ascending:true}).limit(500);
      if(error) throw error;
      return res.json({reminders:data??[]});
    } catch(error) { if(tenantError(error,res)) return; return res.status(500).json({error:'Could not load payment reminders',code:'COLLECTION_REMINDERS_LOAD_FAILED'}); }
  });
  router.get('/obligations',async(req,res)=>{
    try {
      const tenant=await context(req);
      if(!authorize(tenant,res)) return;
      const status=typeof req.query.status==='string'?req.query.status:null;
      const allowed=['OPEN','PARTIALLY_PAID','PAID','DISPUTED','WRITTEN_OFF','CANCELLED'];
      if(status&&!allowed.includes(status)) return res.status(400).json({error:'Invalid obligation status',code:'COLLECTION_STATUS_INVALID'});
      let query=serviceDb.from('collection_obligations')
        .select('id,customer_id,external_reference,description,amount_due,amount_allocated,currency,due_at,status,created_by,created_at,updated_at')
        .eq('organization_id',tenant.organizationId).order('due_at',{ascending:true,nullsFirst:false}).limit(200);
      const recordId=typeof req.query.recordId==='string'?req.query.recordId:'';
      if(recordId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recordId))return res.status(400).json({code:'COLLECTION_RECORD_ID_INVALID',error:'Invalid payment link.'});
      if(recordId)query=query.eq('id',recordId);
      if(status) query=query.eq('status',status);
      const {data,error}=await query;
      if(error) throw error;
      return res.json({obligations:data??[],organizationId:tenant.organizationId});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not load collection obligations',code:'COLLECTION_OBLIGATION_LIST_FAILED'});
    }
  });

  router.get('/obligations/:obligationId',async(req,res)=>{
    try {
      const tenant=await context(req);
      if(!authorize(tenant,res)) return;
      const {data:obligation,error:obligationError}=await serviceDb.from('collection_obligations')
        .select('id,customer_id,external_reference,description,amount_due,amount_allocated,currency,due_at,status,created_by,created_at,updated_at')
        .eq('organization_id',tenant.organizationId).eq('id',req.params.obligationId).maybeSingle();
      if(obligationError) throw obligationError;
      if(!obligation) return res.status(404).json({error:'Collection obligation not found',code:'COLLECTION_OBLIGATION_NOT_FOUND'});
      const [attemptsResult,eventsResult,allocationsResult,remindersResult]=await Promise.all([
        serviceDb.from('collection_attempts').select('id,connection_id,channel,amount_requested,currency,provider_reference,status,failure_code,initiated_at,confirmed_at,created_at,updated_at')
          .eq('organization_id',tenant.organizationId).eq('obligation_id',obligation.id).order('created_at',{ascending:false}).limit(100),
        serviceDb.from('collection_events').select('id,attempt_id,event_type,actor_id,source,payload,occurred_at')
          .eq('organization_id',tenant.organizationId).eq('obligation_id',obligation.id).order('occurred_at',{ascending:false}).limit(200),
        serviceDb.from('collection_allocations').select('id,attempt_id,payment_reference,amount,currency,provider,confirmed_at,created_at,reversed_at')
          .eq('organization_id',tenant.organizationId).eq('obligation_id',obligation.id).order('confirmed_at',{ascending:false}).limit(100),
        serviceDb.from('collection_obligation_reminders').select('*')
          .eq('organization_id',tenant.organizationId).eq('obligation_id',obligation.id).order('reminder_at',{ascending:true}).limit(100),
      ]);
      if(attemptsResult.error) throw attemptsResult.error;
      if(eventsResult.error) throw eventsResult.error;
      if(allocationsResult.error) throw allocationsResult.error;
      if(remindersResult.error) throw remindersResult.error;
      return res.json({obligation,attempts:attemptsResult.data??[],allocations:allocationsResult.data??[],events:eventsResult.data??[],reminders:remindersResult.data??[],organizationId:tenant.organizationId});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not load collection obligation history',code:'COLLECTION_OBLIGATION_DETAIL_FAILED'});
    }
  });
  router.get('/obligations/:obligationId/reminders',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      const {data:obligation,error:obligationError}=await serviceDb.from('collection_obligations').select('id')
        .eq('organization_id',tenant.organizationId).eq('id',req.params.obligationId).maybeSingle();
      if(obligationError) throw obligationError;
      if(!obligation) return res.status(404).json({error:'Collection obligation not found',code:'COLLECTION_OBLIGATION_NOT_FOUND'});
      const {data,error}=await serviceDb.from('collection_obligation_reminders').select('*')
        .eq('organization_id',tenant.organizationId).eq('obligation_id',obligation.id).order('reminder_at',{ascending:true});
      if(error) throw error;
      return res.json({reminders:data??[]});
    } catch(error) { if(tenantError(error,res)) return; return res.status(500).json({error:'Could not load payment reminders',code:'COLLECTION_REMINDERS_LOAD_FAILED'}); }
  });
  router.post('/obligations/:obligationId/reminders',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      const body=req.body??{};
      if(!object(body)||Object.keys(body).some(key=>!['reminderAt','note'].includes(key))) return res.status(400).json({error:'Reminder details are invalid',code:'COLLECTION_REMINDER_INVALID'});
      const reminderAt=typeof body.reminderAt==='string'?Date.parse(body.reminderAt):NaN;
      const note=typeof body.note==='string'?body.note.trim():'';
      if(!Number.isFinite(reminderAt)||reminderAt<=Date.now()||!note||note.length>500) return res.status(422).json({error:'Choose a future time and add a note of up to 500 characters',code:'COLLECTION_REMINDER_INVALID'});
      const {data:obligation,error:obligationError}=await serviceDb.from('collection_obligations').select('id,status')
        .eq('organization_id',tenant.organizationId).eq('id',req.params.obligationId).maybeSingle();
      if(obligationError) throw obligationError;
      if(!obligation) return res.status(404).json({error:'Collection obligation not found',code:'COLLECTION_OBLIGATION_NOT_FOUND'});
      if(!['OPEN','PARTIALLY_PAID'].includes(obligation.status)) return res.status(409).json({error:'Reminders can only be added to an unpaid obligation',code:'COLLECTION_OBLIGATION_CLOSED'});
      const {data,error}=await serviceDb.from('collection_obligation_reminders').insert({organization_id:tenant.organizationId,obligation_id:obligation.id,reminder_at:new Date(reminderAt).toISOString(),note,created_by_actor_id:tenant.actorId}).select('*').single();
      if(error) throw error;
      return res.status(201).json({reminder:data});
    } catch(error) { if(tenantError(error,res)) return; return res.status(500).json({error:'Could not schedule payment reminder',code:'COLLECTION_REMINDER_CREATE_FAILED'}); }
  });
  router.patch('/obligations/:obligationId/reminders/:reminderId',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      const body=req.body??{};
      if(!object(body)||!['COMPLETED','CANCELLED'].includes(String(body.status))||typeof body.resolutionNote!=='string'||!body.resolutionNote.trim()||body.resolutionNote.trim().length>500||typeof body.evidenceReference!=='string'||!body.evidenceReference.trim()||body.evidenceReference.trim().length>500) return res.status(422).json({error:'Choose complete or cancel and add a note and evidence reference',code:'COLLECTION_REMINDER_RESOLUTION_INVALID'});
      const {data,error}=await serviceDb.from('collection_obligation_reminders').update({status:body.status,resolution_note:body.resolutionNote.trim(),evidence_reference:body.evidenceReference.trim(),resolved_by_actor_id:tenant.actorId,resolved_at:new Date().toISOString(),updated_at:new Date().toISOString()})
        .eq('organization_id',tenant.organizationId).eq('obligation_id',req.params.obligationId).eq('id',req.params.reminderId).eq('status','SCHEDULED').select('*').maybeSingle();
      if(error) throw error;
      if(!data) return res.status(404).json({error:'Scheduled reminder not found',code:'COLLECTION_REMINDER_NOT_FOUND'});
      return res.json({reminder:data});
    } catch(error) { if(tenantError(error,res)) return; return res.status(500).json({error:'Could not update payment reminder',code:'COLLECTION_REMINDER_UPDATE_FAILED'}); }
  });
  router.post('/obligations',async(req,res)=>{
    try {
      const tenant=await context(req);
      if(!authorize(tenant,res)) return;
      const body=req.body??{};
      if(!object(body)||Object.keys(body).some(key=>!['customerId','description','amountDue','currency','dueAt','externalReference'].includes(key))) {
        return res.status(400).json({error:'Unknown collection obligation fields are not accepted',code:'COLLECTION_OBLIGATION_INVALID'});
      }
      const validated=validateNewCollectionObligation({
        customerId:body.customerId,description:body.description,amountDue:body.amountDue,
        currency:body.currency??'ZMW',dueAt:body.dueAt,
      });
      const externalReference=body.externalReference==null||body.externalReference===''?null:
        typeof body.externalReference==='string'&&body.externalReference.trim().length<=160?body.externalReference.trim():undefined;
      if(externalReference===undefined) return res.status(400).json({error:'External reference must contain at most 160 characters',code:'COLLECTION_EXTERNAL_REFERENCE_INVALID'});
      const {data:customer,error:customerError}=await serviceDb.from('customers').select('id')
        .eq('organization_id',tenant.organizationId).eq('id',validated.customerId).maybeSingle();
      if(customerError) throw customerError;
      if(!customer) return res.status(404).json({error:'Customer not found in this organisation',code:'COLLECTION_CUSTOMER_NOT_FOUND'});
      const {data,error}=await serviceDb.rpc('create_collection_obligation',{
        p_organization_id:tenant.organizationId,p_customer_id:validated.customerId,p_actor_id:tenant.actorId,
        p_description:validated.description,p_amount_due:validated.amountDue,p_currency:validated.currency,
        p_due_at:validated.dueAt,p_external_reference:externalReference,
      });
      if(error) {
        if(error.message?.includes('collection_obligations_organization_id_external_reference_key')||error.code==='23505') {
          return res.status(409).json({error:'External reference already exists for this organisation',code:'COLLECTION_EXTERNAL_REFERENCE_CONFLICT'});
        }
        if(error.message?.includes('COLLECTION_OBLIGATION_INVALID')) return res.status(400).json({error:'Collection obligation is invalid',code:'COLLECTION_OBLIGATION_INVALID'});
        throw error;
      }
      const obligation=Array.isArray(data)?data[0]:data;
      if(!obligation) throw new Error('COLLECTION_OBLIGATION_CREATE_EMPTY');
      return res.status(201).json({obligation,organizationId:tenant.organizationId});
    } catch(error) {
      if(error instanceof Error&&error.name==='CollectionDomainError') return res.status(400).json({error:'Collection obligation validation failed',code:error.message});
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not create collection obligation',code:'COLLECTION_OBLIGATION_CREATE_FAILED'});
    }
  });

  // Asking a customer to pay an amount they owe, whichever provider the business uses.
  router.get('/payment-options',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      // A page showing several amounts owed asks for them together, not one at a time.
      const together=typeof req.query.obligationIds==='string';
      const ids=together?[...new Set(String(req.query.obligationIds).split(','))]:[typeof req.query.obligationId==='string'?req.query.obligationId:''];
      if(ids.length>PAYMENT_VIEWS_AT_ONCE||!ids.every(id=>UUID.test(id))) return res.status(400).json({error:'Invalid payment link.',code:'COLLECTION_RECORD_ID_INVALID'});
      const views=await paymentRequestViews(serviceDb,tenant.organizationId,ids,tenant.permissions.includes('customer.read'),options);
      if(together) return res.json({views});
      const view=Object.values(views)[0];
      if(!view) return res.status(404).json({error:'This amount owed was not found.',code:'COLLECTION_OBLIGATION_NOT_FOUND'});
      return res.json(view);
    } catch(error) { if(tenantError(error,res)) return; return res.status(500).json({error:'Could not load your payment accounts',code:'PAYMENT_OPTIONS_FAILED'}); }
  });
  router.post('/obligations/:obligationId/payment-requests',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      const body=req.body;
      if(!UUID.test(req.params.obligationId)||!object(body)||Object.keys(body).some(key=>!['requestKey','connectionId','amount','phone','operator'].includes(key))||
         typeof body.requestKey!=='string'||!UUID.test(body.requestKey)||typeof body.connectionId!=='string'||!UUID.test(body.connectionId)||
         !isValidCollectionAmount(body.amount)||body.amount>1000000||typeof body.phone!=='string'||body.phone.length>30||!['mtn','airtel','zamtel'].includes(String(body.operator))) {
        return res.status(422).json({error:'Check the amount, phone number and network',code:'PAYMENT_REQUEST_INVALID'});
      }
      const request=await requestPayment(serviceDb,{organizationId:tenant.organizationId,actorId:tenant.actorId,obligationId:req.params.obligationId,
        connectionId:body.connectionId,requestKey:body.requestKey,amount:body.amount,phone:body.phone,operator:String(body.operator)},options);
      return res.status(request.status==='pending'?202:200).json({request});
    } catch(error) {
      if(tenantError(error,res)) return;
      if(error instanceof PaymentRequestError) return res.status(error.status).json({error:error.message,code:error.code});
      return res.status(500).json({error:'The payment request could not be sent. Open this amount again to see whether it is waiting before you try again.',code:'PAYMENT_REQUEST_FAILED'});
    }
  });
  // Check asks the provider again. Stop waiting is only allowed when the provider has no record of the request.
  router.post('/payment-requests/:attemptId/:step(check|stop-waiting)',async(req,res)=>{
    try {
      const tenant=await context(req); if(!authorize(tenant,res)) return;
      if(!UUID.test(req.params.attemptId)) return res.status(404).json({error:'Payment request not found',code:'PAYMENT_REQUEST_NOT_FOUND'});
      const {data:attempt,error}=await serviceDb.from('collection_attempts').select('id,obligation_id,connection_id,provider_reference')
        .eq('organization_id',tenant.organizationId).eq('id',req.params.attemptId).maybeSingle();
      if(error) throw error;
      if(!attempt?.connection_id||!attempt.provider_reference) return res.status(404).json({error:'Payment request not found',code:'PAYMENT_REQUEST_NOT_FOUND'});
      const target={organizationId:tenant.organizationId,connectionId:attempt.connection_id,reference:attempt.provider_reference};
      const result=req.params.step==='check'?await checkProviderPayment(serviceDb,target,options)
        :await stopWaitingForPayment(serviceDb,{...target,actorId:tenant.actorId,attemptId:attempt.id,obligationId:attempt.obligation_id},options);
      return res.json({request:{attemptId:attempt.id,...result}});
    } catch(error) {
      if(tenantError(error,res)) return;
      if(error instanceof PaymentRequestError) return res.status(error.status).json({error:error.message,code:error.code});
      return res.status(502).json({error:'Your payment provider didn’t answer. Nothing changed. Try again in a moment.',code:'PAYMENT_CHECK_FAILED'});
    }
  });
  router.post('/obligations/:obligationId/attempts',async(req,res)=>{
    try {
      const tenant=await context(req);
      if(!authorize(tenant,res)) return;
      const body=req.body??{};
      if(!object(body)||Object.keys(body).some(key=>!['amountRequested','currency','channel','idempotencyKey'].includes(key))) {
        return res.status(400).json({error:'Unknown collection attempt fields are not accepted',code:'COLLECTION_ATTEMPT_INVALID'});
      }
      const idempotencyKey=typeof body.idempotencyKey==='string'?body.idempotencyKey.trim():'';
      if(!idempotencyKey||idempotencyKey.length>200) return res.status(400).json({error:'A 1–200 character idempotency key is required',code:'COLLECTION_IDEMPOTENCY_KEY_INVALID'});
      const {data:obligation,error:obligationError}=await serviceDb.from('collection_obligations')
        .select('id,organization_id,customer_id,amount_due,amount_allocated,currency,due_at,status')
        .eq('organization_id',tenant.organizationId).eq('id',req.params.obligationId).maybeSingle();
      if(obligationError) throw obligationError;
      if(!obligation) return res.status(404).json({error:'Collection obligation not found',code:'COLLECTION_OBLIGATION_NOT_FOUND'});
      const validated=validateCollectionAttempt({
        obligation:{id:obligation.id,organizationId:obligation.organization_id,customerId:obligation.customer_id,
          amountDue:Number(obligation.amount_due),amountAllocated:Number(obligation.amount_allocated),
          currency:obligation.currency,dueAt:obligation.due_at,status:obligation.status},
        amountRequested:body.amountRequested,currency:body.currency??obligation.currency,channel:body.channel,
      });
      const {data,error}=await serviceDb.rpc('create_collection_attempt',{
        p_organization_id:tenant.organizationId,p_obligation_id:obligation.id,p_actor_id:tenant.actorId,
        p_amount_requested:validated.amountRequested,p_currency:validated.currency,p_channel:validated.channel,
        p_idempotency_key:idempotencyKey,
      });
      if(error) {
        if(error.code==='23505'||error.message?.includes('COLLECTION_IDEMPOTENCY_CONFLICT')) return res.status(409).json({error:'Idempotency key already used',code:'COLLECTION_IDEMPOTENCY_CONFLICT'});
        if(error.message?.includes('COLLECTION_ATTEMPT_EXCEEDS_BALANCE')) return res.status(409).json({error:'Requested amount exceeds the remaining balance',code:'COLLECTION_ATTEMPT_EXCEEDS_BALANCE'});
        throw error;
      }
      const attempt=Array.isArray(data)?data[0]:data;
      if(!attempt) throw new Error('COLLECTION_ATTEMPT_CREATE_EMPTY');
      return res.status(201).json({attempt,organizationId:tenant.organizationId});
    } catch(error) {
      if(error instanceof Error&&error.name==='CollectionDomainError') return res.status(400).json({error:'Collection attempt validation failed',code:error.message});
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not create collection attempt',code:'COLLECTION_ATTEMPT_CREATE_FAILED'});
    }
  });
  router.post('/obligations/:obligationId/confirm-payment',async(req,res)=>{
    try {
      const tenant=await context(req);
      if(!authorize(tenant,res)) return;
      const body=req.body??{};
      if(!object(body)||Object.keys(body).some(key=>!['attemptId','paymentReference','amount','currency','confirmedAt'].includes(key))) {
        return res.status(400).json({error:'Unknown payment confirmation fields are not accepted',code:'COLLECTION_PAYMENT_INVALID'});
      }
      const attemptId=typeof body.attemptId==='string'?body.attemptId.trim():'';
      const paymentReference=typeof body.paymentReference==='string'?body.paymentReference.trim():'';
      const amount=body.amount;
      const currency=typeof body.currency==='string'?body.currency.trim().toUpperCase():'';
      const confirmedAt=typeof body.confirmedAt==='string'?body.confirmedAt:'';
      const confirmedAtMs=Date.parse(confirmedAt);
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptId)||
         !paymentReference||paymentReference.length>160||!isValidCollectionAmount(amount)||
         !/^[A-Z]{3}$/.test(currency)||!Number.isFinite(confirmedAtMs)||confirmedAtMs>Date.now()+5*60*1000) {
        return res.status(422).json({error:'Enter a receipt or transaction reference, a valid amount and currency, and a confirmation time that has passed',code:'COLLECTION_PAYMENT_INVALID'});
      }
      const {data:attempt,error:attemptError}=await serviceDb.from('collection_attempts')
        .select('id,channel,status,currency').eq('organization_id',tenant.organizationId)
        .eq('obligation_id',req.params.obligationId).eq('id',attemptId).maybeSingle();
      if(attemptError) throw attemptError;
      if(!attempt) return res.status(404).json({error:'Payment attempt not found for this obligation',code:'COLLECTION_ATTEMPT_NOT_FOUND'});
      if(!['BANK_TRANSFER','CASH','CARD','MANUAL'].includes(attempt.channel)) {
        return res.status(409).json({error:'This payment channel must be confirmed by its connected provider',code:'COLLECTION_PROVIDER_CONFIRMATION_REQUIRED'});
      }
      if(attempt.currency!==currency) return res.status(409).json({error:'Payment currency must match the payment attempt',code:'COLLECTION_CURRENCY_MISMATCH'});
      const {data,error}=await serviceDb.rpc('allocate_collection_payment',{
        p_organization_id:tenant.organizationId,p_obligation_id:req.params.obligationId,p_attempt_id:attemptId,
        p_payment_reference:paymentReference,p_amount:amount,p_currency:currency,p_provider:null,
        p_confirmed_at:new Date(confirmedAtMs).toISOString(),p_actor_id:tenant.actorId,
      });
      if(error) {
        if(error.message?.includes('COLLECTION_PAYMENT_REFERENCE_CONFLICT')) return res.status(409).json({error:'This reference is already on another payment. Check it, or open that payment instead of recording it again.',code:'COLLECTION_PAYMENT_REFERENCE_CONFLICT'});
        const conflictCodes=['COLLECTION_OVER_ALLOCATION','COLLECTION_ATTEMPT_OVER_ALLOCATION','COLLECTION_OBLIGATION_NOT_ALLOCATABLE','COLLECTION_ATTEMPT_NOT_ALLOCATABLE'];
        if(conflictCodes.some(code=>error.message?.includes(code))) return res.status(409).json({error:'Payment could not be allocated; check its amount, reference and obligation balance',code:'COLLECTION_ALLOCATION_CONFLICT'});
        throw error;
      }
      return res.status(200).json({allocation:data,organizationId:tenant.organizationId});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not record the confirmed payment',code:'COLLECTION_PAYMENT_CONFIRMATION_FAILED'});
    }
  });
  return router;
}

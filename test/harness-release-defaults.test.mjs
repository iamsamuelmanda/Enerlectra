import test from 'node:test';
import assert from 'node:assert/strict';
import {createAgreementRelationshipsRouter} from '../server/src/routes/agreementRelationships.ts';
import {createContractActionPlansRouter} from '../server/src/routes/contractActionPlans.ts';
import {createCapabilityOperationsRouter} from '../server/src/routes/capabilityOperations.ts';

test('default deployment never queries unmigrated harness tables', async t => {
  for (const flag of ['AGREEMENT_OPERATING_RELATIONSHIPS_ENABLED', 'CONTRACT_DELIVERABLE_LINKS_ENABLED', 'PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED', 'PORTFOLIO_SCHEDULED_DELIVERY_ENABLED']) {
    const original=process.env[flag];
    delete process.env[flag];
    t.after(()=>{ if(original!==undefined)process.env[flag]=original; });
  }
  let queries=0;
  const rejectingDb={from(){queries++;throw new Error('unexpected database call');},rpc(){queries++;throw new Error('unexpected RPC');}};
  const agreements=createAgreementRelationshipsRouter(rejectingDb,rejectingDb);
  const plans=createContractActionPlansRouter(rejectingDb,rejectingDb);
  const operations=createCapabilityOperationsRouter(rejectingDb,rejectingDb);
  const result=()=>({statusCode:200, set(){return this;},status(code){this.statusCode=code;return this;},json(value){this.body=value;return this;}});
  const verify=async (router,method,path,code)=>{
    const handler=router.stack.find(layer=>layer.route?.path===path&&layer.route.methods[method]).route.stack[0].handle;
    const res=result();
    await handler({},res);
    assert.equal(res.statusCode,409);
    assert.equal(res.body.code,code);
  };
  await verify(agreements,'get','/contracts/:id/operating-relationships','AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
  await verify(agreements,'post','/contracts/:id/operating-relationships','AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
  await verify(agreements,'get','/contracts/:id/expected-payer','AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
  await verify(agreements,'get','/:service/records/:id/agreement-service-contact','AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
  const res=result();
  await plans.stack[0].handle({},res,()=>assert.fail('disabled service plan links must not use the database'));
  assert.equal(res.statusCode,409);
  assert.equal(res.body.code,'CONTRACT_PLAN_LINKS_NOT_RELEASED');
  await verify(operations,'get','/customer-support/:id/evidence-history','SUPPORT_EVIDENCE_UNAVAILABLE');
  await verify(operations,'get','/portfolio/schedules','PORTFOLIO_SCHEDULES_NOT_RELEASED');
  await verify(operations,'post','/portfolio/schedules','PORTFOLIO_SCHEDULES_NOT_RELEASED');
  await verify(operations,'patch','/portfolio/schedules/:scheduleId/enabled','PORTFOLIO_SCHEDULES_NOT_RELEASED');
  assert.equal(queries,0);
});

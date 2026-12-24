import test from 'node:test';
import assert from 'node:assert/strict';
import {BUSINESS_MODELS,recommendedWorkAreas,savedBusinessModels,workAreasAfterTurningOn} from '../client/src/lib/business-models.ts';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';

test('every business type recommends only work areas the platform has',()=>{
 for(const model of BUSINESS_MODELS){
  assert.ok(model.workAreas.length>0,model.key);
  for(const key of model.workAreas)assert.ok(ORGANIZATION_CAPABILITY_KEYS.includes(key),model.key+' → '+key);
 }
});
test('several business types recommend the union, in the order the workspace lists them',()=>{
 const offered=[...ORGANIZATION_CAPABILITY_KEYS];
 const both=recommendedWorkAreas(['DISTRIBUTOR','PAYGO_PROVIDER'],offered);
 assert.equal(new Set(both).size,both.length);
 assert.ok(both.includes('PAYGO')&&both.includes('SALES')&&both.includes('STOCK'));
 assert.deepEqual(both,offered.filter(key=>both.includes(key)));
 assert.deepEqual(recommendedWorkAreas([],offered),[]);
 assert.deepEqual(recommendedWorkAreas(['DISTRIBUTOR'],['STOCK']),['STOCK'],'limited to what the workspace offers');
});
test('turning work areas on never switches one off',()=>{
 assert.deepEqual(workAreasAfterTurningOn(['MONITORING','STOCK'],['STOCK','SALES']),['MONITORING','STOCK','SALES']);
});
test('a saved choice is read back safely',()=>{
 assert.deepEqual(savedBusinessModels(['MINI_GRID','MINI_GRID','NOT_A_TYPE',3]),['MINI_GRID']);
 assert.deepEqual(savedBusinessModels('MINI_GRID'),[]);
 assert.deepEqual(savedBusinessModels(undefined),[]);
});

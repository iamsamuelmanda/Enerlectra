import test from 'node:test';
import assert from 'node:assert/strict';
import {tenantEllieInferenceEnv} from '../server/src/services/ellieModelSetting.ts';
import {createInferenceAdapter} from '../enerlectra-core/src/ai/inference-adapter.ts';

const org='11111111-1111-4111-8111-111111111111';
const original={PLATFORM_ELLIE_INFERENCE_PROVIDER:'huggingface',PLATFORM_ELLIE_MODEL:'fixture-other-model',PLATFORM_ELLIE_INFERENCE_BASE_URL:'https://example.invalid/chat',PLATFORM_ELLIE_COUNCIL_ENABLED:'true',CF_ACCOUNT_ID:'fixture-account',CF_API_TOKEN:'fixture-key'};
function db(result){
 const filters=[];
 return {from(table){assert.equal(table,'integration_connections');return {
  select(columns){assert.equal(columns,'id');return this;},
  eq(key,value){filters.push([key,value]);return this;},
  async limit(n){assert.equal(n,1);assert.deepEqual(filters,[['organization_id',org],['provider_key','GOOGLE_WORKSPACE']]);return result;}
 };}};
}
test('Google history or unknown provenance restricts inference to direct Cloudflare, without a council',async()=>{
 for(const fixture of [{data:[{id:'old-connection'}],error:null},{data:null,error:{message:'denied'}}]){
  const env=await tenantEllieInferenceEnv(db(fixture),org,original);
  assert.equal(env.PLATFORM_ELLIE_INFERENCE_PROVIDER,'cloudflare');
  assert.equal(env.PLATFORM_ELLIE_COUNCIL_ENABLED,'false');
  assert.equal(env.PLATFORM_ELLIE_INFERENCE_BASE_URL,undefined);
  const {adapter,model}=createInferenceAdapter(env);
  assert.equal(adapter.provider,'cloudflare');
  assert.ok(model.startsWith('@cf/'));
  assert.equal(original.PLATFORM_ELLIE_INFERENCE_PROVIDER,'huggingface','Never modify shared settings');
 }
});
test('Without Google connection history, preserve configured inference preference',async()=>{
 assert.deepEqual(await tenantEllieInferenceEnv(db({data:[],error:null}),org,original),original);
});

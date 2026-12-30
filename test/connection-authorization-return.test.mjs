import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionAuthorizationReturnUrl, publicConnectionConfiguration } from '../server/src/services/connectionAuthorizationReturn.ts';
import { connectionSetupFocus, dropConnectionAttempt, resolveConnectionReturn, saveConnectionAttempt } from '../client/src/lib/connection-return.ts';

const attemptId='00000000-0000-4000-8000-000000000001';
const scope={userId:'user-1',organizationId:'org-1'};
const storage=()=>{const values=new Map();return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};};

test('provider returns always land on canonical Settings with no caller destination or credentials',()=>{
  const u=new URL(connectionAuthorizationReturnUrl('https://app.example/ignored?token=never','pending',attemptId));
  assert.equal(u.href,'https://app.example/workspace/settings/connections?connect_result=pending&connect_attempt='+attemptId);
  assert.equal(connectionAuthorizationReturnUrl('https://user:pass@app.example','pending',attemptId),null);
  assert.equal(connectionAuthorizationReturnUrl('http://untrusted.example','retry'),null);
  assert.deepEqual(publicConnectionConfiguration({pending_google_oauth:{authorization_code_ciphertext:'private'},pending_meta_signup:{nonce:'private'},latest_google_oauth_attempt:{attemptId},last_google_oauth_failure:{code:'GMAIL_SEND_CONSENT_MISMATCH'},safe:'public'}),{safe:'public'});
});

test('same-tab return survives reload, wrong account/workspace/off-tab/expired do not complete',()=>{
  const tab=storage(), other=storage();
  assert.ok(saveConnectionAttempt(tab,scope,'GOOGLE_WORKSPACE','connection-1',attemptId,1000));
  const callback=new URL(connectionAuthorizationReturnUrl('https://app.example','pending',attemptId));
  assert.equal(resolveConnectionReturn(callback,tab,scope,999).kind,'pending');
  assert.equal(resolveConnectionReturn(callback,tab,scope,999).attempt.connectionId,'connection-1');
  assert.equal(resolveConnectionReturn(callback,tab,{...scope,userId:'wrong'},999).kind,'OTHER_SCOPE');
  assert.equal(resolveConnectionReturn(callback,tab,{...scope,organizationId:'wrong'},999).kind,'OTHER_SCOPE');
  assert.equal(resolveConnectionReturn(callback,other,scope,999).kind,'OTHER_TAB');
  assert.equal(resolveConnectionReturn(callback,tab,scope,1000).kind,'EXPIRED');
  assert.equal(connectionSetupFocus(new URL('https://app.example/workspace/settings/connections?tool=whatsapp')),'WHATSAPP_BUSINESS');
  const cancelled=new URL(connectionAuthorizationReturnUrl('https://app.example','cancelled',attemptId));
  const accepted=resolveConnectionReturn(cancelled,tab,scope,999);
  assert.equal(accepted.kind,'cancelled');
  dropConnectionAttempt(tab,accepted.attempt);
  assert.equal(resolveConnectionReturn(callback,tab,scope,999).kind,'OTHER_TAB');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupportEvidenceRequestHandler } from '../server/src/routes/supportEvidenceHandler.ts';
import { TenantContextError } from '../server/src/platform/tenant/resolver.ts';

const tenant = { organizationId: 'scope', actorId: 'staff' };
const evidence = { kind: 'communication.message', id: 'message-id' };
const link = { caseId: 'case-id', evidenceLinkId: 'link-id', duplicate: false };

async function invoke({ enabled = true, body = { evidence }, resolve = async () => tenant, attach = async () => link } = {}) {
  const req = { params: { id: 'case-id' }, body };
  const res = { status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
  await createSupportEvidenceRequestHandler({ enabled: () => enabled, resolve, attach })(req, res);
  return { code: res.code, data: res.data };
}

test('feature-off route does not authenticate or access records', async () => {
  const hits = [];
  assert.equal((await invoke({ enabled:false, resolve: async () => { hits.push('resolve'); return tenant; },
    attach: async () => { hits.push('attach'); return link; } })).code,404);
  assert.deepEqual(hits,[]);
});
test('staff API takes the case from the path and evidence from the body, not caller identity', async () => {
  const calls = [];
  const attach = async (_req, ...args) => { calls.push(args); return link; };
  assert.equal((await invoke({ body: { evidence, actorId:'other' }, attach })).code,400);
  assert.deepEqual(await invoke({ attach }),{ code:201,data:link });
  assert.deepEqual(calls,[[tenant,'case-id',evidence]]);
  assert.equal((await invoke({ attach:async () => ({...link,duplicate:true}) })).code,200);
});
test('the API reports confirmed denials and uncertain writes separately', async () => {
  assert.equal((await invoke({ resolve:async () => { throw new TenantContextError('UNAUTHENTICATED','Not signed in'); } })).code,401);
  for (const [code, status] of [
    ['SUPPORT_EVIDENCE_FORBIDDEN',403], ['EVIDENCE_SOURCE_UNAVAILABLE',404],
    ['SUPPORT_CASE_CUSTOMER_MISMATCH',409], ['SUPPORT_EVIDENCE_WRITE_UNCONFIRMED',503],
  ]) {
    assert.equal((await invoke({ attach:async () => { throw new Error(code); } })).code,status);
  }
});

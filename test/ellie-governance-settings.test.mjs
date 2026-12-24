import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { isValidEllieGovernancePolicy, isEllieConsequenceClassBlocked } =
  await import('../server/src/services/agentRuntimeAuthorization.ts');

test('Ellie governance policy accepts only known unique consequence classes', () => {
  assert.equal(isValidEllieGovernancePolicy({ blockedConsequenceClasses: ['FINANCIAL', 'PHYSICAL'] }), true);
  assert.equal(isValidEllieGovernancePolicy({ blockedConsequenceClasses: ['FINANCIAL', 'FINANCIAL'] }), false);
  assert.equal(isValidEllieGovernancePolicy({ blockedConsequenceClasses: ['UNKNOWN'] }), false);
  assert.equal(isValidEllieGovernancePolicy({ blockedConsequenceClasses: 'FINANCIAL' }), false);
  assert.equal(isValidEllieGovernancePolicy({ blockedConsequenceClasses: [], allowAutonomousExecution: true }), false);
});

test('Ellie governance blocks configured classes and fails closed on malformed stored policy', () => {
  assert.equal(isEllieConsequenceClassBlocked(null, 'OPERATIONAL'), false);
  assert.equal(isEllieConsequenceClassBlocked({}, 'OPERATIONAL'), false);
  assert.equal(isEllieConsequenceClassBlocked({ blockedConsequenceClasses: ['OPERATIONAL'] }, 'OPERATIONAL'), true);
  assert.equal(isEllieConsequenceClassBlocked({ blockedConsequenceClasses: ['FINANCIAL'] }, 'OPERATIONAL'), false);
  assert.equal(isEllieConsequenceClassBlocked({ blockedConsequenceClasses: ['INVALID'] }, 'OPERATIONAL'), true);
});

test('organization context route validates the Ellie governance policy before saving', () => {
  const source = readFileSync(new URL('../server/src/routes/organizationContext.ts', import.meta.url), 'utf8');
  assert.match(source, /isValidEllieGovernancePolicy/);
  assert.match(source, /INVALID_ELLIE_GOVERNANCE_POLICY/);
});

test('Ellie worker checks organisation policy before persisting an operational proposal and before approval', () => {
  const source = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
  assert.match(source, /isEllieConsequenceClassBlocked/);
  const policyLookup = source.indexOf("eq('policy_key', 'ellie_governance')");
  const proposalCreate = source.indexOf("rpc('create_ellie_operational_action_proposal'");
  assert.ok(policyLookup >= 0 && proposalCreate > policyLookup);
  assert.match(source, /AGENT_ACTION_BLOCKED_BY_ORGANIZATION_POLICY/);
});

test('database proposal RPC enforces Ellie consequence blocks inside the transaction',()=>{
  const migration=readFileSync(new URL('../supabase/v2/migrations/182_ellie_governance_policy_enforcement.sql',import.meta.url),'utf8');
  assert.match(migration,/policy_key='ellie_governance'/);
  assert.match(migration,/blockedConsequenceClasses/);
  assert.match(migration,/ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY/);
  assert.ok(migration.indexOf('ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY')<migration.indexOf('insert into public.actions'));
});
test('Console exposes a distinct Ellie settings destination and removes the duplicate people navigation entry', () => {
  const source = readFileSync(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  assert.match(source, /\['ellie', 'Ellie'/);
  assert.match(source, /EllieGovernanceSettings/);
  assert.equal((source.match(/Roles & permissions/g) || []).length, 0);
});

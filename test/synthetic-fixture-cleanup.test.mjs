// Fixture lifecycle — failure injection.
//
// The live acceptance suites create real identities, organisations and tenant
// records. The property that makes them safe to run against a live project is
// not that their cleanup is tidy on the happy path; it is that an interrupted
// setup does not leave a synthetic account behind.
//
// These tests drive the real setup helper and the real cleanup ledger against
// an in-memory double, interrupt the setup at every step, and assert that:
//
//   * every resource that was created is registered with the ledger at the
//     moment it was created;
//   * the cleanup pass removes every one of those resources;
//   * resources the current run did not create are untouched;
//   * cleanup is idempotent, and it reports every operation error and every
//     residual resource rather than swallowing them.
//
// The tests run without credentials, so they are part of the standard suite.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeAdmin } from './support/fake-supabase-admin.mjs';
import { createFixtureLedger, FIXTURE_KIND } from './support/synthetic-fixture-ledger.mjs';
import { createSyntheticTenant } from './support/synthetic-tenant-fixture.mjs';

const ROLE_SEED = {
  roles: [
    { id: 'role-owner', key: 'OWNER', name: 'Owner' },
    { id: 'role-viewer', key: 'VIEWER', name: 'Viewer' },
  ],
};

// The setup sequence, and the resources that exist once each step has run.
// The failure is injected on the operation named by `failure`.
const INTERRUPTION_POINTS = [
  {
    name: 'auth user creation',
    failure: 'auth:createUser',
    expected: {},
  },
  {
    name: 'actor row creation',
    failure: 'insert:actors',
    expected: { [FIXTURE_KIND.AUTH_USER]: 1 },
  },
  {
    name: 'organisation creation',
    failure: 'insert:organizations',
    expected: { [FIXTURE_KIND.AUTH_USER]: 1, [FIXTURE_KIND.ACTOR]: 1 },
  },
  {
    name: 'role lookup',
    failure: 'select:roles',
    expected: { [FIXTURE_KIND.AUTH_USER]: 1, [FIXTURE_KIND.ACTOR]: 1, [FIXTURE_KIND.ORGANIZATION]: 1 },
  },
  {
    name: 'membership creation',
    failure: 'insert:memberships',
    expected: { [FIXTURE_KIND.AUTH_USER]: 1, [FIXTURE_KIND.ACTOR]: 1, [FIXTURE_KIND.ORGANIZATION]: 1 },
  },
];

function seededAdmin() {
  return createFakeAdmin({ seed: ROLE_SEED });
}

test('an interrupted setup registers every created resource and cleans it all up', async (t) => {
  for (const point of INTERRUPTION_POINTS) {
    await t.test(`interrupted at ${point.name}`, async () => {
      const admin = seededAdmin();
      admin.failNext(point.failure, `injected failure at ${point.name}`);

      const ledger = createFixtureLedger({ label: `interrupted at ${point.name}` });
      let setupError = null;
      try {
        await createSyntheticTenant({ admin, ledger, label: 'Interrupted Tenant' });
      } catch (error) {
        setupError = error;
      }

      assert.ok(setupError, `the setup must fail when ${point.name} is interrupted`);

      // The ledger must already hold exactly the resources that exist. A
      // resource that is created but not registered can never be cleaned up.
      const snapshot = ledger.snapshot();
      const registered = Object.fromEntries(
        Object.entries(snapshot).filter(([, ids]) => ids.length).map(([kind, ids]) => [kind, ids.length]),
      );
      assert.deepEqual(
        registered,
        point.expected,
        `the ledger must hold exactly the resources created before ${point.name} was interrupted`,
      );

      const report = await ledger.cleanup(admin);

      assert.deepEqual(report.errors, [], `cleanup must not report errors after an interrupted setup: ${JSON.stringify(report.errors)}`);
      assert.deepEqual(report.residual, [], `cleanup must not leave residual resources: ${JSON.stringify(report.residual)}`);
      assert.equal(admin.rows('actors').length, 0, 'no synthetic actor may survive an interrupted setup');
      assert.equal(admin.rows('organizations').length, 0, 'no synthetic organisation may survive an interrupted setup');
      assert.equal(admin.rows('memberships').length, 0, 'no synthetic membership may survive an interrupted setup');
      assert.equal(admin.authUserIds().length, 0, 'no synthetic auth identity may survive an interrupted setup');
    });
  }
});

test('cleanup removes only what the current run created', async () => {
  const admin = seededAdmin();
  admin.failNext('insert:memberships', 'injected failure at membership creation');

  // Resources that belong to somebody else and must survive the cleanup.
  admin.seedRow('actors', { id: 'foreign-actor', auth_user_id: 'foreign-user', status: 'ACTIVE' });
  admin.seedRow('organizations', { id: 'foreign-org', name: 'Foreign Org', status: 'ACTIVE' });
  admin.seedRow('memberships', {
    id: 'foreign-membership',
    organization_id: 'foreign-org',
    actor_id: 'foreign-actor',
    role_id: 'role-owner',
    status: 'ACTIVE',
  });
  admin.seedRow('customers', {
    id: 'foreign-customer',
    organization_id: 'foreign-org',
    name: 'Foreign Customer',
  });
  admin.seedAuthUser({ id: 'foreign-user', email: 'foreign@example.invalid' });

  const ledger = createFixtureLedger({ label: 'isolation' });
  await assert.rejects(
    createSyntheticTenant({ admin, ledger, label: 'Interrupted Tenant' }),
    /membership creation.*failed/,
  );

  const report = await ledger.cleanup(admin);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.residual, []);

  assert.equal(admin.rows('actors').length, 1, 'the foreign actor must survive');
  assert.equal(admin.rows('actors')[0].id, 'foreign-actor');
  assert.equal(admin.rows('organizations').length, 1, 'the foreign organisation must survive');
  assert.equal(admin.rows('memberships').length, 1, 'the foreign membership must survive');
  assert.equal(admin.rows('customers').length, 1, 'the foreign customer must survive');
  assert.deepEqual(admin.authUserIds(), ['foreign-user'], 'the foreign auth identity must survive');
});

test('cleanup deletes dependents before the resources they reference', async () => {
  const admin = seededAdmin();
  const ledger = createFixtureLedger({ label: 'ordering' });

  ledger.register(FIXTURE_KIND.ACTION, 'action-1');
  ledger.register(FIXTURE_KIND.ACTION_ATTEMPT, 'attempt-1');
  ledger.register(FIXTURE_KIND.ORGANIZATION, 'org-1');
  ledger.register(FIXTURE_KIND.MEMBERSHIP, 'membership-1');
  ledger.register(FIXTURE_KIND.ACTOR, 'actor-1');
  ledger.register(FIXTURE_KIND.AUTH_USER, 'user-1');

  admin.operations.length = 0;
  const report = await ledger.cleanup(admin);

  assert.deepEqual(report.errors, []);
  const order = admin.operations;
  const indexOf = (needle) => order.indexOf(needle);
  assert.ok(indexOf('delete:action_attempts') !== -1, 'the action attempt must be deleted');
  assert.ok(indexOf('delete:actions') !== -1, 'the action must be deleted');
  assert.ok(
    indexOf('delete:action_attempts') < indexOf('delete:actions'),
    'an action attempt must be deleted before its action',
  );
  assert.ok(
    indexOf('delete:membership_roles') < indexOf('delete:memberships'),
    'membership roles must be deleted before their membership',
  );
  assert.ok(
    indexOf('delete:memberships') < indexOf('delete:organizations'),
    'memberships must be deleted before their organisation',
  );
  assert.ok(
    indexOf('delete:organizations') < indexOf('delete:actors'),
    'the organisation must be deleted before its actors',
  );
  assert.ok(
    indexOf('update:organizations') < indexOf('delete:memberships'),
    'the owner invariant must be released before memberships are deleted',
  );
});

test('cleanup reports every operation error and every residual resource', async () => {
  const admin = seededAdmin();
  const ledger = createFixtureLedger({ label: 'reporting' });

  ledger.register(FIXTURE_KIND.ACTOR, 'actor-1');
  ledger.register(FIXTURE_KIND.AUTH_USER, 'user-1');
  admin.seedRow('actors', { id: 'actor-1', auth_user_id: 'user-1', status: 'ACTIVE' });
  admin.seedAuthUser({ id: 'user-1', email: 'leftover@example.invalid' });

  // The actor row cannot be removed, so it must be reported as a residual
  // rather than silently ignored.
  admin.failNext('delete:actors', 'injected delete failure');
  admin.failNext('auth:deleteUser', 'injected auth delete failure');

  const report = await ledger.cleanup(admin);

  assert.equal(report.errors.length, 2, `both failures must be reported: ${JSON.stringify(report.errors)}`);
  assert.ok(report.errors.some((error) => error.kind === FIXTURE_KIND.ACTOR));
  assert.ok(report.errors.some((error) => error.kind === FIXTURE_KIND.AUTH_USER));

  assert.equal(report.residual.length, 2, `both survivors must be reported: ${JSON.stringify(report.residual)}`);
  assert.ok(report.residual.some((residual) => residual.kind === FIXTURE_KIND.ACTOR));
  assert.ok(report.residual.some((residual) => residual.kind === FIXTURE_KIND.AUTH_USER));
});

test('aggregate cleanup frees synthetic automation dependencies and preserves foreign tenants', async () => {
  const admin = seededAdmin();
  const ledger = createFixtureLedger({ label: 'automation purge', purgeSyntheticOrganizations: true });
  admin.seedRow('organizations', { id: 'our-org' });
  admin.seedRow('organizations', { id: 'other-org' });
  admin.seedRow('memberships', { id: 'our-member', organization_id: 'our-org' });
  for (const table of ['agent_runs', 'agent_event_trigger_rules', 'agent_schedule_trigger_rules', 'ellie_notification_outbox']) {
    admin.seedRow(table, { id: `${table}-our`, organization_id: 'our-org' });
    admin.seedRow(table, { id: `${table}-other`, organization_id: 'other-org' });
  }
  ledger.register(FIXTURE_KIND.ORGANIZATION, 'our-org');
  ledger.register(FIXTURE_KIND.MEMBERSHIP, 'our-member');
  // Model PostgreSQL's deferred ownership and tenant-root cascade, not a
  // direct Delete of protected agent evidence.
  const from = admin.from.bind(admin);
  admin.from = (table) => {
    const query = from(table);
    if (table === 'organizations' || table === 'memberships') {
      query.delete = () => ({ eq: async (column, id) => {
        if (table === 'memberships' && admin.rows('agent_runs').some((r) => r.organization_id === 'our-org')) {
          return { error: { message: 'deferred requester membership constraint' } };
        }
        if (table === 'organizations') {
          if (admin.rows('ellie_notification_outbox').some((r) => r.organization_id === id)) {
            return { error: { message: 'restricted notification reference' } };
          }
          for (const child of ['agent_runs', 'agent_event_trigger_rules', 'agent_schedule_trigger_rules', 'memberships']) {
            await from(child).delete().eq('organization_id', id);
          }
        }
        return from(table).delete().eq(column, id);
      } });
    }
    return query;
  };
  const report = await ledger.cleanup(admin);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.residual, []);
  assert.deepEqual(admin.rows('organizations').map((row) => row.id), ['other-org']);
  for (const table of ['agent_runs', 'agent_event_trigger_rules', 'agent_schedule_trigger_rules', 'ellie_notification_outbox']) {
    assert.deepEqual(admin.rows(table).map((row) => row.organization_id), ['other-org']);
  }
});

test('a failed aggregate purge reports surviving fixtures without fallback deletes', async (t) => {
  for (const table of ['ellie_notification_outbox', 'organizations']) {
    await t.test(table, async () => {
      const admin = seededAdmin();
      const ledger = createFixtureLedger({ label: 'failed tenant purge', purgeSyntheticOrganizations: true });
      await createSyntheticTenant({ admin, ledger, label: 'Failed Purge Tenant' });
      const snapshot = ledger.snapshot();
      const [orgId] = snapshot[FIXTURE_KIND.ORGANIZATION];
      const [userId] = snapshot[FIXTURE_KIND.AUTH_USER];
      const [actorId] = snapshot[FIXTURE_KIND.ACTOR];
      admin.seedRow('agent_runs', { id: 'remaining-run', organization_id: orgId });
      admin.seedRow('ellie_notification_outbox', { id: 'our-notification', organization_id: orgId });
      admin.seedRow('organizations', { id: 'other-org' });
      admin.seedRow('ellie_notification_outbox', { id: 'other-notification', organization_id: 'other-org' });
      admin.failNext(`delete:${table}`, 'injected aggregate purge error');

      const report = await ledger.cleanup(admin);
      assert.deepEqual(report.attempted.map(({ kind }) => kind), ['syntheticOrganizationPurge']);
      assert.ok(report.errors.some(({ message }) => message.includes('injected aggregate purge error')));
      assert.ok(report.residual.some(({ kind, id }) => kind === FIXTURE_KIND.AUTH_USER && id === userId));
      assert.ok(report.residual.some(({ kind, id }) => kind === FIXTURE_KIND.ACTOR && id === actorId));
      assert.ok(report.residual.some(({ kind, id }) => kind === FIXTURE_KIND.ORGANIZATION && id === orgId));
      assert.ok(report.residual.some(({ table, id }) => table === 'agent_runs' && id === orgId));
      assert.ok(!report.residual.some(({ id }) => id === 'other-org'));
      assert.ok(admin.rows('organizations').some(({ id }) => id === 'other-org'));
      assert.ok(admin.rows('ellie_notification_outbox').some(({ id }) => id === 'other-notification'));
    });
  }
});

test('the bounded sweeps remove application-created rows that were never registered', async () => {
  const admin = seededAdmin();
  const ledger = createFixtureLedger({ label: 'application-created rows' });

  ledger.register(FIXTURE_KIND.ORGANIZATION, 'org-1');
  ledger.register(FIXTURE_KIND.CONVERSATION, 'conversation-1');
  ledger.register(FIXTURE_KIND.ACTION, 'action-1');

  // Rows the application created while serving a request. The test never saw
  // their identifiers, so they could never be registered. A cleanup that only
  // knew about registered ids would leave them behind.
  admin.seedRow('recommendations', {
    id: 'recommendation-1',
    organization_id: 'org-1',
    situation_id: 'situation-1',
  });
  admin.seedRow('ellie_conversation_messages', {
    id: 'message-1',
    organization_id: 'org-1',
    conversation_id: 'conversation-1',
  });
  admin.seedRow('action_attempts', {
    id: 'attempt-1',
    organization_id: 'org-1',
    action_id: 'action-1',
  });

  const report = await ledger.cleanup(admin);

  assert.deepEqual(report.errors, [], JSON.stringify(report.errors));
  assert.deepEqual(report.residual, [], JSON.stringify(report.residual));
  assert.equal(admin.rows('recommendations').length, 0, 'the unregistered recommendation must be removed');
  assert.equal(admin.rows('ellie_conversation_messages').length, 0, 'the unregistered conversation message must be removed');
  assert.equal(admin.rows('action_attempts').length, 0, 'the unregistered action attempt must be removed');
});

test('the bounded sweeps never reach a foreign container', async () => {
  const admin = seededAdmin();

  // The same three tables, in an organisation, conversation and action that
  // this run did not create.
  admin.seedRow('recommendations', {
    id: 'foreign-recommendation',
    organization_id: 'foreign-org',
    situation_id: 'foreign-situation',
  });
  admin.seedRow('ellie_conversation_messages', {
    id: 'foreign-message',
    organization_id: 'foreign-org',
    conversation_id: 'foreign-conversation',
  });
  admin.seedRow('action_attempts', {
    id: 'foreign-attempt',
    organization_id: 'foreign-org',
    action_id: 'foreign-action',
  });

  const ledger = createFixtureLedger({ label: 'foreign containers' });
  ledger.register(FIXTURE_KIND.ORGANIZATION, 'org-1');
  ledger.register(FIXTURE_KIND.CONVERSATION, 'conversation-1');
  ledger.register(FIXTURE_KIND.ACTION, 'action-1');

  const report = await ledger.cleanup(admin);

  assert.deepEqual(report.errors, [], JSON.stringify(report.errors));
  assert.deepEqual(report.residual, [], JSON.stringify(report.residual));
  assert.equal(admin.rows('recommendations').length, 1, 'the foreign recommendation must survive');
  assert.equal(admin.rows('ellie_conversation_messages').length, 1, 'the foreign conversation message must survive');
  assert.equal(admin.rows('action_attempts').length, 1, 'the foreign action attempt must survive');
});

test('the residual check works for the tables that have no id column', async () => {
  // `membership_roles` is keyed by `(membership_id, role_id)` and
  // `situation_event_links` by `(organization_id, situation_id, event_id)`.
  // Neither has an `id` column, so a residual check that named one would fail
  // against the real database for a reason that has nothing to do with
  // cleanup.
  const admin = createFakeAdmin({
    seed: ROLE_SEED,
    schema: {
      membership_roles: ['membership_id', 'role_id', 'is_primary'],
      situation_event_links: ['organization_id', 'situation_id', 'event_id', 'relation_type'],
    },
  });

  const ledger = createFixtureLedger({ label: 'composite keys' });
  ledger.register(FIXTURE_KIND.MEMBERSHIP, 'membership-1');
  ledger.register(FIXTURE_KIND.SITUATION, 'situation-1');
  admin.seedRow('membership_roles', { membership_id: 'membership-1', role_id: 'role-owner' });
  admin.seedRow('situation_event_links', {
    organization_id: 'org-1',
    situation_id: 'situation-1',
    event_id: 'event-1',
  });

  const report = await ledger.cleanup(admin);

  assert.deepEqual(
    report.errors,
    [],
    `cleanup must not fail on a table without an id column: ${JSON.stringify(report.errors)}`,
  );
  assert.deepEqual(report.residual, [], JSON.stringify(report.residual));
  assert.equal(admin.rows('membership_roles').length, 0);
  assert.equal(admin.rows('situation_event_links').length, 0);
});

test('cleanup is idempotent', async () => {
  const admin = seededAdmin();
  const ledger = createFixtureLedger({ label: 'idempotence' });

  await createSyntheticTenant({ admin, ledger, label: 'Idempotent Tenant' });

  const first = await ledger.cleanup(admin);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.residual, []);

  const second = await ledger.cleanup(admin);
  assert.deepEqual(second.errors, [], 'a second cleanup pass must not report errors');
  assert.deepEqual(second.residual, [], 'a second cleanup pass must not report residuals');
});

test('the ledger refuses to register a resource without an id', () => {
  const ledger = createFixtureLedger();
  assert.throws(() => ledger.register(FIXTURE_KIND.ACTOR, ''), /without an id/);
  assert.throws(() => ledger.register(FIXTURE_KIND.ACTOR, undefined), /without an id/);
});

test('agreement cleanup removes contracts before the tenant and leaves foreign records untouched', async () => {
  assert.throws(()=>createFixtureLedger({purgeSyntheticAgreementContracts:true}),/complete synthetic tenant/);
  const admin=seededAdmin();
  const ledger=createFixtureLedger({purgeSyntheticOrganizations:true,purgeSyntheticAgreementContracts:true});
  const from=admin.from.bind(admin);
  const events=[];
  for(const org of ['ours','foreign']){
    admin.seedRow('organizations',{id:org});
    admin.seedRow('memberships',{id:org+'-member',organization_id:org});
    admin.seedRow('contracts',{id:org+'-contract',organization_id:org});
    admin.seedRow('agreement_operating_relationships',{organization_id:org,contract_id:org+'-contract'});
  }
  ledger.register(FIXTURE_KIND.ORGANIZATION,'ours');
  ledger.register(FIXTURE_KIND.MEMBERSHIP,'ours-member');
  admin.from=table=>{
    const query=from(table);
    if(table==='contracts'||table==='organizations') query.delete=()=>({eq:async(column,id)=>{
      events.push([table,column,id]);
      if(table==='contracts'){
        assert.equal(column,'organization_id');
        // The real database cascades via contract; the runner cannot delete revisions directly.
        await from('agreement_operating_relationships').delete().eq('organization_id',id);
      }else{
        if(admin.rows('agreement_operating_relationships').some(row=>row.organization_id===id))
          return {error:{message:'agreement revision still references a party'}};
        await from('memberships').delete().eq('organization_id',id);
      }
      return from(table).delete().eq(column,id);
    }});
    return query;
  };
  const report=await ledger.cleanup(admin);
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.residual,[]);
  assert.deepEqual(events,[['contracts','organization_id','ours'],['organizations','id','ours'],['organizations','id','ours']]);
  for(const table of ['contracts','memberships','agreement_operating_relationships']){
    assert.deepEqual(admin.rows(table).map(row=>row.organization_id),['foreign']);
  }
  assert.deepEqual(admin.rows('organizations').map(row=>row.id),['foreign']);
});

test('agreement contract cleanup error does not trigger a wider delete', async () => {
  const admin=seededAdmin();
  const ledger=createFixtureLedger({purgeSyntheticOrganizations:true,purgeSyntheticAgreementContracts:true});
  admin.seedRow('organizations',{id:'ours'});
  admin.seedRow('contracts',{id:'contract',organization_id:'ours'});
  ledger.register(FIXTURE_KIND.ORGANIZATION,'ours');
  admin.failNext('delete:contracts','injected agreement contract failure');
  const report=await ledger.cleanup(admin);
  assert.ok(report.errors.some(error=>error.message.includes('injected agreement contract failure')));
  assert.ok(report.residual.some(entry=>entry.kind===FIXTURE_KIND.ORGANIZATION&&entry.id==='ours'));
  assert.equal(admin.rows('contracts').length,1);
  assert.equal(admin.rows('organizations').length,1);
});

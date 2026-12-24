import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectConnectedProviderEvidence, projectCommunicationMessageEvidence } from '../server/src/services/connectedProviderEvidence.ts';

test('planned catalogue providers cannot project generic transactions as connected evidence', () => {
  for(const provider of ['PAYGOPS','FLUTTERWAVE','ODOO','SOLARMAN','OPENSOLAR']) {
    const result=projectConnectedProviderEvidence([{
      id:'record',connection_id:'connection',resource_key:'generic_transaction',external_record_id:'external',
      entity_type:'TRANSACTION',source_uri:null,current_normalized:{reference:'fake',status:'SUCCESS'},last_seen_at:'2026-12-11T00:00:00Z',
    }],new Map([['connection',provider]]),new Map(),new Map(),['payment.read']);
    assert.deepEqual(result,[]);
  }
});

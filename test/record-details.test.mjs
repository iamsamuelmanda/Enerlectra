import assert from 'node:assert/strict';
import test from 'node:test';
import { recordDetailRows } from '../client/src/components/RecordDetails.tsx';

const id = n => '0000000' + n + '-0000-4000-8000-000000000000';
test('saved record details use names and plain words, never ids or stored data', () => {
  const rows = recordDetailRows({
    id: id(1), title: 'Clinic install', status: 'PLANNED', organization_id: id(2), customer_id: id(3), site_id: id(4), asset_id: null,
    owner_id: id(5), created_by: id(5), last_actor_id: id(5), due_at: '2027-01-15T10:00:00Z', evidence: [], priority: 'HIGH_PRIORITY',
    details: { description: 'Roof access from the north', steps: [{ id: id(6), title: 'Mount' }], sourceRef: id(7) }, metadata: {}, linked_work_item_id: id(8),
  }, { customers: [{ id: id(3), name: 'Kabwe Clinic' }], sites: [], assets: [], people: [{ id: id(5), name: 'Ada' }], ownerLabel: 'Installation owner', dueLabel: 'Target installation date', dateOnly: true });
  assert.deepEqual(rows, [['Customer', 'Kabwe Clinic'], ['Site', 'Name unavailable'], ['Installation owner', 'Ada'], ['Target installation date', '15 Jan 2027'], ['Notes', 'Roof access from the north'], ['Priority', 'High priority']]);
  assert.doesNotMatch(JSON.stringify(rows), /0000-4000|[{}]/);
});

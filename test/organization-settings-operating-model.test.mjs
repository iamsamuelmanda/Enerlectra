import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOperatingActivities,
  serializeOperatingActivities,
  legacyBusinessActivityNames,
} from '../client/src/lib/operating-model.ts';

test('legacy business activity lists are upgraded without losing their names', () => {
  const rows = normalizeOperatingActivities(undefined, ['Solar installation', 'Equipment distribution']);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.name), ['Solar installation', 'Equipment distribution']);
  assert.equal(rows[0].accountableTeam, '');
});

test('structured operating activities preserve ownership, delivery and handoff context', () => {
  const rows = normalizeOperatingActivities([{
    id: 'solar',
    name: 'Solar installation',
    services: 'Design and install PV systems',
    accountable_team: 'Installation team',
    delivery_partners: 'Electrical subcontractor',
    handoffs: 'Commissioning after installation',
    revenue_model: 'Milestone payment',
  }]);
  assert.deepEqual(rows[0], {
    id: 'solar',
    name: 'Solar installation',
    services: 'Design and install PV systems',
    accountableTeam: 'Installation team',
    deliveryPartners: 'Electrical subcontractor',
    handoffs: 'Commissioning after installation',
    revenueModel: 'Milestone payment',
  });
});

test('serialization trims values, drops blank rows and maintains legacy activity projection', () => {
  const rows = [
    { id: ' a ', name: ' Solar installation ', services: ' Design ', accountableTeam: ' Ops ', deliveryPartners: '', handoffs: '', revenueModel: '' },
    { id: 'blank', name: '', services: '', accountableTeam: '', deliveryPartners: '', handoffs: '', revenueModel: '' },
  ];
  const saved = serializeOperatingActivities(rows);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Solar installation');
  assert.deepEqual(legacyBusinessActivityNames(rows), ['Solar installation']);
});

test('legacy comma and newline values are both accepted', () => {
  assert.deepEqual(
    normalizeOperatingActivities(null, 'Solar installation, Equipment distribution\\nEnergy-as-a-service').map(row => row.name),
    ['Solar installation', 'Equipment distribution', 'Energy-as-a-service'],
  );
});

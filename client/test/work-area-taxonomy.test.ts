import test from 'node:test';
import assert from 'node:assert/strict';
import type { Asset, Customer, NativeCapabilityKey, NativeCapabilityRecord, Site } from '../src/lib/operational-api';
import {
  WORK_AREA_GROUPS,
  WORK_AREA_META,
  formatEquipmentStatus,
  formatEquipmentSummary,
  formatSiteSummary,
  matchesCapabilityRecordFilter,
  resolveRecordContext,
} from '../src/lib/work-area-taxonomy';

const ALL_CAPABILITY_KEYS: NativeCapabilityKey[] = [
  'CUSTOMER_MANAGEMENT',
  'SITE_MANAGEMENT',
  'INSTALLATION',
  'COMMISSIONING',
  'WARRANTY',
  'MAINTENANCE',
  'FIELD_SERVICE',
  'PAYMENT_RECONCILIATION',
  'COLLECTIONS',
  'CUSTOMER_SUPPORT',
  'REMOTE_SERVICE',
  'MONITORING',
  'CONTRACT_MANAGEMENT',
  'PORTFOLIO_REPORTING',
  'STOCK',
  'PAYGO',
  'SALES',
];

test('WORK_AREA_GROUPS assigns every capability once and fixes Sites vs Service and repairs grouping', () => {
  const seen = WORK_AREA_GROUPS.flatMap(group => [...group.keys]);
  assert.equal(seen.length, ALL_CAPABILITY_KEYS.length);
  assert.equal(new Set(seen).size, ALL_CAPABILITY_KEYS.length);

  const sitesGroup = WORK_AREA_GROUPS.find(group => group.key === 'sites');
  assert.ok(sitesGroup);
  assert.equal(sitesGroup.label, 'Sites');
  assert.deepEqual([...sitesGroup.keys], ['SITE_MANAGEMENT', 'STOCK']);

  const serviceGroup = WORK_AREA_GROUPS.find(group => group.key === 'service');
  assert.ok(serviceGroup);
  assert.equal(serviceGroup.label, 'Service and repairs');
  assert.deepEqual([...serviceGroup.keys], ['FIELD_SERVICE', 'MAINTENANCE', 'WARRANTY', 'MONITORING', 'REMOTE_SERVICE']);

  assert.equal(WORK_AREA_META.SITE_MANAGEMENT.title, 'Sites and equipment');
  assert.equal(WORK_AREA_META.FIELD_SERVICE.title, 'Service & repair jobs');
  assert.equal(WORK_AREA_META.FIELD_SERVICE.homeLabel, 'Service & repair jobs');

  // Ensure no copy reverts to the confusing "Site visits" or "Asset" terminology
  for (const key of ALL_CAPABILITY_KEYS) {
    const meta = WORK_AREA_META[key];
    assert.ok(!/site visits/i.test(meta.title), `${key} title should not mention Site visits`);
    assert.ok(!/site visits/i.test(meta.homeLabel), `${key} homeLabel should not mention Site visits`);
  }
});

test('formats equipment status, equipment summary, and site summary consistently', () => {
  assert.equal(formatEquipmentStatus('ACTIVE'), 'Active');
  assert.equal(formatEquipmentStatus('FAULTED'), 'Needs service');
  assert.equal(formatEquipmentStatus('INACTIVE'), 'Inactive');
  assert.equal(formatEquipmentStatus('RETIRED'), 'Retired');

  assert.equal(
    formatEquipmentSummary({
      asset_type: 'Hybrid Inverter',
      manufacturer: 'Deye',
      model: 'SUN-8K-SG01LP1-EU',
      serial_number: 'DY-88412',
    }),
    'Deye SUN-8K-SG01LP1-EU · Hybrid Inverter · Serial DY-88412',
  );

  assert.equal(
    formatSiteSummary({
      address: 'Plot 14, Ibex Hill, Lusaka',
      latitude: -15.4167,
      longitude: 28.3532,
    }),
    'Plot 14, Ibex Hill, Lusaka · Map pin saved',
  );

  assert.equal(
    formatSiteSummary({
      address: '',
      latitude: null,
      longitude: null,
    }),
    'No address yet · No map pin yet',
  );
});

const SAMPLE_CUSTOMERS: Customer[] = [
  { id: 'cust-1', name: 'Chanda Farmstead', phone: '+260977100200', email: 'chanda@farm.zm' },
  { id: 'cust-2', name: 'Kabwe Maize Mill', phone: '+260966555888', email: 'ops@kabwemill.zm' },
];

const SAMPLE_SITES: Site[] = [
  {
    id: 'site-1',
    name: 'Ibex Hill Main House',
    address: 'Plot 14 Ibex Hill, Lusaka',
    customer_id: 'cust-1',
    latitude: -15.4167,
    longitude: 28.3532,
  },
  {
    id: 'site-2',
    name: 'Kabwe Borehole Station',
    address: 'Great North Road Km 8, Kabwe',
    customer_id: 'cust-2',
    latitude: null,
    longitude: null,
  },
];

const SAMPLE_ASSETS: Asset[] = [
  {
    id: 'asset-1',
    asset_type: 'Hybrid Inverter',
    manufacturer: 'Deye',
    model: 'SUN-8K-SG01LP1-EU',
    serial_number: 'DY-1001',
    customer_id: 'cust-1',
    site_id: 'site-1',
    status: 'ACTIVE',
  },
  {
    id: 'asset-2',
    asset_type: 'Solar Borehole Pump',
    manufacturer: 'Lorentz',
    model: 'PS2-1800',
    serial_number: 'LZ-9921',
    customer_id: 'cust-2',
    site_id: 'site-2',
    status: 'FAULTED',
  },
];

test('resolveRecordContext resolves direct and equipment-linked customer, location, and pin state', () => {
  const viaAsset = resolveRecordContext(
    { customer_id: null, site_id: null, asset_id: 'asset-1' },
    { customers: SAMPLE_CUSTOMERS, sites: SAMPLE_SITES, assets: SAMPLE_ASSETS },
  );

  assert.equal(viaAsset.customer?.id, 'cust-1');
  assert.equal(viaAsset.site?.id, 'site-1');
  assert.equal(viaAsset.asset?.id, 'asset-1');
  assert.equal(viaAsset.hasPin, true);
  assert.deepEqual(viaAsset.summaryParts, [
    'Chanda Farmstead',
    'Ibex Hill Main House — Plot 14 Ibex Hill, Lusaka',
    'Deye SUN-8K-SG01LP1-EU · Hybrid Inverter · Serial DY-1001',
  ]);

  const withoutPin = resolveRecordContext(
    { customer_id: 'cust-2', site_id: 'site-2', asset_id: 'asset-2' },
    { customers: SAMPLE_CUSTOMERS, sites: SAMPLE_SITES, assets: SAMPLE_ASSETS },
  );
  assert.equal(withoutPin.hasPin, false);
});

test('matchesCapabilityRecordFilter finds records by location address, customer, equipment brand/serial, and filter selects', () => {
  const lookup = { customers: SAMPLE_CUSTOMERS, sites: SAMPLE_SITES, assets: SAMPLE_ASSETS };
  const maintenancePlan: NativeCapabilityRecord = {
    id: 'rec-maint-1',
    title: 'Quarterly array clean and DC voltage check',
    status: 'OPEN',
    site_id: 'site-1',
    customer_id: 'cust-1',
    asset_id: 'asset-1',
    details: { description: 'Inspect battery cables and surge arrestor' },
  };
  const monitoringAlert: NativeCapabilityRecord = {
    id: 'rec-mon-1',
    title: 'Low pressure shutdown fault',
    status: 'ESCALATED',
    site_id: 'site-2',
    customer_id: 'cust-2',
    asset_id: 'asset-2',
    alert_code: 'ERR-PUMP-42',
  };

  // Search by site address / town
  assert.equal(matchesCapabilityRecordFilter(maintenancePlan, { query: 'ibex lusaka' }, lookup), true);
  assert.equal(matchesCapabilityRecordFilter(monitoringAlert, { query: 'ibex lusaka' }, lookup), false);

  // Search by equipment brand / serial / alert code
  assert.equal(matchesCapabilityRecordFilter(maintenancePlan, { query: 'deye dy-1001' }, lookup), true);
  assert.equal(matchesCapabilityRecordFilter(monitoringAlert, { query: 'lorentz err-pump-42' }, lookup), true);

  // Search by customer name
  assert.equal(matchesCapabilityRecordFilter(monitoringAlert, { query: 'kabwe maize' }, lookup), true);

  // Site and customer dropdown isolation
  assert.equal(matchesCapabilityRecordFilter(maintenancePlan, { siteId: 'site-1' }, lookup), true);
  assert.equal(matchesCapabilityRecordFilter(maintenancePlan, { siteId: 'site-2' }, lookup), false);
  assert.equal(matchesCapabilityRecordFilter(monitoringAlert, { customerId: 'cust-2' }, lookup), true);
  assert.equal(matchesCapabilityRecordFilter(monitoringAlert, { customerId: 'cust-1' }, lookup), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLAR_EQUIPMENT_CATALOG,
  buildOrganizationCatalogEntries,
  loadCustomEquipmentCatalog,
  mergeEquipmentCatalog,
  rememberCustomEquipmentEntry,
  searchEquipmentCatalog,
  suggestCustomDraftFromQuery,
} from '../src/lib/equipment-catalog';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('searches catalog across manufacturer, model, specs, and category', () => {
  const deye8k = searchEquipmentCatalog(SOLAR_EQUIPMENT_CATALOG, { query: 'deye 8k' });
  assert.ok(deye8k.length >= 1);
  assert.equal(deye8k[0].manufacturer, 'Deye');
  assert.equal(deye8k[0].model, 'SUN-8K-SG01LP1-EU');

  const pylon = searchEquipmentCatalog(SOLAR_EQUIPMENT_CATALOG, { query: 'US5000' });
  assert.equal(pylon[0].manufacturer, 'Pylontech');
  assert.equal(pylon[0].assetType, 'Lithium Battery');

  const borehole = searchEquipmentCatalog(SOLAR_EQUIPMENT_CATALOG, {
    query: 'borehole',
    category: 'pumps',
  });
  assert.ok(borehole.length >= 2);
  assert.ok(borehole.every((item) => item.category === 'pumps'));
});

test('merges previously used org assets without duplicating built-in catalog items', () => {
  const existingAssets = [
    // Exact duplicate of built-in US5000 -> should not appear twice
    { asset_type: 'Lithium Battery', manufacturer: 'Pylontech', model: 'US5000' },
    // Custom org item -> should surface cleanly as organization gear
    { asset_type: 'Hybrid Inverter', manufacturer: 'Sigenergy', model: 'SigenStor 10kW' },
  ];

  const orgEntries = buildOrganizationCatalogEntries(existingAssets);
  assert.equal(orgEntries.length, 1);
  assert.equal(orgEntries[0].manufacturer, 'Sigenergy');
  assert.equal(orgEntries[0].source, 'organization');

  const merged = mergeEquipmentCatalog(existingAssets);
  const orgFiltered = searchEquipmentCatalog(merged, { category: 'organization' });
  assert.equal(orgFiltered.length, 1);
  assert.equal(orgFiltered[0].model, 'SigenStor 10kW');
});

test('remembers custom equipment models isolated per organization', () => {
  const storage = memoryStorage();
  rememberCustomEquipmentEntry(
    'org-lusaka',
    { assetType: 'Hybrid Inverter', manufacturer: 'Sigenergy', model: 'SigenStor EC 12kW' },
    storage,
  );

  // Built-in match should not create redundant custom record
  const duplicateBuiltIn = rememberCustomEquipmentEntry(
    'org-lusaka',
    { assetType: 'Lithium Battery', manufacturer: 'Pylontech', model: 'US5000' },
    storage,
  );
  assert.equal(duplicateBuiltIn, null);

  const lusakaItems = loadCustomEquipmentCatalog('org-lusaka', storage);
  const kitweItems = loadCustomEquipmentCatalog('org-kitwe', storage);

  assert.equal(lusakaItems.length, 1);
  assert.equal(lusakaItems[0].model, 'SigenStor EC 12kW');
  assert.equal(kitweItems.length, 0);
});

test('suggests reasonable draft manufacturer/model/type from unmatched search query', () => {
  const draft = suggestCustomDraftFromQuery('Sigenergy 10kW Hybrid');
  assert.equal(draft.assetType, 'Hybrid Inverter');
  assert.equal(draft.manufacturer, 'Sigenergy');
  assert.equal(draft.model, '10kW Hybrid');

  const batteryDraft = suggestCustomDraftFromQuery('Revolt 15kWh battery');
  assert.equal(batteryDraft.assetType, 'Lithium Battery');
  assert.equal(batteryDraft.manufacturer, 'Revolt');
});

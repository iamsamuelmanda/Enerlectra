import test from 'node:test';
import assert from 'node:assert/strict';
import { getMarketplaceCatalogue, getMarketplaceProvider, listMarketplaceProviders } from '../server/src/services/integrationMarketplaceCatalog.ts';

test('marketplace catalogue treats each provider ecosystem as one connection with multiple capabilities', () => {
  const google = getMarketplaceProvider('GOOGLE_WORKSPACE');
  assert.ok(google);
  assert.equal(google.connectionMethod, 'ONE_GOOGLE_ACCOUNT_OAUTH');
  assert.equal(google.existingAccountRequired, true);
  assert.equal(google.accountCreationByEnerlectra, false);
  assert.equal(google.capabilities.find(item => item.key === 'gmail_read')?.availability, 'AVAILABLE');
  for (const key of ['sheets_read', 'drive_file_access', 'docs_read', 'calendar']) {
    assert.equal(google.capabilities.find(item => item.key === key)?.availability, 'PLANNED');
  }
});

test('mobile-money rails distinguish current Lenco-routed support from future direct provider connections', () => {
  const lenco = getMarketplaceProvider('LENCO_MOBILE_MONEY');
  assert.ok(lenco);
  assert.equal(lenco.userFacing, false);
  assert.ok(listMarketplaceProviders().every(provider => provider.providerKey !== 'LENCO_MOBILE_MONEY'));
  for (const key of ['mtn_collections', 'airtel_collections', 'zamtel_collections', 'status_reconciliation']) {
    assert.equal(lenco.capabilities.find(item => item.key === key)?.availability, 'PLANNED');
  }
  assert.equal(lenco.capabilities.find(item => item.key === 'payouts')?.availability, 'PLANNED');
  // Direct provider connections were consolidated under Lenco; they are no longer separate catalogue entries
  assert.equal(getMarketplaceProvider('AIRTEL_MONEY_DIRECT'), undefined);
  assert.equal(getMarketplaceProvider('MTN_MOMO_DIRECT'), undefined);
});

test('CSV file import is not listed as a connected service', () => {
  assert.equal(getMarketplaceProvider('EXCEL_INVENTORY'), undefined);
  assert.ok(listMarketplaceProviders().every(provider => provider.providerKey !== 'EXCEL_INVENTORY'));
});

test('every marketplace entry preserves the bring-your-own-account invariant', () => {
  const providers = listMarketplaceProviders();
  assert.ok(providers.length >= 3);
  for (const provider of providers) {
    assert.equal(provider.accountCreationByEnerlectra, false);
    assert.ok(provider.authorizationModel.length > 0);
    assert.ok(provider.productBoundary.length > 0);
  }
});

test('personal WhatsApp is not represented by the optional Business Platform connector', () => {
  const whatsapp = getMarketplaceProvider('WHATSAPP_BUSINESS');
  assert.ok(whatsapp);
  assert.equal(whatsapp.existingAccountRequired, true);
  assert.match(whatsapp.productBoundary, /personal-account sync|personal WhatsApp/i);
});

test('PaygOps is discoverable as planned read-only PAYGo evidence, not a ready tool', () => {
  const paygops = listMarketplaceProviders().find(item => item.providerKey === 'PAYGOPS');
  assert.ok(paygops);
  assert.equal(paygops.category, 'PAYGO_CREDIT_OPERATIONS');
  assert.equal(paygops.connectionMethod, 'NOT_YET_AVAILABLE');
  assert.equal(paygops.availability, 'COMING_SOON');
  assert.deepEqual(paygops.capabilities.map(item => item.key), ['paygo_payment_evidence','paygo_contract_credit','paygo_device_status']);
  assert.ok(paygops.capabilities.every(item => item.access === 'READ' && item.availability === 'PLANNED'));
  assert.match(paygops.productBoundary, /not proof of settlement or device unlock/);
});

test('the primary categories are ordered and every public tool has exactly one valid category and native work areas', () => {
  const { integrations, categories } = getMarketplaceCatalogue();
  assert.deepEqual(categories.map(category => category.key), ['PAYGO_CREDIT_OPERATIONS','MESSAGING','MOBILE_MONEY','ACCOUNTING_ERP','ASSET_MONITORING','SOLAR_DESIGN','OTHER_APPS']);
  assert.deepEqual(Object.fromEntries(integrations.map(p => [p.providerKey, p.category])), {
    GOOGLE_WORKSPACE: 'MESSAGING', PAYGOPS: 'PAYGO_CREDIT_OPERATIONS', WHATSAPP_BUSINESS: 'MESSAGING',
    FLUTTERWAVE: 'MOBILE_MONEY', ODOO: 'ACCOUNTING_ERP', SOLARMAN: 'ASSET_MONITORING', OPENSOLAR: 'SOLAR_DESIGN', MCP_APP: 'OTHER_APPS',
    AFRICAS_TALKING_SMS: 'MESSAGING', PHONE_SMS_GATEWAY: 'MESSAGING', PAWAPAY_MOBILE_MONEY: 'MOBILE_MONEY',
  });
  assert.equal(new Set(integrations.map(p=>p.providerKey)).size, integrations.length);
  for (const provider of integrations) {
    assert.ok(categories.some(category=>category.key===provider.category));
    assert.ok(provider.workAreas.length > 0);
    assert.equal(new Set(provider.workAreas.map(area=>area.key)).size, provider.workAreas.length);
  }
  assert.ok(integrations.filter(p=>p.availability==='COMING_SOON').every(p=>
    p.connectionMethod==='NOT_YET_AVAILABLE'&&p.capabilities.every(c=>c.availability==='PLANNED'&&c.access==='READ')));
});

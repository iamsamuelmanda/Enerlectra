import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { descriptionKey, inclusiveLine, paymentCode, planTaxInvoice, saleFor, unitFor } from '../server/src/services/taxInvoices/plan.ts';
import { itemClass, searchItemClasses } from '../server/src/services/taxInvoices/classes.ts';
import { digitax } from '../server/src/services/taxInvoices/digitax.ts';
import { liveTaxInvoicesAllowed, taxInvoicesEnabled } from '../server/src/services/taxInvoices/index.ts';
import { businessAnswer, businessQuestion } from '../server/src/services/ellieBusinessAnswers.ts';
import { formRequest } from '../server/src/services/ellieFormRequests.ts';
import { buildMorningBriefSummary } from '../client/src/lib/home-role-brief.ts';
import { standardVat, standardVatSafeToSend, vatChoices, zambiaDay, zeroRatingReviewedAfter } from '../server/src/services/vatRates.ts';
import { digitaxSandbox } from './support/digitax-sandbox.mjs';

const now = new Date('2026-12-31T10:00:00Z');
const line = (lineNumber, product, description, quantity, unitPrice, rate = 16) => {
  const sub = Math.round(quantity * unitPrice * 100) / 100;
  return { line_number: lineNumber, product_id: product, description, quantity, unit_price: unitPrice, tax_rate: rate, line_subtotal: sub, line_tax: Math.round(sub * rate) / 100 };
};
const invoice = (lines, extra = {}) => ({ invoice_number: 'INV-0001', status: 'ISSUED', issue_date: '2026-12-30', currency: 'ZMW', total: Math.round(lines.reduce((sum, row) => sum + row.line_subtotal + row.line_tax, 0) * 100) / 100, ...extra });
const panel = { id: 'd1', product_id: 'p1', description_key: null, class_code: '32111701', class_name: 'Photovoltaic cells', unit_code: 'U', origin_code: 'CN', vat_category: 'A' };
const labour = { id: 'd2', product_id: null, description_key: descriptionKey('Installation labour'), class_code: '72151203', class_name: 'x', unit_code: null, origin_code: null, vat_category: 'A' };
const plan = (lines, details = [panel, labour], extra = {}, exchangeRate = null, vat = {}) => planTaxInvoice(invoice(lines, extra), lines, details, { exchangeRate, now, standardRate: 16, providerReady: true, ...vat });

test('a price including VAT always multiplies back to the exact invoice amount', () => {
  assert.deepEqual(inclusiveLine(3, 10000), { quantity: 3, unit_price: 33.3334, total_amount: 100, discount_amount: 0.0002 }, 'the exact figures ZRA accepted');
  assert.deepEqual(inclusiveLine(2, 23200), { quantity: 2, unit_price: 116, total_amount: 232, discount_amount: 0 });
  let seed = 7; const random = most => { seed = (seed * 48271) % 2147483647; return 1 + seed % most; };
  for (let run = 0; run < 20_000; run++) {
    const quantity = random(run % 3 ? 50_000 : 900_000) / [1000, 100, 10, 1][run % 4], total = random(run % 5 ? 5_000_000 : 1_000_000_000);
    const out = inclusiveLine(Math.round(quantity * 1000) / 1000, total);
    const e4 = value => BigInt(Math.round(value * 10_000)), e3 = value => BigInt(Math.round(value * 1000));
    assert.equal(e3(out.quantity) * e4(out.unit_price) - e4(out.discount_amount) * 1000n, e4(out.total_amount) * 1000n, quantity + ' for ' + total);
    assert.ok(out.discount_amount >= 0 && out.discount_amount <= out.quantity * 0.1 + 1e-9, 'never more than a sliver');
    assert.equal(e4(out.total_amount), BigInt(total) * 100n);
  }
  assert.throws(() => inclusiveLine(0, 100)); assert.throws(() => inclusiveLine(1, 0));
});

test('an invoice goes out whole or not at all', () => {
  const lines = [line(1, 'p1', '550 W panel', 3, 28.735), line(2, null, 'Installation  LABOUR', 1, 500), line(3, 'p1', '550 W panel', 2, 30)];
  const good = plan(lines);
  assert.deepEqual(good.problems, []);
  assert.equal(good.groups.length, 2, 'the same product on two lines is one line for ZRA'); assert.equal(good.groups[0].quantity, 5);
  const sale = saleFor('INV-0001', invoice(lines), { name: 'Chisomo Farms', tpin: '1000000001' }, good, new Map([['d1', 'item_1'], ['d2', 'item_2']]), '02', null);
  assert.equal(Math.round(sale.items.reduce((sum, item) => sum + item.total_amount, 0) * 100), Math.round(invoice(lines).total * 100));
  assert.equal(sale.customer_tpin, '1000000001'); assert.ok(!('exchange_rate' in sale));
  assert.ok(!('customer_tpin' in saleFor('x', invoice(lines), { name: 'Mary', tpin: null }, good, new Map(), '02', null)));
  const codes = result => result.problems.map(problem => problem.code);
  assert.deepEqual(codes(plan(lines, [panel])), ['DETAILS_NEEDED']);
  assert.deepEqual(codes(plan([line(1, 'p1', 'Panel', 1, 0)])), ['NO_PRICE']);
  assert.deepEqual(codes(plan([line(1, 'p1', 'Panel', 1, 100, 10)])), ['VAT_RATE']);
  assert.deepEqual(codes(plan([line(1, 'p1', 'Panel', 1, 100, 0)])), ['VAT_DIFFERENT'], '0% is never guessed to be zero-rated or exempt');
  assert.deepEqual(codes(plan([line(1, 'p1', 'Panel', 1, 100, 0)], [{ ...panel, vat_category: 'D' }])), []);
  assert.deepEqual(codes(plan(lines, undefined, { total: 1 })), ['TOTAL_DIFFERENT']);
  assert.deepEqual(codes(plan(lines, undefined, { status: 'VOID' })), ['INVOICE_VOID']);
  assert.deepEqual(codes(plan(lines, undefined, { issue_date: '2026-12-01' })), ['TOO_OLD']); assert.deepEqual(codes(plan(lines, undefined, { issue_date: '2026-12-02' })), []);
  assert.deepEqual(codes(plan(lines, undefined, { currency: 'USD' })), ['EXCHANGE_RATE']); assert.deepEqual(codes(plan(lines, undefined, { currency: 'USD' }, 25.5)), []);
});

test('the date on the invoice decides its VAT, and zero-rated is not exempt', () => {
  const changes = [{ kind: 'STANDARD_RATE', effective_from: '2000-01-01', rate: '16.00', confirmed_at: '2026-12-31T00:00:00Z', provider_ready_at: '2026-12-31T00:00:00Z' }];
  const prepared = { kind: 'STANDARD_RATE', effective_from: '2027-01-01', rate: '16.50', confirmed_at: null, provider_ready_at: null };
  assert.equal(standardVat([...changes, prepared], '2027-03-01').rate, 16, 'a prepared change does nothing until it is law');
  const law = [...changes, { ...prepared, confirmed_at: '2027-01-04T08:00:00Z' }];
  assert.deepEqual([standardVat(law, '2026-12-31'), standardVat(law, '2027-01-01')], [{ rate: 16, providerReady: true }, { rate: 16.5, providerReady: false }]);
  assert.throws(() => standardVat([], '2027-01-01'), /VAT_RATE_UNKNOWN/);
  // Real invoices: DigiTax may switch before the law is confirmed here, or after.
  const pending = [...changes, prepared], seen = law.map(row => ({ ...row, provider_ready_at: '2027-01-02T00:00:00Z' }));
  assert.equal(standardVatSafeToSend(pending, '2026-12-31', '2026-12-31'), true, 'nothing waits before the day');
  assert.equal(standardVatSafeToSend(pending, '2027-01-01', '2027-01-01'), false, 'due but not confirmed: nobody knows which rate they charge');
  assert.equal(standardVatSafeToSend(pending, '2026-12-31', '2027-01-01'), false, 'a December invoice sent in January waits too');
  assert.equal(standardVatSafeToSend(law, '2027-01-01', '2027-01-01'), false, 'confirmed, but DigiTax was not seen charging it');
  assert.equal(standardVatSafeToSend(seen, '2027-01-02', '2027-01-02'), true);
  assert.equal(standardVatSafeToSend(seen, '2026-12-31', '2027-01-02'), false, 'an old rate after the change is not proven');
  assert.equal(zambiaDay(new Date('2026-12-31T22:30:00Z')), '2027-01-01', 'the day in Zambia, not in London');
  const review = { kind: 'ZERO_RATING_REVIEW', effective_from: '2027-01-01', rate: null, confirmed_at: null, provider_ready_at: null };
  assert.equal(zeroRatingReviewedAfter([review], '2027-02-01'), null);
  assert.equal(zeroRatingReviewedAfter([{ ...review, confirmed_at: '2027-01-04T08:00:00Z' }], '2027-02-01'), Date.parse('2027-01-04T08:00:00Z'));
  assert.deepEqual(vatChoices(16.5).map(choice => choice.label), ['Standard VAT, 16.5%', 'Zero-rated, 0%', 'Exempt, no VAT']);
  const codes = result => result.problems.map(problem => problem.code), at = (rate, vat, days) => plan([{ ...line(1, 'p1', 'Panel', 1, 100, rate), vat_category: vat }], undefined, { issue_date: days }, null, { standardRate: standardVat(law, days).rate });
  assert.deepEqual([codes(at(16, 'A', '2026-12-31')), codes(at(16, 'A', '2027-01-02')), codes(at(16.5, 'A', '2027-01-02'))], [[], ['VAT_RATE'], []]);
  // The product was reclassed since; the invoice keeps what it said.
  const old = plan([{ ...line(1, 'p1', 'Panel', 1, 100, 0), vat_category: 'C3' }]); assert.deepEqual(codes(old), []); assert.equal(old.groups[0].details.vat_category, 'C3');
  assert.deepEqual(codes(plan([{ ...line(1, 'p1', 'Panel', 1, 100, 0), vat_category: 'D' }, { ...line(2, 'p1', 'Panel', 1, 100), vat_category: 'A' }])), ['VAT_MIXED']);
  assert.deepEqual(codes(plan([line(1, 'p1', 'Panel', 1, 100)], undefined, {}, null, { providerReady: false })), ['VAT_NOT_READY']);
  assert.deepEqual(codes(plan([{ ...line(1, 'p1', 'Panel', 1, 100, 0), vat_category: 'C3' }], undefined, {}, null, { providerReady: false })), [], 'a rate that did not change is not held up');
});

test('how it was paid is taken from the records', () => {
  assert.equal(paymentCode(100, 0, []), '02'); assert.equal(paymentCode(100, 40, ['PAWAPAY_MOBILE_MONEY']), '03');
  assert.equal(paymentCode(100, 100, ['PAWAPAY_MOBILE_MONEY']), '06'); assert.equal(paymentCode(100, 100, ['BANK_TRANSFER']), '08');
  assert.equal(paymentCode(100, 100, ['CASH']), '01'); assert.equal(paymentCode(100, 100, ['']), '07'); assert.equal(paymentCode(100, 100, ['CASH', 'BANK_TRANSFER']), '07');
  assert.equal(unitFor('Metres'), 'MTR'); assert.equal(unitFor('bag'), null);
});

test('ZRA’s own list of product types is searched as people write', async () => {
  const rows = gunzipSync(readFileSync('server/src/assets/zra-item-classes.csv.gz')).toString().split('\n').filter(row => /^\d{8},/.test(row));
  assert.equal(rows.length, 149_834); assert.equal((await itemClass('32121705')).name, 'Inverters'); assert.equal(await itemClass('99999999'), null);
  const top = async query => (await searchItemClasses(query)).slice(0, 5).map(entry => entry.name);
  assert.ok((await top('5 kW inverters')).includes('Inverters')); assert.ok((await top('photovoltaic')).includes('Photovoltaic cells')); assert.ok((await top('lithium battery')).includes('Lithium batteries'));
  assert.equal((await top('550W solar panel'))[0], 'Photovoltaic cells'); assert.equal((await top('Installation labour'))[0], 'Electric power system construction service');
  assert.deepEqual(await searchItemClasses('%'), []);
});

test('the provider client says what is certain and what is not, and never shows the key', async () => {
  const box = digitaxSandbox(), at = fetcher => digitax(box.key, { fetcher, wait: async () => undefined });
  assert.equal((await at(box.fetcher).info()).test, true);
  assert.equal((await digitax('k', { fetcher: async () => new Response(JSON.stringify({ id: 'b', is_live: true })), wait: async () => undefined }).info()).test, false, 'a business that does not plainly say test is treated as real');
  const answering = (status, body = {}, headers = {}) => at(async () => new Response(JSON.stringify(body), { status, headers }));
  const fails = async (client, code, refused) => assert.rejects(client.sell({ items: [] }), error => { assert.equal(error.code, code); assert.equal(error.refused, refused); assert.ok(!JSON.stringify(error).includes(box.key)); return true; });
  await fails(answering(401), 'TAX_KEY_REFUSED', true); await fails(answering(429, {}, { 'retry-after': '7' }), 'TAX_RATE_LIMITED', true);
  await fails(answering(500), 'TAX_UNAVAILABLE', false); await fails(answering(408), 'TAX_UNAVAILABLE', false);
  await fails(at(async () => { throw new TypeError('fetch failed'); }), 'TAX_UNAVAILABLE', false);
  await fails(at(async () => new Response('<html>', { status: 200 })), 'TAX_UNAVAILABLE', false);
  await fails(answering(409, { message: 'trader_invoice_number has already been used' }), 'TAX_NUMBER_USED', true); await fails(answering(412, { message: 'not enough stock for item' }), 'TAX_NOT_ENOUGH_STOCK', true);
  let asked = 0; assert.equal((await at(async () => ++asked < 3 ? new Response('{"error_msg":"API rate limit exceeded"}', { status: 429, headers: { 'x-ratelimit-reset': '1' } }) : new Response('{"id":"b","is_test":true}')).info()).test, true); assert.equal(asked, 3);
  const sale = await answering(200, { id: 'sale_1', status: 'COMPLETED', receipt_url: 'javascript:alert(1)' }).sale('sale_1'); assert.equal(sale.receiptUrl, null);
  assert.equal((await answering(200, { id: 'sale_1', receipt_url: 'https://zra.org.zm.evil.test/x' }).sale('sale_1')).receiptUrl, null);
  await assert.rejects(answering(200).sale('../items'), 'an id can never change the address');
});

test('off by default, and real tax invoices need their own approval', () => {
  const org = '7a1aa3ad-0aa2-4dde-b500-0e6af8faa70f', keep = { ...process.env };
  try {
    for (const name of ['TAX_INVOICES_ENABLED', 'TAX_INVOICES_PREVIEW_ORGANIZATION_ID', 'TAX_INVOICES_LIVE_ORGANIZATION_IDS']) delete process.env[name];
    assert.equal(taxInvoicesEnabled(org), false); assert.equal(liveTaxInvoicesAllowed(org), false);
    process.env.TAX_INVOICES_ENABLED = 'true'; assert.equal(taxInvoicesEnabled(org), true); assert.equal(liveTaxInvoicesAllowed(org), false);
    process.env.TAX_INVOICES_LIVE_ORGANIZATION_IDS = 'someone-else, ' + org; assert.equal(liveTaxInvoicesAllowed(org), true); assert.equal(liveTaxInvoicesAllowed(''), false);
  } finally { process.env = keep; }
});

test('Ellie understands tax invoice requests and stays out of the way where they are off', async () => {
  for (const words of ['Send INV-0004 to ZRA', 'please submit invoice inv-0004 to DigiTax', 'Make a tax invoice for INV-0004']) assert.deepEqual(formRequest(words), { job: 'TAX_INVOICE', about: 'INV-0004' }, words);
  for (const words of ['Which invoices have not been sent to ZRA?', 'Which invoices still need to go to ZRA', 'Are all our invoices registered with ZRA?']) assert.deepEqual(businessQuestion(words), { topic: 'TAX' }, words);
  for (const words of ['Which supplier bills are waiting?', 'what supplier invoices need an answer', 'Show me the supplier bills', 'Which bills have our suppliers sent us?']) assert.deepEqual(businessQuestion(words), { topic: 'SUPPLIER_BILLS' }, words);
  assert.deepEqual(businessQuestion('Which bills are unpaid?'), { topic: 'UNPAID' });
  assert.equal(formRequest('Send INV-0004 to Mary'), null);
  const untouched = { from() { throw new Error('nothing is read'); } }, person = { organizationId: 'o', actorId: 'a', permissions: ['sales.read'], operatingContext: { capabilities: ['SALES'] } };
  assert.match((await businessAnswer(untouched, person, { topic: 'TAX' })).summary, /can’t be sent from here yet/);
  assert.match((await businessAnswer(untouched, person, { topic: 'SUPPLIER_BILLS' })).summary, /Your role doesn’t include supplier bills/);
});

test('the greeting never says all is well above a list that says otherwise', () => {
  const base = { roleMode: 'OWNER_OPERATOR', businessModels: [], outOfCreditCount: 0, awaitingDepositCount: 0, activePaygoCount: 0, openSituationsCount: 0, openWorkCount: 0, customerCount: 3, enabledCapabilityCount: 4, hour: 9 };
  assert.match(buildMorningBriefSummary({ ...base, needsYouCount: 0 }).headline, /caught up/); assert.match(buildMorningBriefSummary({ ...base, needsYouCount: 2 }).headline, /^2 things need you/);
  assert.match(buildMorningBriefSummary({ ...base, needsYouCount: 1 }).headline, /^1 thing needs you/); assert.doesNotMatch(buildMorningBriefSummary({ ...base, needsYouCount: null }).headline, /caught up/);
});

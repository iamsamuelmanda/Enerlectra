import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { listTeamResponsibilities } from '../server/src/services/commerceResponsibilities.ts';
import { listProjectResponsibilities } from '../server/src/services/projectResponsibilities.ts';
import { businessAnswer, businessQuestion } from '../server/src/services/ellieBusinessAnswers.ts';
import { formReply, formRequest } from '../server/src/services/ellieFormRequests.ts';
import { quantityToOrder } from '../server/src/services/soldGoods.ts';

const NOW = new Date('2026-12-30T09:00:00Z'), org = 'org', at = '2026-12-29T08:00:00Z', id = () => crypto.randomUUID();
const trade = ['sales.read', 'sales.write', 'stock.read', 'stock.write', 'purchasing.read', 'purchasing.write'];
const works = ['site.read', 'work.read', 'work.execute', 'work.assign', 'organization.manage', 'stock.read', 'sales.read'];
const areas = ['SALES', 'STOCK', 'INSTALLATION', 'COMMISSIONING', 'MAINTENANCE'];
const who = (permissions, actorId = 'me', capabilities = areas) => ({ organizationId: org, actorId, permissions, operatingContext: { capabilities } });
function database(tables, broken = []) {
  return { from(table) {
    const filters = []; let bound = Infinity;
    const q = { select: () => q, order: () => q, limit(n) { bound = n; return q; }, eq(k, v) { filters.push(r => r[k] === v); return q; }, in(k, v) { filters.push(r => v.includes(r[k])); return q; },
      ilike(k, v) { filters.push(r => String(r[k]).toLowerCase().includes(v.replaceAll('%', '').toLowerCase())); return q; }, gt(k, v) { filters.push(r => r[k] > v); return q; }, gte(k, v) { filters.push(r => r[k] >= v); return q; }, lt(k, v) { filters.push(r => r[k] < v); return q; }, lte(k, v) { filters.push(r => r[k] <= v); return q; },
      then: (resolve, reject) => Promise.resolve(broken.includes(table) ? { data: null, error: { message: 'down' } } : { data: (tables[table] ?? []).map(r => ({ organization_id: org, ...r })).filter(r => filters.every(f => f(r))).slice(0, bound), error: null }).then(resolve, reject) };
    return q;
  } };
}
const said = async (list, tables, person) => (await list(database(tables), person, NOW)).flatMap(group => group.items).sort((a, b) => a.rank - b.rank).map(item => item.title + ' — ' + item.nextStep);

function shop({ held = 1, sold = 3, reorder = 0, orders = [], lines = [] } = {}) {
  const battery = { id: id(), name: '10 kWh battery', sku: 'B10', unit: 'unit', status: 'ACTIVE', reorder_level: reorder, unit_cost: 5, currency: 'ZMW', updated_at: at }, invoice = { id: id(), invoice_number: 'INV-1', status: 'ISSUED', quote_id: null, updated_at: at };
  return { battery, tables: { stock_products: [battery], stock_levels: [{ product_id: battery.id, quantity: held }], invoices: [invoice], purchase_orders: orders, purchase_order_lines: lines.map(line => ({ product_id: battery.id, quantity_received: 0, unit_cost: 5, ...line })),
    sales_document_lines: [{ document_kind: 'INVOICE', document_id: invoice.id, product_id: battery.id, quantity: sold, quantity_delivered: 0, quantity_credited: 0 }] } };
}

test('selling more than is on the shelf is noticed even when no reorder level was ever set', async () => {
  assert.deepEqual(await said(listTeamResponsibilities, shop().tables, who(trade)), ['Not enough 10 kWh battery for what is sold — 2 short. Order more from a supplier.', 'Invoice INV-1 has goods to hand over — Hand the goods over so stock is right.']);
  assert.deepEqual(await said(listTeamResponsibilities, shop({ held: 0 }).tables, who(trade)), ['Not enough 10 kWh battery for what is sold — 3 short. Order more from a supplier.'], 'nobody is told to hand over goods that are not there');
  assert.deepEqual(await said(listTeamResponsibilities, shop({ held: 3 }).tables, who(trade)), ['Invoice INV-1 has goods to hand over — Hand the goods over so stock is right.']);
});

test('an order on its way counts only for what it covers', async () => {
  const order = { id: 'po', po_number: 'PO-1', status: 'ORDERED', supplier_party_id: 's', currency: 'ZMW', expected_on: null };
  const enough = shop({ held: 0, orders: [order], lines: [{ purchase_order_id: 'po', quantity_ordered: 3 }] }), some = shop({ held: 0, orders: [order], lines: [{ purchase_order_id: 'po', quantity_ordered: 1 }] });
  assert.deepEqual(await said(listTeamResponsibilities, enough.tables, who(trade)), []);
  assert.match((await said(listTeamResponsibilities, some.tables, who(trade)))[0], /2 short/);
  const ask = tables => formReply(database(tables), who(trade), formRequest('Order more batteries'), NOW);
  assert.match((await ask(enough.tables)).inference.summary, /already on PO-1/);
  assert.match((await ask(some.tables)).inference.summary, /An order for 2 × 10 kWh battery/);
});

test('the prepared order delivers what is sold and clears the reorder level', async () => {
  assert.deepEqual([quantityToOrder(0, 1, 3), quantityToOrder(2, 0, 2), quantityToOrder(2, 9, 0), quantityToOrder(1.5, 0.1, 0.2)], [2, 6, 1, 4]);
  const { inference } = await formReply(database(shop({ reorder: 2 }).tables), who(trade), formRequest('Order more batteries'), NOW);
  assert.equal(inference.summary, 'An order for 6 × 10 kWh battery is ready to check.'); assert.match(inference.rationale, /1 is left, and 3 are sold but not handed over/);
});

test('someone who may not see sales is never told what was sold', async () => {
  const buyer = who(trade.filter(permission => !permission.startsWith('sales'))), { tables } = shop();
  assert.deepEqual(await said(listTeamResponsibilities, tables, buyer), []);
  const order = await formReply(database(tables), buyer, formRequest('Order more batteries'), NOW), stock = await businessAnswer(database(tables), buyer, businessQuestion('How many batteries do we have?'), NOW);
  assert.doesNotMatch(JSON.stringify([order, stock]), /sold|short/);
  assert.match((await businessAnswer(database(tables), who(trade), businessQuestion('What needs restocking?'), NOW)).rationale, /3 sold and not handed over/);
});

test('a refund stays on Home until it is recorded', async () => {
  const tables = refund => ({ invoices: [{ id: 'i', invoice_number: 'INV-1', status: 'ISSUED', updated_at: at }], credit_notes: [{ id: 'c', invoice_id: 'i', refund_status: refund, created_at: at }] });
  assert.deepEqual(await said(listTeamResponsibilities, tables('DUE'), who(trade)), ['A refund is due on invoice INV-1 — Pay the customer back, then record the reference.']);
  assert.deepEqual(await said(listTeamResponsibilities, tables('REFUNDED'), who(trade)), []);
});

const job = (status, extra = {}) => ({ id: 'job', title: 'Mary’s house', status, owner_id: null, updated_at: at, due_at: null, site_id: 'site', ...extra });
const fitting = (held, extra = {}) => ({ installation_orders: [job('OPEN')], native_quote_installation_handoffs: [{ installation_id: 'job', quote_id: 'q' }], quote_installation_deliveries: [], stock_levels: [{ product_id: 'p', quantity: held }], sales_document_lines: [{ document_kind: 'QUOTE', document_id: 'q', product_id: 'p', quantity: 2 }], ...extra });

test('an installation says whether its equipment is here, fitted or finished', async () => {
  const step = async tables => (await said(listProjectResponsibilities, tables, who(works)))[0].split(' — ')[1];
  assert.equal(await step(fitting(1)), 'Not all the equipment is in stock yet. Agree a date once it arrives.');
  assert.equal(await step(fitting(2)), 'The equipment is in stock. Fit it and record the serial numbers.');
  assert.match(await step(fitting(0, { quote_installation_deliveries: [{ installation_id: 'job' }] })), /^The equipment is fitted/);
  assert.equal(await step({ installation_orders: [job('OPEN')] }), 'Plan the installation and agree a date.');
  assert.equal(await step({ installation_orders: [job('IN_PROGRESS', { steps: [{ status: 'COMPLETED' }] })] }), 'Every step is done. Record the handover.');
  assert.match(await step({ installation_orders: [job('IN_PROGRESS', { steps: [{ status: 'OPEN' }] })] }), /^Finish the installation steps/);
  const done = { installation_orders: [job('INSTALLED')] };
  assert.equal(await step(done), 'Installed. Start the safety checks.');
  assert.deepEqual(await said(listProjectResponsibilities, { ...done, commissioning_runs: [{ id: 'r', installation_order_id: 'job', status: 'ACCEPTED' }] }, who(works)), []);
});

test('safety checks: a failure asks for a fix and a retest, and only someone who may sign off is asked to', async () => {
  const run = (status, extra) => ({ commissioning_runs: [{ ...job(status), id: 'run', installation_order_id: 'job' }], ...extra });
  assert.match((await said(listProjectResponsibilities, run('FAILED'), who(works)))[0], /A safety check failed\. Fix the problem, then test again\./);
  assert.match((await said(listProjectResponsibilities, run('PASSED'), who(works)))[0], /Review the results and sign off/);
  assert.match((await said(listProjectResponsibilities, run('PASSED', { commissioning_test_results: [{ commissioning_run_id: 'run', performed_by: 'me' }] }), who(works)))[0], /someone else signs off/);
  assert.deepEqual(await said(listProjectResponsibilities, run('PASSED'), who(works.filter(permission => permission !== 'organization.manage'))), []);
});

test('a technician sees only what was given to them, and servicing stops asking once a job is booked', async () => {
  const technician = who(['site.read', 'work.read', 'work.execute']);
  assert.deepEqual(await said(listProjectResponsibilities, { installation_orders: [job('OPEN')] }, technician), []);
  assert.equal((await said(listProjectResponsibilities, { installation_orders: [job('OPEN', { owner_id: 'me' })] }, technician)).length, 1);
  assert.deepEqual(await said(listProjectResponsibilities, { installation_orders: [job('OPEN', { owner_id: 'someone' })] }, who(works)), []);
  const plan = { maintenance_plans: [job('ACTIVE', { due_at: '2026-12-29T00:00:00+00:00' })] };
  assert.match((await said(listProjectResponsibilities, plan, who(works)))[0], /Servicing is overdue/);
  assert.deepEqual(await said(listProjectResponsibilities, { ...plan, maintenance_work_occurrences: [{ maintenance_plan_id: 'job', scheduled_for: '2026-12-29T00:00:00.000Z' }] }, who(works)), []);
  assert.deepEqual(await said(listProjectResponsibilities, plan, who([])), []);
  await assert.rejects(listProjectResponsibilities(database(plan, ['maintenance_plans']), who(works), NOW), 'a failed read is never reported as nothing waiting');
});

test('Home shows every kind of work the server reports, so nothing found is silently dropped', async () => {
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
  const [native, projects, commerce, needs, home] = await Promise.all(['server/src/services/nativeResponsibilities.ts', 'server/src/services/projectResponsibilities.ts', 'server/src/services/commerceResponsibilities.ts', 'client/src/components/HomeNeedsAttention.tsx', 'client/src/components/HomeExperience.tsx'].map(read));
  const known = needs.slice(needs.indexOf('responsibilityWritePermissions'), needs.indexOf('export const canFinishResponsibility')), extra = home.slice(home.indexOf('const assignmentCapabilities'), home.indexOf('const otherAttentionAreas'));
  const areas = new Set([...(native + projects + commerce).matchAll(/(?:key|capability): '([A-Z_]+)'/g)].map(match => match[1]).concat('INSTALLATION', 'COMMISSIONING', 'MAINTENANCE'));
  assert.ok(areas.size >= 12, [...areas].join());
  for (const area of areas) assert.ok(known.includes(area + ': ') || extra.includes("'" + area + "'"), area + ' is reported but Home would hide it');
});

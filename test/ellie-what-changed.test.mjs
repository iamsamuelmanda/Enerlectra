import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { changeCounts, changesQuestion, changesReply, changesRequest, homeChanges, loadChanges } from '../server/src/services/ellieChanges.ts';
import { wholeReply } from '../server/src/services/ellieWholeBusiness.ts';
import { lastLooked, rememberLooking } from '../client/src/lib/last-looked.ts';

// Saturday 2 January 2027, 10:00 in Zambia.
const NOW = new Date('2027-01-02T08:00:00Z'), org = crypto.randomUUID(), other = crypto.randomUUID(), me = crypto.randomUUID(), grace = crypto.randomUUID(), id = () => crypto.randomUUID();
const everything = ['organization.read', 'work.assign', 'work.execute', 'work.read', 'sales.read', 'sales.write', 'payments.manage', 'customer.read', 'site.read', 'asset.read', 'situation.read', 'communication.read', 'communication.send', 'paygo.read', 'stock.read', 'purchasing.read'];
const areas = ['CUSTOMER_MANAGEMENT', 'SALES', 'STOCK', 'WARRANTY', 'MONITORING', 'CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'COLLECTIONS', 'PAYGO'];
const person = (permissions = everything, capabilities = areas) => ({ organizationId: org, actorId: me, permissions, operatingContext: { capabilities } });
function database(tables, broken = []) {
  return { from(table) {
    const filters = []; let bound = Infinity, sort = null;
    const q = new Proxy({}, { get: (_, name) => name === 'then' ? (resolve, reject) => { let data = (tables[table] ?? []).filter(row => filters.every(f => f(row))); if (sort) data = [...data].sort((a, b) => (a[sort.k] < b[sort.k] ? -1 : 1) * (sort.up ? 1 : -1)); return Promise.resolve(broken.includes(table) ? { data: null, error: { message: 'down' } } : { data: data.slice(0, bound), error: null }).then(resolve, reject); }
      : (k, v, w) => { const has = r => r[k] !== null && r[k] !== undefined; if (name === 'eq') filters.push(r => r[k] === v); if (name === 'in') filters.push(r => v.includes(r[k])); if (name === 'lt') filters.push(r => has(r) && Date.parse(r[k]) < Date.parse(v)); if (name === 'gte') filters.push(r => has(r) && Date.parse(r[k]) >= Date.parse(v));
        if (name === 'not' && v === 'in') filters.push(r => !w.slice(1, -1).split(',').includes(r[k])); if (name === 'is') filters.push(r => (r[k] ?? null) === v);
        if (name === 'ilike') { const match = new RegExp('^' + v.replaceAll('%', '.*') + '$', 'i'); filters.push(r => has(r) && match.test(r[k])); } if (name === 'order') sort ??= { k, up: v?.ascending !== false }; if (name === 'limit') bound = k; return q; } });
    return q;
  } };
}
const mine = extra => ({ id: id(), organization_id: org, updated_at: '2027-01-01T08:00:00Z', ...extra });
const event = (area, record, was, status, at, extra = {}) => mine({ capability_key: area, record_id: record, event_type: was ? 'UPDATED' : 'CREATED', actor_id: grace, occurred_at: at, was, status, title: 'Job', customer_id: null, site_id: null, asset_id: null,
  assigned_was: null, assigned_to: null, owner_was: null, owner_id: null, start_was: null, starts: null, cleared_was: null, cleared: null, from_alert: null, from_case: null, ...extra });
function business() {
  const mary = mine({ name: 'Mary Phiri', created_at: '2026-10-01T08:00:00Z' }), site = mine({ name: 'Mary house', customer_id: mary.id }), product = mine({ name: '5 kW inverter' });
  const debt = mine({ customer_id: mary.id, description: null, status: 'PARTIALLY_PAID', amount_due: 900, amount_allocated: 200, currency: 'ZMW', due_at: '2027-01-01T00:00:00Z' });
  const invoice = mine({ customer_id: mary.id, invoice_number: 'INV-0001', status: 'ISSUED', quote_id: null, collection_obligation_id: debt.id, due_date: '2027-01-01', total: 900, currency: 'ZMW', created_at: '2026-12-01T08:00:00Z' });
  const kase = mine({ title: 'No power at night', status: 'OPEN', customer_id: mary.id, site_id: site.id, asset_id: null });
  return { mary, site, product, debt, invoice, kase, tables: { customers: [mary], sites: [site], assets: [], actors: [{ id: me, display_name: 'Saint' }, { id: grace, display_name: 'Grace' }], stock_products: [product], collection_obligations: [debt], invoices: [invoice], customer_support_cases: [kase],
    capability_operation_events: [], collection_allocations: [mine({ amount: 200, currency: 'ZMW', obligation_id: debt.id, created_at: '2027-01-01T14:00:00Z', reversed_at: null })], stock_movements: [], quotes: [], credit_notes: [], paygo_accounts: [], field_service_orders: [], ellie_conversation_messages: [] } };
}
const since = new Date('2027-01-01T12:00:00Z'), texts = async (b, who = person(), broken) => (await loadChanges(database(b.tables, broken), who, { since }, NOW)).entries.map(row => row.kind + ' ' + row.text);

test('what changed is understood however it is put, and the time is never guessed', () => {
  const from = question => { const asked = changesRequest(question, NOW); return asked && (typeof asked.period === 'string' ? asked.period : asked.period.since.toISOString()); };
  for (const [question, at] of Object.entries({ 'What changed today?': '2027-01-01T22:00:00.000Z', 'Ellie, what’s new since yesterday?': '2026-12-31T22:00:00.000Z', 'What happened overnight?': '2027-01-01T16:00:00.000Z', 'What has changed this week?': '2026-12-27T22:00:00.000Z',
    'What changed in the last 3 days?': '2026-12-30T08:00:00.000Z', 'What did I miss since Monday?': '2026-12-27T22:00:00.000Z', 'What changed since 28 December?': '2026-12-27T22:00:00.000Z', 'What changed since 1 Jan at 16:40?': '2027-01-01T14:40:00.000Z', 'Catch me up': 'LAST_LOOKED', 'What changed?': 'LAST_LOOKED',
    'What changed while I was away?': 'LAST_LOOKED', 'What changed since the last board meeting?': 'UNCLEAR', 'What changed since 31 February?': 'UNCLEAR' })) assert.equal(from(question), at, question);
  assert.deepEqual(changesRequest('What happened yesterday?', NOW).period, { since: new Date('2026-12-31T22:00:00Z'), until: new Date('2027-01-01T22:00:00Z'), label: 'Yesterday' });
  assert.equal(changesRequest('What changed in stock since yesterday?', NOW).about, 'stock'); assert.equal(changesRequest('What changed for Mary Phiri this week?', NOW).about, 'Mary Phiri'); assert.equal(changesRequest('What changed in the business today?', NOW).about, null);
  for (const question of ['What is new in stock?', 'What needs my attention today?', 'What is happening with Mary Phiri?', 'Why did the price change?', 'What changed the reading on the inverter at the clinic so badly?', 'Who owes us money?']) assert.ok(changesRequest(question, NOW) === null || changesRequest(question, NOW).about, question);
  assert.equal(from(changesQuestion(new Date('2027-01-01T14:40:00Z'), NOW)), '2027-01-01T14:40:00.000Z', 'the question Home asks is understood to the minute');
});

test('each kind of change is told once, as it ended, with who did it', async () => {
  const b = business(), E = b.tables.capability_operation_events, [c, v, w, r, n] = Array.from({ length: 5 }, id), at = hour => '2027-01-01T' + hour + ':00:00Z';
  E.push(event('CUSTOMER_SUPPORT', c, null, 'OPEN', at('13'), { title: 'No power at night', customer_id: b.mary.id }),
    event('FIELD_SERVICE', v, 'DISPATCHED', 'ACCEPTED', at('13'), { title: 'Check inverter', site_id: b.site.id }), event('FIELD_SERVICE', v, 'ACCEPTED', 'COMPLETED', at('15'), { title: 'Check inverter', site_id: b.site.id }),
    event('WARRANTY', w, 'UNDER_REVIEW', 'REJECTED', at('14'), { title: 'Battery claim', customer_id: b.mary.id }),
    event('CUSTOMER_SUPPORT', r, 'OPEN', 'RESOLVED', at('13'), { title: 'Flickering' }), event('CUSTOMER_SUPPORT', r, 'RESOLVED', 'OPEN', at('14'), { title: 'Flickering' }),
    // Saved again with nothing different, before the time asked about, and another business: none of these are news.
    event('CUSTOMER_SUPPORT', n, 'OPEN', 'OPEN', at('13'), { title: 'Unchanged' }), event('CUSTOMER_SUPPORT', id(), null, 'OPEN', at('09'), { title: 'Too early' }), { ...event('CUSTOMER_SUPPORT', id(), null, 'OPEN', at('13'), { title: 'Not ours' }), organization_id: other });
  b.tables.stock_movements.push(...[2, 3].map(quantity => mine({ product_id: b.product.id, movement_type: 'RECEIVE', quantity, created_at: at('13') })));
  b.tables.quotes.push(mine({ quote_number: 'Q-0003', customer_id: b.mary.id, total: 9000, currency: 'ZMW', status: 'ACCEPTED', sent_at: '2026-12-20T00:00:00Z', accepted_at: at('14'), updated_at: at('14') }));
  const told = await texts(b);
  assert.deepEqual(told, ['PROBLEM INV-0001 for Mary Phiri became overdue, ZMW 700.', 'PROBLEM The support case “Flickering” was closed, then opened again, by Grace.', 'PROBLEM “Battery claim” for Mary Phiri: Refused. Recorded by Grace.',
    'PROBLEM New support case “No power at night” for Mary Phiri.', 'MONEY ZMW 200 from Mary Phiri for INV-0001.', 'DONE The visit “Check inverter” for Mary Phiri was finished, by Grace.', 'SALE Q-0003 for Mary Phiri was accepted, ZMW 9,000.', 'STOCK 5 × 5 kW inverter arrived.']);
});

test('one fault that became an alert, a case and a claim is one problem, and one finish', async () => {
  const b = business(), E = b.tables.capability_operation_events, [alert, kase, claim] = [id(), id(), id()], about = { customer_id: b.mary.id }, at = hour => '2027-01-01T' + hour + ':00:00Z';
  b.tables.collection_obligations = []; b.tables.invoices = []; b.tables.collection_allocations = [];
  E.push(event('MONITORING', alert, null, 'OPEN', at('13'), { title: 'Not charging', from_case: kase, ...about }), event('CUSTOMER_SUPPORT', kase, null, 'OPEN', at('14'), { title: 'Fault: Not charging', from_alert: alert, ...about }), event('WARRANTY', claim, null, 'DRAFT', at('15'), { title: 'Claim: Not charging', from_case: kase, ...about }));
  assert.deepEqual(await texts(b), ['PROBLEM New warranty claim “Claim: Not charging” for Mary Phiri.']);
  E.push(event('MONITORING', alert, 'OPEN', 'RESOLVED', at('17'), { title: 'Not charging', ...about }));
  assert.equal((await texts(b)).length, 2, 'the alert closing is news while the claim is still open');
});

test('things that change because time passed are noticed, and money taken back is a problem', async () => {
  const b = business();
  b.tables.paygo_accounts.push(mine({ account_number: 'PG-0001', customer_id: b.mary.id, status: 'ACTIVE', paid_until: '2027-01-01T20:00:00Z', last_payment_at: null }));
  b.tables.field_service_orders.push(mine({ title: 'Fit battery', customer_id: b.mary.id, site_id: null, status: 'DISPATCHED', scheduled_start: '2027-01-01T13:00:00Z', scheduled_end: '2027-01-01T15:00:00Z' }));
  b.tables.collection_allocations[0].reversed_at = '2027-01-01T16:00:00Z';
  const told = await texts(b);
  assert.ok(told.includes('PROBLEM PAYGo account PG-0001 for Mary Phiri ran out of credit.')); assert.ok(told.includes('PROBLEM The time for “Fit battery” for Mary Phiri passed and nobody recorded arriving.'));
  assert.ok(told.includes('PROBLEM A payment of ZMW 200 from Mary Phiri for INV-0001 was reversed, so it is owed again.')); assert.ok(!told.some(text => text.startsWith('MONEY')));
});

test('nobody hears about an area their role cannot open, and an area that failed is named', async () => {
  const b = business(); b.tables.capability_operation_events.push(event('CUSTOMER_SUPPORT', id(), null, 'OPEN', '2027-01-01T13:00:00Z'), event('FIELD_SERVICE', id(), 'OPEN', 'COMPLETED', '2027-01-01T13:00:00Z', { title: 'Hers', assigned_to: grace }), event('FIELD_SERVICE', id(), 'OPEN', 'COMPLETED', '2027-01-01T13:00:00Z', { title: 'Mine', assigned_to: me }));
  const technician = await texts(b, person(['organization.read', 'site.read', 'work.read', 'work.execute', 'customer.read', 'stock.read', 'sales.read', 'payments.manage']));
  assert.equal(technician.length, 1); assert.match(technician[0], /Mine/);
  assert.ok(!(await texts(b, person(everything.filter(permission => permission !== 'payments.manage' && permission !== 'sales.read')))).some(text => /ZMW|INV-/.test(text)));
  assert.doesNotMatch((await texts(b, person(everything.filter(permission => permission !== 'customer.read')))).join(), /Mary/);
  const reply = (await changesReply(database(b.tables, ['stock_movements', 'collection_allocations']), person(), changesRequest('What changed since yesterday?', NOW), NOW)).inference;
  assert.match(reply.rationale, /I couldn’t check Payments and Stock just now, so there may be more\./);
  const silent = (await changesReply(database({ customers: [] }, ['capability_operation_events']), person(), changesRequest('What changed today?', NOW), NOW)).inference;
  assert.equal(silent.summary, 'Today: I found no changes.', 'never “nothing changed” when something was not read'); assert.match(silent.rationale, /couldn’t check Work areas/);
});

test('the answer says from when, what it means for the people affected, and what to do next', async () => {
  const b = business(), ask = question => changesReply(database(b.tables), person(), changesRequest(question, NOW), NOW);
  b.tables.ellie_conversation_messages.push(mine({ actor_id: me, role: 'USER', created_at: '2027-01-01T12:00:00Z' }), mine({ actor_id: me, role: 'USER', created_at: '2027-01-02T07:55:00Z' }), mine({ actor_id: grace, role: 'USER', created_at: '2027-01-02T07:00:00Z' }));
  b.tables.capability_operation_events.push(event('CUSTOMER_SUPPORT', b.kase.id, null, 'OPEN', '2027-01-01T13:00:00Z', { title: b.kase.title, customer_id: b.mary.id }));
  const reply = await ask('What changed since I last looked?');
  assert.equal(reply.inference.summary, 'Since you last asked me something, yesterday at 14:00: 2 problems came up and 1 payment came in.');
  assert.match(reply.inference.rationale, /What to do next\n- Mary Phiri: “No power at night” has no visit booked\./); assert.ok(reply.openTools.length >= 1);
  b.tables.ellie_conversation_messages.length = 0; assert.match((await ask('What did I miss?')).inference.rationale, /We haven’t spoken before, so I looked from yesterday morning\./);
  assert.match((await ask('What changed in customer support today?')).inference.summary, /^Today: nothing has changed in customer support\.$/);
  assert.match((await ask('What changed for Mary Phiri since yesterday?')).inference.summary, /^Since yesterday morning for Mary Phiri: /);
  assert.match((await ask('What changed for Kelvin Banda today?')).inference.summary, /didn’t find a work area or customer/);
  assert.equal((await ask('What changed since the last board meeting?')).inference.summary, 'Since when?');
  assert.match((await ask('What changed since 1 June?')).inference.rationale, /I can look back 31 days\./);
});

test('what keeps happening with the people affected is said as a fact, and stops once a person says it is wrong', async () => {
  const b = business(), unit = mine({ customer_id: b.mary.id, site_id: b.site.id, asset_type: 'INVERTER', manufacturer: 'Deye', model: '5K', serial_number: 'A1', status: 'ACTIVE' }); b.tables.assets.push(unit);
  const pattern = (scope_key, statement, extra = {}) => mine({ source: 'OPERATIONAL_LEARNING', status: 'ACTIVE', scope_key, statement, occurrence_count: 3, human_verdict: null, valid_until: '2027-02-01T00:00:00Z', ...extra });
  const late = pattern('pays-late:' + b.mary.id, 'Mary Phiri usually pays late: 3 of the last 4 paid amounts arrived after the due date, on average 9 days late.', { occurrence_count: 2 });
  b.tables.intelligence_memories = [late, pattern('asset-faults:' + unit.id, 'Counted 5.', { occurrence_count: 5, evidence_refs: [...['a1', 'a2', 'a3'].map(ref => ({ type: 'monitoring_alert', id: ref })), { type: 'support_case', id: 'c1' }, { type: 'warranty_claim', id: 'w1' }, { type: 'asset', id: unit.id }] }),
    pattern('failed-visits:' + b.site.id, 'Out of date.', { valid_until: '2026-12-31T00:00:00Z' }), pattern('pays-late:' + id(), 'Somebody else.'), { ...late, id: id(), organization_id: other, statement: 'Another business.' }];
  b.tables.customer_support_cases.push(mine({ id: 'c1', alert: 'a1', title: 'From the alert', status: 'RESOLVED', customer_id: b.mary.id })); b.tables.warranty_claims = [mine({ id: 'w1', kase: 'c1', title: 'From the case', status: 'RESOLVED', customer_id: b.mary.id })];
  const learner = [...everything, 'recommendation.read'], ask = async (who, question = 'What changed since yesterday?') => (await changesReply(database(b.tables), who, changesRequest(question, NOW), NOW)).inference.rationale;
  assert.match(await ask(person(learner)), /Worth knowing\n- Deye 5K \(A1\) has had 3 separate faults in the last 90 days\. Find the cause before repairing it again\.\n- Mary Phiri usually pays late: [^\n]+$/);
  assert.match((await wholeReply(database(b.tables), person(learner), { job: 'STORY', about: 'Mary Phiri' }, NOW)).inference.rationale, /Worth knowing\n- Deye 5K/);
  assert.doesNotMatch(await ask(person(learner.filter(permission => permission !== 'payments.manage'))), /pays late/); assert.doesNotMatch(await ask(person()), /Worth knowing/);
  b.tables.customer_support_cases.at(-1).alert = null; assert.match(await ask(person(learner)), /4 separate faults/);
  late.human_verdict = 'REJECTED'; assert.doesNotMatch(await ask(person(learner)), /pays late/);

  // A repair that did not last is said with what to do about it, and only to someone who may see equipment alerts.
  b.tables.intelligence_memories = [pattern('repair-returned:' + unit.id, 'Deye 5K (A1) had a new problem 6 days after a finished repair visit.', { occurrence_count: 1 })];
  assert.match(await ask(person(learner)), /6 days after a finished repair visit\. Find the cause before closing the next one\./);
  assert.doesNotMatch(await ask(person(learner.filter(permission => permission !== 'situation.read'))), /finished repair visit/);
});

test('Home carries counts only, for the same time as the question it asks', async () => {
  const b = business(), home = await homeChanges(database(b.tables), person(), '2027-01-01T12:00:40.123Z', NOW);
  assert.deepEqual(home, { since: 'yesterday at 14:00', counts: ['1 problem came up', '1 payment came in'], question: 'What changed since 1 Jan at 14:00?' });
  assert.doesNotMatch(JSON.stringify(home), /Mary|ZMW|INV-/);
  const answered = await changesReply(database(b.tables), person(), changesRequest(home.question, NOW), NOW);
  assert.ok(answered.inference.summary.includes(home.counts.join(' and ')));
  for (const wrong of ['', 'yesterday', '2027-01-05T00:00:00Z', '2026-01-01T00:00:00Z', ['2027-01-01T12:00:00Z'], undefined]) assert.equal(await homeChanges(database(b.tables), person(), wrong, NOW), null);
  assert.equal(await homeChanges(database({}), person(), '2027-01-01T12:00:00Z', NOW), null); assert.deepEqual(changeCounts([]), []);
});

test('the last visit is remembered per person and workspace, and moving around is still one visit', () => {
  const saved = new Map(), store = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) }, at = time => Date.parse('2027-01-01T' + time + ':00Z'), look = (time, who = 'me') => { const since = lastLooked('org', who, at(time), store); rememberLooking('org', who, at(time), store); return since; };
  assert.equal(look('08:00'), null); assert.equal(look('08:10'), null);
  assert.equal(look('12:00'), '2027-01-01T08:10:00.000Z'); assert.equal(look('12:05'), '2027-01-01T08:10:00.000Z', 'opening a record and coming back keeps the line');
  assert.equal(look('12:06', 'someone else'), null); assert.equal(lastLooked('other org', 'me', at('12:06'), store), null);
  saved.set('enerlectra:last-looked:org:me', 'broken'); assert.equal(look('13:00'), null);
  assert.equal(lastLooked('org', 'me', at('13:00'), { getItem() { throw Error('blocked'); } }), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { moneyFacts, moneyReply, moneyRequest } from '../server/src/services/ellieMoneyAnswers.ts';
import { formRequest } from '../server/src/services/ellieFormRequests.ts';
import { businessQuestion } from '../server/src/services/ellieBusinessAnswers.ts';
import { ELLIE_TOOLS_RULE } from '../server/src/services/ellieToolContext.ts';

const NOW = new Date('2027-01-02T01:00:00Z'), org = crypto.randomUUID(), id = () => crypto.randomUUID();
const everything = ['sales.read', 'sales.write', 'payments.manage', 'customer.read', 'communication.send', 'paygo.read'], areas = ['SALES', 'COLLECTIONS', 'PAYMENT_RECONCILIATION'];
const person = (permissions = everything, capabilities = areas) => ({ organizationId: org, actorId: id(), permissions, operatingContext: { capabilities } });
const like = pattern => new RegExp('^' + [...pattern].map(c => c === '%' ? '[\\s\\S]*' : c === '_' ? '[\\s\\S]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$', 'i');
function database(tables, broken = []) {
  const read = [];
  return { read, from(table) {
    read.push(table);
    const filters = []; let bound = Infinity;
    const q = { select: () => q, order: () => q, limit(n) { bound = n; return q; }, eq(k, v) { filters.push(r => r[k] === v); return q; }, is(k, v) { filters.push(r => (r[k] ?? null) === v); return q; },
      in(k, v) { filters.push(r => v.includes(r[k])); return q; }, ilike(k, v) { const match = like(v); filters.push(r => r[k] != null && match.test(r[k])); return q; },
      then(resolve, reject) { return Promise.resolve(broken.includes(table) ? { data: null, error: { message: 'down' } } : { data: (tables[table] ?? []).filter(r => filters.every(f => f(r))).slice(0, bound), error: null }).then(resolve, reject); } };
    return q;
  } };
}
const mine = extra => ({ id: id(), organization_id: org, ...extra });
// The live case Ellie got wrong: 12,180 invoiced, 12,000 and 50 taken off under one reference typed two ways, 130 still owed.
function business() {
  const mary = mine({ name: 'Mary Phiri' }), chanda = mine({ name: 'Chanda Mulenga' });
  const owed = mine({ customer_id: mary.id, status: 'PARTIALLY_PAID', amount_due: 12180, amount_allocated: 12050, currency: 'ZMW', due_at: '2027-01-15T00:00:00Z' });
  const invoice = mine({ customer_id: mary.id, invoice_number: 'INV-0004', status: 'ISSUED', collection_obligation_id: owed.id, due_date: '2027-01-15' });
  const paid = (payment_reference, amount) => mine({ obligation_id: owed.id, payment_reference, amount, currency: 'ZMW', confirmed_at: '2027-01-01T10:00:00Z', reversed_at: null });
  const first = paid('TL-MM-1', 12000), second = paid('tl-mm-1', 50);
  const check = (allocation, provider_transaction_reference, transaction_amount, status = 'MATCHED') => mine({ customer_id: mary.id, collection_obligation_id: owed.id, collection_allocation_id: allocation, provider_transaction_reference, transaction_amount, currency: 'ZMW', status, created_at: '2027-01-01T10:00:00Z' });
  const tables = { customers: [mary, chanda, { ...mary, id: id(), organization_id: id(), name: 'Mary Phiri' }], collection_obligations: [owed], invoices: [invoice], collection_allocations: [first, second],
    payment_reconciliation_cases: [check(first.id, 'TL-MM-1', 12000), check(second.id, 'tl-mm-1', 50)], paygo_payments: [], paygo_accounts: [] };
  return { mary, chanda, owed, invoice, check, tables };
}
const ask = (b, message, who = person(), broken) => { const request = moneyRequest(message); assert.ok(request, message); return moneyReply(database(b.tables, broken), who, request, NOW); };

test('questions about one customer’s money, a reference or a payment are understood however they are put', () => {
  for (const question of ['Does Mary Phiri still owe us anything?', 'How much does Mary Phiri owe?', 'Ellie, what is Mary Phiri’s balance?', 'What\'s the balance for Mary Phiri', 'Has Mary Phiri paid?', 'Is Mary Phiri paid up?'])
    assert.deepEqual(moneyRequest(question), { job: 'OWES', about: 'Mary Phiri', ...(/^(?:Has|Is) /.test(question) ? { paid: true } : {}) }, question);
  assert.deepEqual(moneyRequest('Is INV-0004 paid?'), { job: 'OWES', about: 'INV-0004', paid: true });
  for (const question of ['Is the payment reference TL-MM-1 recorded twice on any invoice?', 'Is reference TL-MM-1 already used?', 'Have we recorded reference TL-MM-1?', 'Look up payment reference TL-MM-1', 'Has reference TL-MM-1 been used before?'])
    assert.deepEqual(moneyRequest(question), { job: 'REFERENCE', reference: 'TL-MM-1' }, question);
  for (const question of ['Are there any duplicate payments?', 'Has any payment been recorded twice?', 'Find duplicate payments']) assert.deepEqual(moneyRequest(question), { job: 'DUPLICATES' }, question);
  const told = { job: 'RECORD', about: 'Mary Phiri', amount: 130, method: 'MOBILE_MONEY', provider: 'airtel', reference: 'TL-MM-2' };
  assert.deepEqual(moneyRequest('Mary Phiri paid 130 kwacha to our Airtel till today, reference TL-MM-2. How do I record it?'), told);
  assert.deepEqual(moneyRequest('Mary Phiri paid us K1,250.50 in cash'), { ...told, amount: 1250.5, method: 'CASH', provider: '', reference: '' });
  assert.deepEqual(moneyRequest('Record a mobile money payment for Mary Phiri'), { ...told, amount: null, provider: '', reference: '' });
  assert.deepEqual(moneyRequest('How do I record a payment from Mary Phiri?'), { ...told, amount: null, method: null, provider: '', reference: '' });
  assert.equal(moneyRequest('Record a payment')?.about, '');
});

test('other questions keep the answer they already had', () => {
  for (const other of ['Does she owe us anything?', 'Why has Mary not paid?', 'Who owes us money?', 'Which invoices are unpaid?', 'We paid 500 to the supplier', 'Has anyone paid?', 'Has the supplier been paid?', 'What needs my attention today?', 'Remind Mary to pay', 'Register a customer called Bupe Phiri', 'How much stock do we have?'])
    assert.equal(moneyRequest(other), null, other);
  assert.equal(businessQuestion('Who owes us money?')?.topic, 'UNPAID');
  assert.equal(formRequest('Remind Mary to pay')?.job, 'REMIND');
});

test('what a customer owes is exact, and never called nothing unless everything was read', async () => {
  const b = business(), owing = await ask(b, 'Does Mary Phiri still owe us anything?');
  assert.equal(owing.inference.summary, 'Yes, Mary Phiri owes ZMW 130.');
  assert.equal(owing.inference.rationale, '1. INV-0004: ZMW 130, due 15 Jan');
  assert.deepEqual(owing.openTools, [{ label: 'Open the reminder', to: '/workspace/capabilities/COLLECTIONS?recordId=' + b.owed.id + '&remind=1' }, { label: 'Open INV-0004', to: '/workspace/capabilities/SALES?invoiceId=' + b.invoice.id }]);
  assert.equal((await ask(b, 'Is INV-0004 paid?')).inference.summary, 'INV-0004 is not fully paid. ZMW 130 is still owed.');
  for (const question of ['Has Mary Phiri paid INV-0004?', 'Did Mary pay for invoice INV-0004?', 'Has she paid INV-0004 yet?']) assert.equal((await ask(b, question)).inference.summary, 'INV-0004 is not fully paid. ZMW 130 is still owed.', question);
  assert.equal((await ask(b, 'Has Chanda paid INV-0004?')).inference.summary, 'INV-0004 belongs to Mary Phiri, not Chanda.');
  assert.equal((await ask(b, 'Does Chanda owe us anything?')).inference.summary, 'Chanda Mulenga has no invoices, so nothing is owed.');
  assert.match((await ask(b, 'Does Mwansa owe us anything?')).inference.summary, /didn’t find a customer/);
  for (const table of ['collection_obligations', 'invoices', 'payment_reconciliation_cases', 'customers'])
    assert.equal((await ask(b, 'Does Mary Phiri owe us anything?', person(), [table])).inference.summary, 'I couldn’t check the payment records just now.', table);
  b.tables.customers.push(mine({ name: 'Mary Phiri Banda' }), mine({ name: 'Mary Zulu' }));
  assert.equal((await ask(b, 'Does Mary Phiri owe us anything?')).inference.summary, 'Yes, Mary Phiri owes ZMW 130.', 'the exact name wins');
  assert.match((await ask(b, 'Does Mary owe us anything?')).inference.rationale, /Which one do you mean\?$/);
  b.owed.status = 'PAID'; b.owed.amount_allocated = 12180;
  assert.equal((await ask(b, 'Does Mary Phiri owe us anything?')).inference.summary, 'Mary Phiri owes nothing. Every invoice is paid.');
});

test('money already noted is mentioned, so nobody chases a customer who has paid', async () => {
  const b = business(); b.tables.payment_reconciliation_cases.push(b.check(null, 'TL-MM-2', 130, 'OPEN'));
  const reply = await ask(b, 'Does Mary Phiri owe us anything?');
  assert.match(reply.inference.rationale, /noted but not taken off yet: ZMW 130 \(TL-MM-2\)/);
  assert.deepEqual(reply.openTools.map(tool => tool.label), ['Open INV-0004'], 'no reminder while her payment waits to be matched');
});

test('one reference recorded twice is found in any capitals or spacing, and one payment is never counted as two', async () => {
  const b = business();
  for (const question of ['Is the payment reference TL-MM-1 recorded twice on any invoice?', 'Is reference tl-mm -1 recorded twice?']) {
    const reply = await ask(b, question);
    assert.match(reply.inference.summary, /^Yes, tl-mm ?-1 is recorded twice\.$/i);
    assert.match(reply.inference.rationale, /INV-0004: ZMW 12,000, taken off the balance \(1 Jan\)\n2\. INV-0004: ZMW 50/);
  }
  assert.match((await ask(b, 'Are there any duplicate payments?')).inference.summary, /^1 reference is recorded more than once\.$/);
  b.tables.collection_allocations[1].reversed_at = '2027-01-01T12:00:00Z';
  assert.equal((await ask(b, 'Is reference TL-MM-1 recorded twice?')).inference.summary, 'TL-MM-1 is recorded once.', 'a reversed entry no longer counts');
  assert.match((await ask(b, 'Is reference TL-MM-11 recorded?')).inference.summary, /^No payment is recorded/, 'a longer reference is a different one');
  const check = b.check(null, 'PG-9', 20, 'OPEN'), account = mine({ account_number: 'PG-0001' });
  b.tables.payment_reconciliation_cases.push(check); b.tables.paygo_accounts.push(account);
  b.tables.paygo_payments.push(mine({ account_id: account.id, payment_reference: 'pg-9', payment_check_id: check.id, amount: 20, currency: 'ZMW', received_at: '2027-01-01T10:00:00Z' }));
  const plan = await ask(b, 'Is reference PG-9 recorded?');
  assert.equal(plan.inference.summary, 'PG-9 is recorded once.');
  assert.match(plan.inference.rationale, /PAYGo account PG-0001/);
});

test('a payment someone describes opens the right form, filled in, and is never said to be paid', async () => {
  const b = business(), told = 'Mary Phiri paid 130 kwacha to our Airtel till today, reference TL-MM-2. How do I record it?';
  const reply = await ask(b, told);
  assert.deepEqual(reply.openTools, [{ label: 'Open the payment form', to: '/workspace/capabilities/SALES?invoiceId=' + b.invoice.id + '&noted=MOBILE_MONEY&amount=130&reference=TL-MM-2&provider=airtel' }]);
  assert.match(reply.inference.rationale, /comes off the balance once it is matched to your statement/);
  assert.match((await ask(b, 'Mary Phiri paid 500 to our MTN till')).inference.rationale, /more than is owed on INV-0004/);
  assert.equal((await ask(b, 'Mary Phiri paid us 130 in cash')).openTools[0].to, '/workspace/capabilities/COLLECTIONS?recordId=' + b.owed.id + '&pay=1&amount=130&method=CASH');
  assert.deepEqual((await ask(b, 'Record a payment from Mary Phiri')).openTools.map(tool => tool.label), ['Mobile money on INV-0004', 'Cash, bank or card on INV-0004'], 'she asks which, and does not assume');
  const again = await ask(b, told.replace('TL-MM-2', 'TL-MM-1'));
  assert.deepEqual([again.inference.summary, again.openTools], ['Reference TL-MM-1 is already recorded.', []]);
  const off = await ask(b, told, person(everything, ['SALES', 'COLLECTIONS']));
  assert.match(off.inference.summary + off.inference.rationale, /needs Payment reconciliation, which is off\.The owner can turn it on in Settings/);
  assert.equal((await ask(b, 'Record a payment')).inference.summary, 'Which customer paid?');
  assert.match((await ask(b, 'Chanda Mulenga paid 100 to our till')).inference.summary, /no unpaid invoice/);
});

test('roles are respected before anything is read, and another business never appears', async () => {
  const b = business(), quiet = database(b.tables);
  assert.equal((await moneyReply(quiet, person(['stock.read']), moneyRequest('Does Mary Phiri owe us anything?'), NOW)).inference.summary, 'Your role doesn’t include invoices.');
  assert.equal((await moneyReply(quiet, person(['sales.read', 'customer.read']), moneyRequest('Is reference TL-MM-1 recorded twice?'), NOW)).inference.summary, 'Your role doesn’t include payment records.');
  assert.match((await moneyReply(quiet, person(['sales.read']), moneyRequest('Does Mary Phiri owe us anything?'), NOW)).inference.summary, /doesn’t include customer records/);
  assert.deepEqual(quiet.read, []);
  assert.match((await ask(b, 'Mary Phiri paid 130 to our Airtel till', person(['sales.read', 'customer.read']))).inference.summary, /can’t record payments/);
});

test('a wider question about a named customer is given the exact figures, or told they were not checked', async () => {
  const b = business(), facts = (question, previous, who = person()) => moneyFacts(database(b.tables), who, question, previous);
  const found = await facts('Should we send a technician to Mary Phiri while her invoice is unpaid and she owes money?');
  assert.equal(found.customers[0].stillOwes, 'ZMW 130');
  assert.equal((await facts('Does she owe us anything?', 'Tell me about Mary Phiri')).customers[0].customer, 'Mary Phiri');
  assert.equal((await facts('Has Mwape paid for the panels?')).status, 'NOT_CHECKED');
  assert.equal((await facts('Has Mary paid for the panels?', '', person(['sales.read']))).status, 'NOT_CHECKED');
  assert.equal(await facts('What is the weather like?'), null);
  assert.match(ELLIE_TOOLS_RULE, /Never say what a named customer owes, that they owe nothing/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readWhen, visitAnswer, visitRequest, visitTime } from '../server/src/services/ellieVisitBooking.ts';
import { formRequest } from '../server/src/services/ellieFormRequests.ts';
import { getCapabilityInvocationForAction, resolveCapabilityInvocation, validateCapabilityInvocationTarget } from '../server/src/services/capabilityInvocationRegistry.ts';
import { createEllieActionAdapters } from '../server/src/services/agentActionAdapters.ts';

// Saturday 2 January 2027, 10:00 in Lusaka.
const NOW = new Date('2027-01-02T08:00:00Z');
const ask = text => visitRequest(text, NOW), answer = (text, before) => visitAnswer(text, before, NOW);

test('a visit request is read with its customer, day, time and technician', () => {
  const full = { about: 'Chanda Mulenga', technician: 'Mutale', date: '2027-01-03', time: '09:00' };
  for (const text of ['Book a visit for Chanda Mulenga tomorrow at 9 with Mutale', 'Ellie, can you book a site visit for Chanda Mulenga with Mutale tomorrow at 9am please?',
    'Schedule a visit to Chanda Mulenga tomorrow at 09:00 and send Mutale', 'Please arrange a technician for Chanda Mulenga tomorrow at 9 with Mutale']) assert.deepEqual(ask(text), full, text);
  assert.deepEqual(ask('Send Mutale to Chanda Mulenga tomorrow at 9'), { ...full, unsure: true });
  assert.deepEqual(ask('Send a technician to Chanda Mulenga'), { about: 'Chanda Mulenga' });
  assert.deepEqual(ask('Book a visit'), {});
  assert.deepEqual(ask('Book a visit for Chanda on Monday from 9 to 11'), { about: 'Chanda', date: '2027-01-04', time: '09:00', until: '11:00' });
});

test('words that are not a visit are left for her other answers', () => {
  for (const text of ['Send the invoice to Chanda tomorrow', 'Send Chanda a reminder to pay', 'Send a message to Chanda about the payment', 'Order more inverters', 'What visits are booked tomorrow?', 'Was the visit for Chanda finished?', 'Book the order', 'Send stock to the store'])
    assert.equal(ask(text), null, text);
  assert.equal(formRequest('Book a visit for Chanda tomorrow at 9 with Mutale'), null);
});

test('days and times are read on the business’s own clock and never invented', () => {
  const when = text => { const { date, time, until } = readWhen(text, NOW); return [date, time, until]; };
  assert.deepEqual(when('today at 2pm'), ['2027-01-02', '14:00', undefined]);
  assert.deepEqual(when('day after tomorrow at 14:30'), ['2027-01-04', '14:30', undefined]);
  assert.deepEqual(when('Saturday at 8'), ['2027-01-09', '08:00', undefined], 'the day it already is means next week');
  assert.deepEqual(when('15 January at noon'), ['2027-01-15', '12:00', undefined]);
  assert.deepEqual(when('5/1 at 3'), ['2027-01-05', '15:00', undefined], 'day first, and 3 is the afternoon');
  assert.deepEqual(when('28 December at 9'), ['2026-12-28', '09:00', undefined], 'a day just missed stays in the past, so she can say so');
  assert.deepEqual(when('1 March'), ['2027-03-01', undefined, undefined]);
  assert.deepEqual(when('9am to 1pm'), [undefined, '09:00', '13:00']);
  assert.deepEqual(when('from 2 to 4pm'), [undefined, '14:00', '16:00']);
  assert.deepEqual(when('31 February at 9'), [undefined, '09:00', undefined], 'not a real day');
  assert.deepEqual(when('in two days at 9'), ['2027-01-04', '09:00', undefined]);
  assert.deepEqual(when('in a week'), ['2027-01-09', undefined, undefined]);
  assert.deepEqual(ask('Book a visit for Chanda next week'), { about: 'Chanda' }, 'next week is not a day, so she asks');
  assert.deepEqual(when('tomorrow morning'), ['2027-01-03', undefined, undefined], 'the morning is not a time');
  assert.equal(visitTime('2027-01-04T07:00:00Z', '2027-01-04T09:00:00Z'), 'Monday 4 January, 09:00 to 11:00');
});

test('the next message can answer her question, and a new subject is left alone', () => {
  const job = crypto.randomUUID(), second = crypto.randomUUID();
  assert.deepEqual(answer('Tomorrow at 9 with Mutale', { about: 'Chanda' }), { about: 'Chanda', date: '2027-01-03', time: '09:00', technician: 'Mutale' });
  assert.deepEqual(answer('Mutale', { about: 'Chanda', job }), { about: 'Chanda', job, technician: 'Mutale' });
  assert.deepEqual(answer('Mutale', { about: 'Chanda' }), { about: 'Chanda', technician: 'Mutale', unsure: true }, 'not asked yet, so it may be a new subject');
  assert.deepEqual(answer('The second one', { about: 'Chanda', jobs: [job, second] }), { about: 'Chanda', jobs: [job, second], job: second });
  assert.deepEqual(answer('at 10', { about: 'Chanda', job, date: '2027-01-04', time: '09:00', until: '11:00' }), { about: 'Chanda', job, date: '2027-01-04', time: '10:00' });
  assert.deepEqual(answer('Chanda Mulenga', {}), { about: 'Chanda Mulenga' });
  for (const text of ['No', 'Forget it', 'What needs restocking?', 'Order more inverters', 'Who owes us money?', 'anyone']) assert.equal(answer(text, { about: 'Chanda', job }), null, text);
});

const target = () => ({ source: 'CUSTOMER_SUPPORT', sourceId: crypto.randomUUID(), sourceTitle: 'No power', customerName: 'Chanda', siteId: crypto.randomUUID(), siteName: 'Farm', technicianId: crypto.randomUUID(), technicianName: 'Mutale', scheduledStart: '2027-01-04T07:00:00.000Z', scheduledEnd: '2027-01-04T09:00:00.000Z' });
test('only a complete visit by someone who may send technicians becomes a request', () => {
  const definition = getCapabilityInvocationForAction('BOOK_SITE_VISIT'), good = target();
  assert.deepEqual(validateCapabilityInvocationTarget(definition, good), good);
  assert.deepEqual(validateCapabilityInvocationTarget(definition, { ...good, customerName: null }).customerName, null);
  for (const bad of [{ source: 'INSTALLATION' }, { technicianId: 'x' }, { siteName: ' ' }, { scheduledStart: 'tomorrow' }, { scheduledEnd: good.scheduledStart }, { scheduledEnd: '2027-01-06T09:00:00.000Z' }, { price: 1 }])
    assert.throws(() => validateCapabilityInvocationTarget(definition, { ...good, ...bad }), /CAPABILITY_TARGET_INVALID/, JSON.stringify(bad));
  const may = ['work.assign', 'work.execute', 'site.read', 'customer.read'];
  assert.equal(resolveCapabilityInvocation(definition, may), definition);
  for (const missing of may) assert.throws(() => resolveCapabilityInvocation(definition, may.filter(item => item !== missing)), /PERMISSION_REQUIRED/);
  assert.equal(definition.description, undefined, 'the model is never offered it');
});

test('a visit is only called booked when the database confirms this exact one', async () => {
  const visit = crypto.randomUUID(), context = { assertActive: async () => {}, signal: new AbortController().signal, actionType: 'BOOK_SITE_VISIT', consequenceClass: 'OPERATIONAL', organizationId: crypto.randomUUID(), actionId: crypto.randomUUID(), runId: crypto.randomUUID(), stepId: crypto.randomUUID(), runLeaseToken: crypto.randomUUID(), stepLeaseToken: crypto.randomUUID(), executionIdempotencyKey: 'k' };
  const run = reply => createEllieActionAdapters({ rpc: async (name, args) => { assert.equal(name, 'execute_ellie_book_site_visit'); assert.equal(args.p_action_id, context.actionId); return reply; } }).BOOK_SITE_VISIT(context);
  const good = { status: 'CREATED', visit_id: visit, action_id: context.actionId, verification_required: true };
  const done = await run({ data: good, error: null });
  assert.deepEqual([done.status, done.externalReference], ['SUCCEEDED', visit]);
  for (const code of ['NATIVE_VISIT_TECHNICIAN_BUSY', 'NATIVE_VISIT_TIME_PASSED', 'SERVICE_VISIT_ALREADY_OPEN']) assert.deepEqual([(await run({ data: null, error: { code: 'P0001', message: code } })).status, (await run({ data: null, error: { code: 'P0001', message: code } })).errorCode], ['FAILED', code]);
  for (const reply of [{ data: null, error: { message: 'fetch failed' } }, { data: null, error: { code: 'P0001', message: 'NATIVE_VISIT_ALREADY_SAVED' } }, { data: null, error: null }, { data: { ...good, action_id: visit }, error: null }, { data: { ...good, visit_id: undefined }, error: null }])
    assert.equal((await run(reply)).status, 'EXECUTION_UNKNOWN', JSON.stringify(reply));
});

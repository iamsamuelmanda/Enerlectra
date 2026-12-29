import test from 'node:test';
import assert from 'node:assert/strict';
import { apiErrorMessage } from '../src/lib/api-error-message';
import { MAX_NAME_LENGTH, personName } from '../src/lib/person-name';
import { plainWords, workDescription, workHistorySentence } from '../src/lib/work-history';

test('an error code is never shown to a person', () => {
  assert.match(apiErrorMessage({ error: 'x', code: 'INVITATION_ALREADY_PENDING' }, 409), /already has an invitation waiting/);
  for (const status of [400, 401, 403, 404, 409, 429, 500]) {
    assert.doesNotMatch(apiErrorMessage({ error: 'SOME_NEW_CODE', message: 'ANOTHER_CODE' }, status), /[A-Z]+_[A-Z]+/);
  }
  assert.doesNotMatch(apiErrorMessage({ error: 'AI_DAILY_QUOTA_EXCEEDED' }, 429), /_/);
});

test('a sentence written by the server is shown as it is', () => {
  assert.equal(apiErrorMessage({ error: 'Set both appointment times before dispatch', code: 'FIELD_SERVICE_DISPATCH_SCHEDULE_REQUIRED' }, 422), 'Set both appointment times before dispatch');
  assert.equal(apiErrorMessage({ error: 'CODE_ONLY', message: 'Choose a customer.' }, 422), 'Choose a customer.');
});

test('missing details, inherited names and other shapes still give a sentence', () => {
  assert.equal(apiErrorMessage(null, 500, 'Could not load teams.'), 'Could not load teams.');
  assert.equal(typeof apiErrorMessage({ code: 'constructor' }, 500), 'string');
  assert.match(apiErrorMessage({ error: { nested: true } }, 401), /Sign in again/);
});

test('a person’s name is read only from a usable profile', () => {
  assert.equal(personName({ full_name: '  Ada Phiri ' }), 'Ada Phiri');
  for (const value of [undefined, null, 'Ada', {}, { full_name: 7 }, { full_name: '  ' }]) assert.equal(personName(value), '');
  assert.equal(MAX_NAME_LENGTH, 120);
});

test('work history and descriptions read as sentences', () => {
  assert.equal(plainWords('RECONCILE_PAYMENT'), 'Reconcile payment');
  assert.equal(workHistorySentence({ event_type: 'WORK_ITEM_STARTED' }), 'Work started');
  assert.equal(workHistorySentence({ event_type: 'WORK_ITEM_CANCELLED', reason: ' Fixed already ' }), 'Work cancelled: Fixed already');
  assert.equal(workHistorySentence({ event_type: 'WORK_ITEM_PART_ORDERED' }), 'Part ordered');
  assert.equal(workDescription('Created from monitoring alert ebc63087-b69e-4cf9-ba52-9d669bf163a2 (Low battery).'), 'Created from monitoring alert (Low battery).');
  assert.equal(workDescription(null), 'No additional description was recorded.');
});

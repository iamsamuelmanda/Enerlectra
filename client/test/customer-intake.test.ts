import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanOcrCustomerText,
  normalizeSpokenNumbers,
  parsePastedCustomers,
  parseSpokenCustomers,
  parseVcard,
  pastedTable,
} from '../src/lib/customer-intake';

test('parseSpokenCustomers converts spoken digits and customer separators cleanly', () => {
  const transcript = 'Chanda Mulenga oh nine seven seven one two three four five six next customer Kabwe Solar zero nine six six five five five zero zero one';
  const rows = parseSpokenCustomers(transcript);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    name: 'Chanda Mulenga',
    phone: '0977123456',
    email: '',
  });
  assert.deepEqual(rows[1], {
    name: 'Kabwe Solar',
    phone: '0966555001',
    email: '',
  });
});

test('normalizeSpokenNumbers leaves normal words and short numbers intact while joining spoken phone numbers', () => {
  assert.equal(normalizeSpokenNumbers('Plus two six zero nine seven seven eight eight zero zero one one'), '+260977880011');
  assert.equal(normalizeSpokenNumbers('Plot 42 Lusaka East'), 'Plot 42 Lusaka East');
});

test('cleanOcrCustomerText strips notebook numbering, headings, and common OCR letter-digit slips in phone numbers', () => {
  const rawOcr = [
    'Customer List',
    '1. Bwalya Tembo 0977I23456',
    '2) Mutinta Phiri O9665558O9',
    '- Kafue Clinic, ops@kafueclinic.zm',
  ].join('\n');
  const rows = cleanOcrCustomerText(rawOcr);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { name: 'Bwalya Tembo', phone: '0977123456', email: '' });
  assert.deepEqual(rows[1], { name: 'Mutinta Phiri', phone: '0966555809', email: '' });
  assert.deepEqual(rows[2], { name: 'Kafue Clinic', phone: '', email: 'ops@kafueclinic.zm' });
});

test('existing WhatsApp paste, table detection, and vCard parsing remain intact', () => {
  const pasted = parsePastedCustomers('12/12/2026, 09:14 - Mwila Phiri 0966 555 123');
  assert.deepEqual(pasted, [{ name: 'Mwila Phiri', phone: '0966 555 123', email: '' }]);

  const table = pastedTable('Name\tPhone\nChilanga Farm\t0977111222');
  assert.ok(table && table.source.includes('"Chilanga Farm","0977111222"'));

  const vcards = parseVcard('BEGIN:VCARD\nFN:Dalitso Banda\nTEL:+260955112233\nEND:VCARD');
  assert.deepEqual(vcards, [{ name: 'Dalitso Banda', phone: '+260955112233', email: '' }]);
});

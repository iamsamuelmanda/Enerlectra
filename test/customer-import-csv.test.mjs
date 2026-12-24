import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCustomerCsv } from '../client/src/lib/customer-import-csv.ts';

test('CSV parser preserves quoted commas, escaped quotes and embedded newlines', () => {
  assert.deepEqual(parseCustomerCsv('Name,Email,Notes\n"Solar, Ltd",a@example.com,"Said ""hello""\nand left"\n'), [
    ['Name','Email','Notes'],
    ['Solar, Ltd','a@example.com','Said "hello"\nand left'],
  ]);
});

test('CSV parser ignores blank rows and preserves final row without trailing newline', () => {
  assert.deepEqual(parseCustomerCsv('Name,Phone\n\nAda,+260971234567'), [['Name','Phone'],['Ada','+260971234567']]);
});

test('CSV parser rejects unclosed quoted fields', () => {
  assert.throws(() => parseCustomerCsv('Name,Email\n"Ada,a@example.com'), /unclosed quoted field/);
});

// Exercise the browser-produced payload against the actual API validators.
const { customerCsvBatchId, customerCsvRowProblem } = await import('../client/src/lib/customer-import-csv.ts');
const { customerImportBatchId, normalizeCustomerImportRow } = await import('../server/src/services/customerImport.ts');

test('browser batch identifiers are stable valid UUIDs accepted by the server', async () => {
  const identifiers = new Set();
  for (let i=0; i<32; i++) {
    const rows = [{ name: `Customer ${i}`, email: `customer${i}@example.invalid` }];
    const batch = await customerCsvBatchId(rows);
    assert.match(batch, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(customerImportBatchId(batch), batch);
    assert.equal(await customerCsvBatchId(structuredClone(rows)), batch, 'reopening identical mapped rows must recover the same batch');
    identifiers.add(batch);
  }
  assert.equal(identifiers.size, 32);
});

for (const [label, row] of [
  ['name at database limit', {name:'x'.repeat(200)}],
  ['name exceeding database limit', {name:'x'.repeat(201)}],
  ['missing name', {name:''}],
  ['formatted phone', {name:'Customer',phone:'+260 (970) 111-222'}],
  ['punctuation without digits', {name:'Customer',phone:'-------'}],
  ['phone with six digits', {name:'Customer',phone:'123456'}],
  ['email exceeding limit', {name:'Customer',email:'x'.repeat(310)+'@example.invalid'}],
  ['reference exceeding limit', {name:'Customer',externalRef:'x'.repeat(201)}],
  ['optional blank contacts', {name:'Customer',email:'',phone:'',externalRef:''}],
]) {
  test(`browser validation agrees with server validation for ${label}`, () => {
    assert.equal(customerCsvRowProblem(row) === null, normalizeCustomerImportRow(row,0).problem === null);
  });
}

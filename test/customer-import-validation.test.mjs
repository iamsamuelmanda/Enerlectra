import test from 'node:test';
import assert from 'node:assert/strict';
import {customerImportBatchId,customerImportFailure,normalizeCustomerImportRow} from '../server/src/services/customerImport.ts';

test('customer import preserves names and contact formatting while normalizing whitespace and email case',()=>{
 const row=normalizeCustomerImportRow({name:'  Café Partners  ',email:' SALES@EXAMPLE.COM ',phone:' +260 970 111 222 ',externalRef:' AC-1 ',duplicateMode:'create'},7);
 assert.deepEqual(row,{rowIndex:7,name:'Café Partners',email:'sales@example.com',phone:'+260 970 111 222',externalRef:'AC-1',duplicateMode:'create',problem:null});
});
test('import name bounds match the actual customer database constraint without truncation',()=>{
 assert.equal(normalizeCustomerImportRow({name:'x'.repeat(200)},0).problem,null);
 const long=normalizeCustomerImportRow({name:'x'.repeat(201)},0);
 assert.equal(long.name.length,201);assert.equal(long.problem.code,'IMPORT_NAME_INVALID');
 for(const name of ['', '  ', null, 123])assert.equal(normalizeCustomerImportRow({name},0).problem.code,'IMPORT_NAME_INVALID');
});
test('import rejects malformed rows and non-text contact values',()=>{
 for(const value of [null,[],42,'name'])assert.equal(normalizeCustomerImportRow(value,0).problem.code,'IMPORT_ROW_INVALID');
 for(const field of ['phone','email','externalRef'])assert.equal(normalizeCustomerImportRow({name:'A',[field]:123},0).problem.code,'IMPORT_FIELD_INVALID');
 assert.equal(normalizeCustomerImportRow({name:'A',email:null,phone:null,externalRef:null},0).problem,null);
});
test('phone punctuation cannot masquerade as a customer phone number',()=>{
 for(const phone of ['-------','123456','letters1234567','+12345678901234567890123456'])assert.equal(normalizeCustomerImportRow({name:'A',phone},0).problem.code,'IMPORT_PHONE_INVALID');
 for(const phone of ['', '1234567', '+260 (970) 111-222'])assert.equal(normalizeCustomerImportRow({name:'A',phone},0).problem,null);
});
test('import checks email, reference and duplicate choices consistently',()=>{
 for(const email of ['broken@','two words@example.com','missing-domain'])assert.equal(normalizeCustomerImportRow({name:'A',email},0).problem.code,'IMPORT_EMAIL_INVALID');
 assert.equal(normalizeCustomerImportRow({name:'A',externalRef:'x'.repeat(201)},0).problem.code,'IMPORT_REFERENCE_INVALID');
 assert.equal(normalizeCustomerImportRow({name:'A',duplicateMode:'overwrite'},0).problem.code,'IMPORT_DUPLICATE_MODE_INVALID');
 assert.equal(normalizeCustomerImportRow({name:'A'},0).duplicateMode,'skip');
});
test('batch keys are canonical UUIDs rather than arbitrary strings of hyphens',()=>{
 assert.equal(customerImportBatchId('123E4567-E89B-42D3-A456-426614174010'),'123e4567-e89b-42d3-a456-426614174010');
 for(const value of ['-'.repeat(36),'123e4567-e89b-02d3-a456-426614174010',null,{},'not a batch'])assert.equal(customerImportBatchId(value),null);
});
test('import recovery reports conflicts and changed access without exposing database messages',()=>{
 assert.equal(customerImportFailure({message:'CUSTOMER_IMPORT_REQUEST_CONFLICT with internal details'}).status,409);
 assert.equal(customerImportFailure({message:'CUSTOMER_IMPORT_LEGACY_RECEIPT_REVIEW_REQUIRED'}).status,409);
 assert.equal(customerImportFailure({message:'CUSTOMER_WRITE_PERMISSION_REQUIRED'}).status,403);
 assert.equal(customerImportFailure({message:'CUSTOMER_READ_PERMISSION_REQUIRED'}).status,403);
 const conflict=customerImportFailure({code:'23505',message:'private index details'});assert.equal(conflict.code,'CUSTOMER_REFERENCE_CONFLICT');assert.doesNotMatch(conflict.error,/private index/);
 assert.equal(customerImportFailure({message:'network timeout'}),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePastedCustomers,parseVcard} from '../client/src/lib/customer-intake.ts';
import {customerCsvRowProblem} from '../client/src/lib/customer-import-csv.ts';

test('a pasted list works in any order, including lines copied from a WhatsApp chat export',()=>{
 const rows=parsePastedCustomers('Chanda Mulenga 0977 123456\nKabwe Farms, ops@kabwefarms.co.zm\n0966 555 123 - Mwila Phiri\n\n12/12/2026, 09:14 - Bwalya Tembo: +260 955 000111\n');
 assert.deepEqual(rows,[
  {name:'Chanda Mulenga',phone:'0977 123456',email:''},
  {name:'Kabwe Farms',phone:'',email:'ops@kabwefarms.co.zm'},
  {name:'Mwila Phiri',phone:'0966 555 123',email:''},
  {name:'Bwalya Tembo',phone:'+260 955 000111',email:''}]);
 assert.ok(rows.every(row=>customerCsvRowProblem(row)===null),'every row passes the import checks');
});
test('phone contacts shared as .vcf from Android or iPhone',()=>{
 const vcf='BEGIN:VCARD\r\nVERSION:3.0\r\nN:Mulenga;Chanda;;;\r\nFN:Chanda Mulenga\r\nTEL;TYPE=CELL:+260 977 123456\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:2.1\r\nN:Farms;Kabwe;;;\r\nitem1.EMAIL;TYPE=INTERNET:ops@kabwefarms.co.zm\r\nTEL;CELL:0966\r\n 555123\r\nEND:VCARD\r\n';
 assert.deepEqual(parseVcard(vcf),[{name:'Chanda Mulenga',phone:'+260 977 123456',email:''},{name:'Kabwe Farms',phone:'0966555123',email:'ops@kabwefarms.co.zm'}]);
});
test('a line with only a number is kept so the import asks for a name instead of silently dropping it',()=>{
 const [row]=parsePastedCustomers('0977 000000');assert.equal(row.name,'');assert.match(customerCsvRowProblem(row),/names/);
});

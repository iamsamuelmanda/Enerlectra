import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {openSpreadsheet} from '../client/src/lib/open-spreadsheet.ts';
import {parseStockCsv,stockHeadings} from '../client/src/lib/stock-import-csv.ts';
import {parsePaygoCsv,paygoHeadings} from '../client/src/lib/paygo-import-csv.ts';
import {parseCustomerCsv} from '../client/src/lib/customer-import-csv.ts';

const file=(name,bytes)=>({name,size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length)});
const fixture=async name=>file(name,await readFile(new URL('./fixtures/'+name,import.meta.url)));
const text=value=>file('list.csv',Buffer.from(value));

test('a working stock sheet opens as it is: title rows, other sheets, blanks and totals included',async()=>{
 const opened=await openSpreadsheet(await fixture('stock-sheet.xlsx'),stockHeadings);
 assert.equal(opened.sheetName,'Stock Dec');
 const sheet=parseStockCsv(opened.source,{rowNumbers:opened.rowNumbers,defaultLocation:'Main store'});
 assert.deepEqual(sheet.problems,[]);assert.deepEqual(sheet.unknownColumns,['Remarks']);assert.equal(sheet.needsLocation,true);
 assert.deepEqual(sheet.rows,[
  {sku:'450-W-PANEL',name:'450 W panel',salePrice:'2500',quantity:'27',location:'Main store'},
  {sku:'BATTERY-200AH',name:'Battery 200Ah',salePrice:'1250.3',quantity:'4',location:'Main store'},
  {sku:'INVERTER-5KVA',name:'Inverter 5kVA',salePrice:'9800',quantity:'0'}]);
});
test('row numbers in messages are the ones the person sees in Excel',async()=>{
 const opened=await openSpreadsheet(await fixture('stock-sheet.xlsx'),stockHeadings);
 const broken=opened.source.replace('Inverter 5kVA,0','Inverter 5kVA,few');
 assert.deepEqual(parseStockCsv(broken,{rowNumbers:opened.rowNumbers}).problems,['Row 8: the quantity is not a number.']);
});
test('an account list keeps dates and phone numbers right',async()=>{
 const opened=await openSpreadsheet(await fixture('customer-accounts.xlsx'),paygoHeadings);
 const {rows,problems}=parsePaygoCsv(opened.source,opened.rowNumbers);
 assert.deepEqual(problems,[]);
 assert.deepEqual(rows,[
  {accountNumber:'K-1',customerName:'Chanda Mulenga',phone:'0977123456',planName:'Home 80 W',amountPaid:'1650',paidUntil:'2027-01-15'},
  {accountNumber:'K-2',customerName:'Mrs Banda',phone:'0966 111 222',planName:'Home 80 W',amountPaid:'2000',paidUntil:'2026-12-20'}]);
});
test('3/4/2026 is 3 April and an impossible date is refused',()=>{
 const read=date=>parsePaygoCsv('Account,Plan,Name,Paid until\nA1,P,X,'+date+'\n');
 assert.equal(read('3/4/2026').rows[0].paidUntil,'2026-04-03');assert.deepEqual(read('3/4/2026').problems,[]);
 assert.equal(read('31/02/2026').problems.length,1);
});
test('an ordinary CSV is untouched, and one saved with semicolons still opens',async()=>{
 const plain='SKU,Name,Qty\nA,One,2\n';
 assert.equal((await openSpreadsheet(text(plain),stockHeadings)).source,plain);
 const semi=await openSpreadsheet(text('Name;Phone\n"Banda; Mary";0977\n'),['name','phone']);
 assert.deepEqual(parseCustomerCsv(semi.source),[['Name','Phone'],['Banda; Mary','0977']]);
});
test('files that cannot be read say what to do',async()=>{
 await assert.rejects(openSpreadsheet(file('old.xls',Buffer.from([0xd0,0xcf,0x11,0xe0])),[]),/older type or has a password/);
 await assert.rejects(openSpreadsheet(file('bad.xlsx',Buffer.from('PK broken file that is long enough to look at')),[]),/could not be read/);
 const real=await readFile(new URL('./fixtures/stock-sheet.xlsx',import.meta.url));
 await assert.rejects(openSpreadsheet(file('cut.xlsx',real.subarray(0,real.length-40)),[]),/could not be read/);
 await assert.rejects(openSpreadsheet({name:'big.xlsx',size:6e6,arrayBuffer:async()=>new ArrayBuffer(0)},[]),/smaller than 5 MB/);
});

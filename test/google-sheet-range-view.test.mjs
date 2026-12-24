import { readEllieConnectedSourceRecords } from '../server/src/routes/ellie.ts';
import { projectConnectedProviderEvidence } from '../server/src/services/connectedProviderEvidence.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseGoogleSheetRange,readGoogleSheetSnapshot,readGoogleSpreadsheetId} from '../client/src/lib/google-sheet-range.ts';

test('accepts an actual Google Sheets URL or an ID, not a lookalike site',()=>{
 const id='sampleSheet-ID_01234';
 assert.equal(readGoogleSpreadsheetId('https://docs.google.com/spreadsheets/d/'+id+'/edit#gid=0'),id);
 assert.equal(readGoogleSpreadsheetId(id),id);
 assert.equal(readGoogleSpreadsheetId('https://docs.google.com.attacker.invalid/spreadsheets/d/'+id+'/edit'),null);
 assert.equal(readGoogleSpreadsheetId('http://docs.google.com/spreadsheets/d/'+id+'/'),null);
 assert.deepEqual(parseGoogleSheetRange({spreadsheet:id,sheetTitle:' Returns ',range:'a1:d50'}),{spreadsheetId:id,sheetTitle:'Returns',range:'A1:D50'});
 assert.equal(parseGoogleSheetRange({spreadsheet:id,sheetTitle:'Returns',range:'A:D'}),null);
});

test('only reported rows with stable distinct identities can appear as a Sheets snapshot',()=>{
 const headers=['Reference','Amount'],rows=[{rowKey:'return-1',values:['return-1',100]}];
 assert.deepEqual(readGoogleSheetSnapshot({epistemicStatus:'REPORTED',headers,rows,sheetTitle:'Returns',range:'A1:B2'}),{headers,rows,sheetTitle:'Returns',range:'A1:B2'});
 assert.equal(readGoogleSheetSnapshot({epistemicStatus:'VERIFIED',headers,rows}),null);
 assert.equal(readGoogleSheetSnapshot({epistemicStatus:'REPORTED',headers,rows:[...rows,...rows]}),null);
});

test('a hundred newer Sheets snapshots do not crowd older provider evidence out of Ellie’s read', async () => {
  const old = { id:'older-evidence', connection_id:'other-provider', organization_id:'current-org',
    resource_key:'customer_records', external_record_id:'customer-a', entity_type:'CUSTOMER',
    source_uri:null, current_normalized:{name:'Earlier customer record'}, last_seen_at:'2026-10-01T00:00:00Z' };
  const snapshots = Array.from({length:105},(_,i)=>({ ...old, id:'sheet-'+i,
    connection_id:'google-workspace', resource_key:'google_sheets', current_normalized:{rows:[['private cells']]},
    last_seen_at:'2026-11-19T00:00:00Z',
  }));
  let rows=[...snapshots,old,{...old,id:'other-workspace',organization_id:'foreign'}, {...old,id:'not-authorized',connection_id:'restricted'}];
  const query={
    select(){return this;},
    eq(key,value){rows=rows.filter(row=>row[key]===value);return this;},
    in(key,values){rows=rows.filter(row=>values.includes(row[key]));return this;},
    neq(key,value){rows=rows.filter(row=>row[key]!==value);return this;},
    order(key){rows=rows.slice().sort((a,b)=>String(b[key]).localeCompare(String(a[key])));return this;},
    limit(limit){assert.equal(limit,100);return Promise.resolve({data:rows.slice(0,limit),error:null});},
  };
  const db={from(table){assert.equal(table,'integration_source_records');return query;}};
  const {data,error}=await readEllieConnectedSourceRecords(db,'current-org',['google-workspace','other-provider']);
  assert.equal(error,null);
  assert.deepEqual(data,[old]);
  const result=projectConnectedProviderEvidence(data,new Map([['other-provider','UNKNOWN_PROVIDER']]),new Map(),new Map(),['customer.read']);
  assert.equal(result[0].id,'connected:older-evidence');
});

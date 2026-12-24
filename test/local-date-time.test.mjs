import test from 'node:test';
import assert from 'node:assert/strict';
import {localDateTimeValue} from '../client/src/lib/local-date-time.ts';

test('editing an appointment preserves its instant across local timezones and seasonal offsets',()=>{
  const original=process.env.TZ;
  try{
    for(const zone of ['Africa/Lusaka','America/New_York','Asia/Kolkata']){
      process.env.TZ=zone;
      for(const value of ['2026-01-15T08:30:00.000Z','2026-07-15T08:30:00.000Z']){
        assert.equal(new Date(localDateTimeValue(value)).toISOString(),value);
      }
    }
    process.env.TZ='Africa/Lusaka';
    assert.equal(localDateTimeValue('2026-01-15T08:30:00.000Z'),'2026-01-15T10:30');
    assert.equal(localDateTimeValue('invalid'),'');
    assert.equal(localDateTimeValue(null),'');
  }finally{if(original===undefined)delete process.env.TZ;else process.env.TZ=original;}
});

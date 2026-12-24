/** Validate an explicit occurrence identity without truncating stored microseconds. */
export function maintenanceOccurrenceDate(body:unknown):string|null{
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!('scheduledFor' in body))return null;
 const value=(body as {scheduledFor:unknown}).scheduledFor;
 if(typeof value!=='string'||value.length>40)return null;
 const match=/^([1-9]\d{3})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
 if(!match)return null;
 const [,year,month,day,hour,minute,second,,zone,,offsetHour,offsetMinute]=match;
 const y=Number(year),m=Number(month),d=Number(day),oh=Number(offsetHour??0),om=Number(offsetMinute??0);
 if(m<1||m>12||d<1||d>new Date(Date.UTC(y,m,0)).getUTCDate()||Number(hour)>23||Number(minute)>59||Number(second)>59||oh>14||om>59||oh===14&&om!==0||!Number.isFinite(Date.parse(value)))return null;
 return value; // Passing the original value to timestamptz retains all six digits.
}

/** The plan form's date field sends a calendar date (YYYY-MM-DD): store it as the start of that day in UTC. */
export function maintenanceDueAtInput(value:unknown):unknown{
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value+'T00:00:00Z':value;
}

export function validMaintenanceRecurrence(value:unknown):boolean{
 if(value===null||value===undefined)return true;
 if(typeof value!=='object'||Array.isArray(value))return false;
 if(Object.keys(value).some(key=>key!=='intervalDays'))return false;
 if(!Object.hasOwn(value,'intervalDays'))return true;
 const interval=(value as {intervalDays:unknown}).intervalDays;
 return typeof interval==='number'&&Number.isSafeInteger(interval)&&interval>=1&&interval<=365;
}

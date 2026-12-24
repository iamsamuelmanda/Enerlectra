export function database() {
  const db = {actions:[], work:[], calls:[], race:null, readVisible:()=>true};
  db.from = table => {
    const call = {table, filters:[], insert:null, update:null};
    db.calls.push(call);
    let columns = '*';
    const run = () => {
      if (call.insert) {
        if (db.race) { const race=db.race; db.race=null; race(db); return {data:null,error:{code:'23505',message:'duplicate'}}; }
        const row = {id:'action-'+(db.actions.length+1),status:'PROPOSED',created_at:'2026-12-03',...call.insert};
        db.actions.push(row);
        return {data:project(row),error:null};
      }
      const rows = table === 'actions' ? db.actions : table === 'work_items' ? db.work : [];
      const row = rows.find(row => db.readVisible(row) && call.filters.every(([key,value]) => row[key] === value));
      if(row&&call.update)Object.assign(row,call.update);
      return {data:row?project(row):null,error:null};
    };
    const project = row => columns === '*' ? {...row} : Object.fromEntries(columns.split(',').map(key=>[key,row[key]]));
    return {
      select(value){columns=value;return this;},
      eq(key,value){call.filters.push([key,value]);return this;},
      insert(value){call.insert=value;return this;},
      update(value){call.update=value;return this;},
      single(){return Promise.resolve(run());},
      maybeSingle(){return Promise.resolve(run());},
    };
  };
  return db;
}


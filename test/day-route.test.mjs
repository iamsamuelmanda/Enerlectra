import test from 'node:test';
import assert from 'node:assert/strict';
import {kmBetween,localDayKey,mapsRouteUrl,planRoute,visitsForDay} from '../client/src/lib/day-route.ts';

const at=(h)=>new Date(2026,11,16,h,0,0).toISOString();
const visits=[
 {id:'v1',title:'Chongwe fault',status:'DISPATCHED',scheduledStart:at(9),assignedTo:'me',siteId:'chongwe'},
 {id:'v2',title:'Kabulonga service',status:'ACCEPTED',scheduledStart:at(10),assignedTo:'me',siteId:'kabulonga'},
 {id:'v3',title:'Woodlands install check',status:'OPEN',scheduledStart:at(11),assignedTo:'me',siteId:'woodlands'},
 {id:'v4',title:'No location site',status:'OPEN',scheduledStart:at(8),assignedTo:'me',siteId:'nowhere'},
 {id:'v5',title:'Done already',status:'COMPLETED',scheduledStart:at(12),assignedTo:'me',siteId:'woodlands'},
 {id:'v6',title:'Someone else',status:'OPEN',scheduledStart:at(12),assignedTo:'other',siteId:'woodlands'},
 {id:'v7',title:'Tomorrow',status:'OPEN',scheduledStart:new Date(2026,11,17,9).toISOString(),assignedTo:'me',siteId:'woodlands'},
];
const sites=[
 {id:'chongwe',name:'Chongwe farm',latitude:-15.33,longitude:28.68},
 {id:'kabulonga',name:'Kabulonga house',latitude:-15.41,longitude:28.33},
 {id:'woodlands',name:'Woodlands shop',latitude:-15.43,longitude:28.32,address:'Woodlands, Lusaka'},
 {id:'nowhere',name:'Unmapped site',address:'Plot 5, Mandevu'},
];

test('the day keeps open visits for the chosen person and date only',()=>{
 const day=localDayKey(at(9));
 assert.deepEqual(visitsForDay(visits,day,'me').map(v=>v.id).sort(),['v1','v2','v3','v4']);
 assert.equal(visitsForDay(visits,day,null).length,5,'everyone includes other technicians');
});
test('appointment order and shortest drive both keep every visit',()=>{
 const day=visitsForDay(visits,localDayKey(at(9)),'me');
 assert.deepEqual(planRoute(day,sites,'TIME').map(s=>s.visit.id),['v4','v1','v2','v3']);
 const shortest=planRoute(day,sites,'SHORTEST');
 assert.deepEqual(shortest.map(s=>s.visit.id),['v1','v2','v3','v4'],'nearest next site, unmapped last');
 assert.equal(shortest[0].kmFromPrevious,null);
 assert.ok(shortest[1].kmFromPrevious>30&&shortest[1].kmFromPrevious<45,'Chongwe to Kabulonga is about 38 km');
 assert.ok(shortest[2].kmFromPrevious<5);
 assert.equal(shortest[3].kmFromPrevious,null);
});
test('the map link goes through the stops in order, using an address when there is no pin',()=>{
 const day=visitsForDay(visits,localDayKey(at(9)),'me');
 const url=new URL(mapsRouteUrl(planRoute(day,sites,'SHORTEST')));
 assert.equal(url.origin+url.pathname,'https://www.google.com/maps/dir/');
 assert.equal(url.searchParams.get('destination'),'Plot 5, Mandevu');
 assert.equal(url.searchParams.get('waypoints'),'-15.33,28.68|-15.41,28.33|-15.43,28.32');
 assert.equal(mapsRouteUrl([]),null);
 assert.ok(Math.abs(kmBetween({latitude:0,longitude:0},{latitude:0,longitude:1})-111.2)<0.5);
});

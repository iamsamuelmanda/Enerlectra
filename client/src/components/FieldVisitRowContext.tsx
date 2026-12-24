import {Link} from 'react-router-dom';
import type {AssignableMember,NativeCapabilityRecord,Site} from '@/lib/operational-api';

function appointment(value:unknown){
  if(typeof value!=='string'||!value)return '';
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'':date.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
}

/** Dispatch information is readable without opening an editable form. */
export default function FieldVisitRowContext({visit,sites,members,currentActorId}:{visit:NativeCapabilityRecord;sites:Site[];members:AssignableMember[];currentActorId:string}){
  const site=sites.find(item=>item.id===visit.site_id);
  const start=appointment(visit.scheduled_start),end=appointment(visit.scheduled_end);
  const assigned=typeof visit.assigned_to==='string'&&visit.assigned_to.length>0;
  const member=assigned?members.find(item=>item.actorId===visit.assigned_to):undefined;
  const technician=assigned?(visit.assigned_to===currentActorId?'You':member?.label||member?.name||'Assigned (name unavailable)'):'Not assigned';
  return <>
    <small>Appointment: {start?start+(end?' – '+end:''):'Not scheduled'}</small>
    <small>Technician: {technician}</small>
    {site?<small>Site: <Link className="tap-link" to={'/workspace/capabilities/SITE_MANAGEMENT?siteId='+encodeURIComponent(site.id)}>{site.name}</Link>{site.address?' · '+site.address:''}</small>:<small>{visit.site_id?'Site details unavailable':'No site recorded'}</small>}
  </>;
}

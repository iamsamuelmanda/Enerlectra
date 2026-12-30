import type {CapabilityOperationEvent} from '@/lib/operational-api';

const visitStatusName=(value:unknown)=>typeof value==='string'?value.toLowerCase().replaceAll('_',' ').replace(/^./,character=>character.toUpperCase()):'';

export default function FieldVisitActivity({events,busy,failed,onRetry}:{events:CapabilityOperationEvent[];busy:boolean;failed:boolean;onRetry:()=>void}){
  const chronological=[...events].sort((first,second)=>Date.parse(first.occurred_at)-Date.parse(second.occurred_at));
  return <section className="cp-field-activity" aria-label="Visit activity">
    <h3>Visit activity</h3>
    {busy?<p className="muted" role="status">Loading visit activity…</p>:failed?<div role="alert"><p>Couldn’t load visit activity.</p><button className="button button-light" type="button" onClick={onRetry}>Try again</button></div>:chronological.length===0?<p className="muted">No activity recorded yet.</p>:<ol>
      {chronological.map(event=>{
        const previous=event.before_state, after=event.after_state;
        const statusChanged=!previous||previous.status!==after.status;
        const status=visitStatusName(after.status);
        const detailsChanged=Boolean(previous&&after.outcome!==previous.outcome);
        const outcome=(statusChanged||detailsChanged)&&typeof after.outcome==='string'?after.outcome:null;
        const noteChanged=JSON.stringify(previous?.evidence) !== JSON.stringify(after.evidence);
        const notes=noteChanged&&Array.isArray(after.evidence)?after.evidence.flatMap(item=>item?.type==='TECHNICIAN_ATTESTATION'&&typeof item.reference==='string'?[item.reference]:[]):[];
        return <li key={event.id}>
          <strong>{event.event_type==='CREATED'?'Visit created':statusChanged&&status?status:'Visit updated'}</strong>
          <small>{event.actor_name||'Team member'} · <time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</time></small>
          {outcome&&<p>{outcome}</p>}
          {notes.filter(note=>note!==outcome).map((note,index)=><p key={index}><span className="muted">Technician’s note:</span> {note}</p>)}
        </li>;
      })}
    </ol>}
  </section>;
}

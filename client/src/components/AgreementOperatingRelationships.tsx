import {useEffect, useState, type FormEvent} from 'react';
import {ApiRequestError, apiGet, apiPost, getActiveOrganizationId} from '@/lib/api';
import {listParties, type Party} from '@/lib/operational-api';

const labels={PAYER:'Payer',SERVICE_CONTACT:'Service contact',END_USER:'End user'};
type Role=keyof typeof labels;
type Contact={revision:number;party_id:string|null;party_label:string|null};
type Relationships={organizationId:string;editable:boolean;relationships:{role:Role;current:Contact|null}[]};
const notReleased=(error:unknown)=>error instanceof ApiRequestError&&error.code==='AGREEMENT_RELATIONSHIPS_NOT_RELEASED';
const unavailableMessage='Agreement roles are not available in this deployment yet.';
const PAYER_CHANGED='enerlectra:agreement-payer-changed';
type PayerChanged={organizationId:string;agreementId:string};
const checkOrg=(expected:string|null,result:{organizationId:string})=>!!expected&&result.organizationId===expected&&getActiveOrganizationId()===expected;

export default function AgreementOperatingRelationships({id}:{id:string}){
  const path='/capability-operations/contracts/'+encodeURIComponent(id)+'/operating-relationships';
  const [open,setOpen]=useState(false),[data,setData]=useState<Relationships|null>(null),[reload,setReload]=useState(0);
  const [role,setRole]=useState<Role>('SERVICE_CONTACT'),[query,setQuery]=useState(''),[options,setOptions]=useState<Party[]>([]);
  const [person,setPerson]=useState(''),[reference,setReference]=useState(''),[busy,setBusy]=useState(false),[searching,setSearching]=useState(false);
  const [readError,setReadError]=useState(''),[editError,setEditError]=useState(''),[notice,setNotice]=useState('');
  useEffect(()=>{
    if(!open)return;
    let alive=true;const org=getActiveOrganizationId();
    setData(null);setReadError('');
    void apiGet<Relationships>(path).then(view=>{if(alive&&checkOrg(org,view))setData(view);})
      .catch(error=>{if(alive&&getActiveOrganizationId()===org)setReadError(notReleased(error)?unavailableMessage:'Agreement relationships could not be loaded.');});
    return()=>{alive=false;};
  },[open,path,reload]);
  const current=data?.relationships.find(x=>x.role===role)?.current;
  async function search(event:FormEvent){
    event.preventDefault();const org=getActiveOrganizationId();
    setOptions([]);setPerson('');setSearching(true);setEditError('');setNotice('');
    try{
      const result=await listParties(query);
      if(checkOrg(org,result)){
        setOptions(result.parties);
        if(!result.parties.length)setNotice('No matching people or organisations. Try another name.');
      }
    }catch{if(getActiveOrganizationId()===org)setEditError('Could not search the relationship directory.');}
    finally{setSearching(false);}
  }
  async function save(event:FormEvent){
    event.preventDefault();
    const org=getActiveOrganizationId();
    if(!data||!checkOrg(org,data)||busy||!person||!reference.trim())return;
    setBusy(true);setEditError('');setNotice('');
    try{
      const result=await apiPost<{organizationId:string;role:Role;current:Contact}>(path,{
        role,partyId:person==='REMOVE'?null:person,reference:reference.trim(),expectedRevision:current?.revision??0,
      });
      if(!checkOrg(org,result))return;
      setData(prev=>prev&&({...prev,relationships:prev.relationships.map(x=>x.role===result.role?result:x)}));
      if(result.role==='PAYER')window.dispatchEvent(new CustomEvent<PayerChanged>(PAYER_CHANGED,{detail:{organizationId:result.organizationId,agreementId:id}}));
      setPerson('');setReference('');setNotice(labels[role]+' updated for this agreement.');
    }catch(e){
      if(getActiveOrganizationId()===org)setEditError(e instanceof Error?e.message.replace(/\s*\([A-Z_]+\)$/,''):'Could not save this relationship.');
    }finally{setBusy(false);}
  }
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>People on this agreement</summary>
    {open&&<div className="form-stack">
      <p className="muted">Choose an existing person for each role that matters. These relationships do not grant app access or permission to send anything.</p>
      {readError?<p role="alert">{readError} {readError!==unavailableMessage&&<button type="button" className="button button-light" onClick={()=>setReload(n=>n+1)}>Try again</button>}</p>
        :!data?<p role="status">Loading agreement relationships…</p>:<>
          <dl>{data.relationships.map(x=><div key={x.role}><dt>{labels[x.role]}</dt><dd>{x.current?.party_label??'Not confirmed'}</dd></div>)}</dl>
          {data.editable&&<>
            <label className="field-wrap"><span className="field-label">Role to update</span>
              <select className="field" value={role} disabled={busy||searching} onChange={event=>{setRole(event.target.value as Role);setPerson('');setReference('');setEditError('');setNotice('');}}>
                {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <form onSubmit={event=>void search(event)} className="form-stack">
              <label className="field-wrap"><span className="field-label">Find a person or organisation</span>
                <input className="field" value={query} maxLength={120} disabled={busy||searching} onChange={event=>setQuery(event.target.value)} />
              </label><button className="button button-light" disabled={!query.trim()||searching||busy}>{searching?'Searching…':'Find'}</button>
            </form>
            <form className="form-stack" onSubmit={event=>void save(event)}>
              <label className="field-wrap"><span className="field-label">Person or organisation for {labels[role].toLowerCase()}</span>
                <select className="field" value={person} disabled={busy||searching} onChange={event=>setPerson(event.target.value)}>
                  <option value="">Choose a match</option>{options.map(p=><option key={p.id} value={p.id}>{p.display_name}{p.external_ref?' · '+p.external_ref:''}</option>)}
                  {current?.party_id&&<option value="REMOVE">Remove this relationship</option>}
                </select>
              </label>
              <label className="field-wrap"><span className="field-label">Confirmation reference</span>
                <input className="field" maxLength={300} required value={reference} disabled={busy} onChange={event=>setReference(event.target.value)} placeholder="Agreement section or confirmed instruction reference" />
              </label>
              <button className="button button-dark" disabled={busy||searching||!person||!reference.trim()}>{busy?'Saving…':'Save relationship'}</button>
            </form>
            {editError&&<p role="alert">{editError} <button type="button" className="button button-light" onClick={()=>setReload(n=>n+1)}>Reload saved relationships</button></p>}
            {notice&&<p role="status">{notice}</p>}
          </>}
        </>}
    </div>}
  </details>;
}

const messages:Record<string,string>={
  NO_SCOPED_AGREEMENT:'No active agreement matches both this customer and site.',
  AMBIGUOUS_AGREEMENT:'Several active agreements match. Verify the agreement before choosing a contact.',
  NO_CONFIRMED_CONTACT:'The matching agreement does not name a confirmed service contact.',
  CLOSED:'This closed record does not use current contact details.',
};
export function AgreementCaseContact({capability,id}:{capability:string;id:string}){
  const [open,setOpen]=useState(false),[result,setResult]=useState(''),[retry,setRetry]=useState(0),[failed,setFailed]=useState(false);
  useEffect(()=>{
    if(!open)return;
    let alive=true;const org=getActiveOrganizationId();
    setFailed(false);setResult('');
    void apiGet<{organizationId:string;status:string;contact:Contact|null}>('/capability-operations/'+capability+'/records/'+encodeURIComponent(id)+'/agreement-service-contact')
      .then(r=>{if(alive&&checkOrg(org,r))setResult(r.contact?.party_label??messages[r.status]??'No confirmed service contact.');})
      .catch(error=>{if(alive&&getActiveOrganizationId()===org){
        const code=error instanceof ApiRequestError?error.code:'';
        if(notReleased(error))setResult(unavailableMessage);
        else if(code==='AGREEMENT_RELATIONSHIP_DISABLED')setResult('Contracts are not switched on for this business, so there is no agreement to check.');
        else if(code==='AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED')setResult('Only the person handling this case, or someone who assigns work, can see the agreement contact.');
        else setFailed(true);}});
    return()=>{alive=false;};
  },[capability,id,open,retry]);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}><summary>Agreement service contact</summary>
    {open&&(failed?<p role="alert">Could not confirm the service contact. <button type="button" className="button button-light" onClick={()=>setRetry(n=>n+1)}>Try again</button></p>
      :<p role="status">{result||'Checking the agreement…'}</p>)}
  </details>;
}

export function AgreementExpectedPayer({id}:{id:string}){
  const [open,setOpen]=useState(false),[revision,invalidate]=useState(0);
  const [result,setResult]=useState<{key:string;label?:string;failed?:boolean}>();
  const org=getActiveOrganizationId();
  const key=JSON.stringify([org,id,revision]);
  const visible=result?.key===key?result:undefined;

  useEffect(()=>{
    const refresh=()=>invalidate(n=>n+1);
    const payerChanged=(event:Event)=>{
      const change=(event as CustomEvent<PayerChanged>).detail;
      if(change?.agreementId===id&&change.organizationId===getActiveOrganizationId())refresh();
    };
    window.addEventListener(PAYER_CHANGED,payerChanged);
    window.addEventListener('enerlectra:organization-changed',refresh);
    return()=>{
      window.removeEventListener(PAYER_CHANGED,payerChanged);
      window.removeEventListener('enerlectra:organization-changed',refresh);
    };
  },[id]);

  useEffect(()=>{
    if(!open||!org)return;
    let alive=true;
    void apiGet<{organizationId:string;payer:Contact|null}>('/capability-operations/contracts/'+encodeURIComponent(id)+'/expected-payer')
      .then(r=>{if(alive&&checkOrg(org,r))setResult({key,label:r.payer?.party_label??'No payer confirmed for an active agreement.'});})
      .catch(error=>{if(alive&&getActiveOrganizationId()===org)setResult(notReleased(error)?{key,label:unavailableMessage}:{key,failed:true});});
    return()=>{alive=false;};
  },[id,org,key,open]);
  return <details onToggle={event=>{setOpen(event.currentTarget.open);if(event.currentTarget.open)invalidate(n=>n+1);}}><summary>Expected payer on this agreement</summary>
    {open&&(visible?.failed?<p role="alert">Could not confirm the expected payer. <button type="button" className="button button-light" onClick={()=>invalidate(n=>n+1)}>Try again</button></p>
      :<><p role="status">{!org?'Choose an organisation to check the agreement.':visible?.label??'Checking the agreement…'}</p><p className="muted">This is not proof of who paid or that a payment settled.</p></>)}
  </details>;
}

import { FormEvent,useCallback,useEffect,useState } from 'react';
import { supabase } from '@/lib/supabase';
import { getActiveOrganizationId } from '@/lib/api';
import toast from 'react-hot-toast';

type Person={actor_id:string;display_name:string|null;email:string|null};
type Team={id:string;name:string;description:string|null;status:'ACTIVE'|'ARCHIVED';organization_team_memberships:{id:string;actor_id:string;membership_role:'LEAD'|'MEMBER';status:string;actors:Person|null}[]};
async function request<T>(base:string,path:string,init:RequestInit={}):Promise<T>{
 const {data}=await supabase.auth.getSession();const token=data.session?.access_token;if(!token)throw new Error('Your session expired. Sign in again.');
 const response=await fetch(base+path,{...init,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Organization-ID':getActiveOrganizationId()||'',...(init.headers||{})}});
 const body=await response.json();if(!response.ok)throw new Error(body?.code||body?.error||'Team request failed');return body as T;
}
export default function OrganizationTeamsSettings({onChanged}:{onChanged?:()=>void}={}){
 const [teams,setTeams]=useState<Team[]>([]);const [people,setPeople]=useState<Person[]>([]);const [canManage,setCanManage]=useState(false);
 const [name,setName]=useState('');const [description,setDescription]=useState('');const [busy,setBusy]=useState(true);const [saving,setSaving]=useState(false);
 const load=useCallback(async()=>{setBusy(true);try{
  const [result,directory]=await Promise.all([
   request<{teams:Team[];canManage:boolean}>('/api/organization/teams',''),
   request<{members:{actorId:string;name:string|null;email:string|null;membershipStatus:string}[]}>('/api/organization/members','')
  ]);
  setTeams(result.teams||[]);setCanManage(result.canManage);
  setPeople((directory.members||[]).filter(m=>m.membershipStatus==='ACTIVE').map(m=>({actor_id:m.actorId,display_name:m.name,email:m.email})));
 }catch(error){toast.error(error instanceof Error?error.message:'Could not load teams');}finally{setBusy(false);}},[]);
 useEffect(()=>{void load();},[load]);
 const create=async(event:FormEvent)=>{event.preventDefault();setSaving(true);try{await request('/api/organization/teams','',{method:'POST',body:JSON.stringify({name,description})});setName('');setDescription('');toast.success('Team created');await load();onChanged?.();}catch(error){toast.error(error instanceof Error?error.message:'Could not create team');}finally{setSaving(false);}};
 const updateTeam=async(team:Team,patch:Record<string,string>)=>{try{await request('/api/organization/teams','/'+team.id,{method:'PATCH',body:JSON.stringify(patch)});toast.success('Team updated');await load();onChanged?.();}catch(error){toast.error(error instanceof Error?error.message:'Could not update team');}};
 const setMember=async(team:Team,actorId:string,operation:string,membershipRole='MEMBER')=>{try{await request('/api/organization/teams','/'+team.id+'/members',{method:'POST',body:JSON.stringify({actorId,operation,membershipRole})});toast.success(operation==='REMOVE'?'Member removed':'Team membership saved');await load();}catch(error){toast.error(error instanceof Error?error.message:'Could not update team membership');}};
 return <section className="panel people-settings"><div className="eyebrow">TEAM STRUCTURE</div><h2>Teams</h2><p className="muted">Organise active members into operational teams. Team membership does not grant additional organisation permissions.</p>
 {canManage&&<form className="form-stack" onSubmit={create}><label className="field-wrap"><span className="field-label">Team name</span><input className="field" value={name} onChange={e=>setName(e.target.value)} maxLength={100} required placeholder="e.g. Installation team"/></label><label className="field-wrap"><span className="field-label">Description</span><textarea className="field" rows={2} value={description} onChange={e=>setDescription(e.target.value)} maxLength={1000} placeholder="Team responsibilities and coverage"/></label><button className="button button-dark" disabled={saving||!name.trim()}>{saving?'Creating…':'Create team'}</button></form>}
 {busy?<p className="muted">Loading teams…</p>:teams.length===0?<p className="muted">No teams have been created.</p>:<div className="member-list">{teams.map(team=><article className="member-row" key={team.id}><div style={{width:'100%'}}><div className="panel-head"><div><b>{team.name}</b><p className="muted">{team.description||'No description'} · {team.status}</p></div>{canManage&&<button type="button" className="button button-light" disabled={team.status==='ARCHIVED'} onClick={()=>{const next=window.prompt('Rename team',team.name);if(next?.trim())void updateTeam(team,{name:next.trim()});}}>Rename</button>}</div>
 {canManage&&team.status==='ACTIVE'&&<label className="field-wrap"><span className="field-label">Add organisation member</span><select className="field" defaultValue="" onChange={e=>{if(e.target.value)void setMember(team,e.target.value,'ADD');e.target.value='';}}><option value="">Select a member…</option>{people.filter(p=>!team.organization_team_memberships.some(m=>m.actor_id===p.actor_id&&m.status==='ACTIVE')).map(p=><option key={p.actor_id} value={p.actor_id}>{p.display_name||p.email||p.actor_id}</option>)}</select></label>}
 <div className="member-list">{team.organization_team_memberships.filter(m=>m.status==='ACTIVE').map(member=><div className="member-row" key={member.id}><div><b>{member.actors?.display_name||member.actors?.email||'Organisation member'}</b><p className="muted">{member.membership_role}</p></div>{canManage&&<><select className="field" aria-label="Team role" value={member.membership_role} onChange={e=>void setMember(team,member.actor_id,'ROLE',e.target.value)}><option value="MEMBER">Member</option><option value="LEAD">Team lead</option></select><button type="button" className="button button-light" onClick={()=>void setMember(team,member.actor_id,'REMOVE')}>Remove</button></>}</div>)}</div>
 {canManage&&team.status==='ACTIVE'&&<button type="button" className="button button-light" onClick={()=>{if(window.confirm('Archive '+team.name+'?'))void updateTeam(team,{status:'ARCHIVED'});}}>Archive team</button>}</div></article>)}</div>}
 </section>;
}

import {useNativeRecordEdit} from '@/lib/native-record-edit-boundary';
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';
import { assignInstallationCrew, listAssignableWorkTeams, type InstallationCrewAssignment, type OrganizationWorkTeam } from '@/lib/operational-api';

type Props={installationId:string;status:string;details?:unknown;canAssign:boolean;canCreateTeam:boolean;onChanged:()=>void};
export default function InstallationCrewAssignment({installationId,status,details,canAssign,canCreateTeam,onChanged}:Props){
 const value=details&&typeof details==='object'?details as Record<string,unknown>:{};
 const current=value.crewAssignment&&typeof value.crewAssignment==='object'?value.crewAssignment as InstallationCrewAssignment:null;
 const history=useMemo(()=>Array.isArray(value.crewAssignments)?value.crewAssignments as InstallationCrewAssignment[]:[],[value.crewAssignments]);
 const [teams,setTeams]=useState<OrganizationWorkTeam[]>([]),[teamId,setTeamId]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
 useNativeRecordEdit(busy||Boolean(reason.trim())||Boolean(teamId&&teamId!==teams[0]?.id));
 const canChange=canAssign&&!['INSTALLED','CANCELLED'].includes(status);
 useEffect(()=>{if(!canAssign)return;let active=true;setLoading(true);void listAssignableWorkTeams().then(result=>{if(active){setTeams(result.teams||[]);setTeamId(current=>current||result.teams?.[0]?.id||'');}}).catch(error=>{if(active)toast.error(error instanceof Error?error.message:'Could not load active crews.');}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[canAssign]);
 const submit=async()=>{if(!teamId||(current&&!reason.trim()))return;setBusy(true);try{await assignInstallationCrew(installationId,{teamId,reason:reason.trim()||'Assigned to this installation'});toast.success('Installation crew assigned.');setReason('');setTeamId(teams[0]?.id||'');await onChanged();}catch(error){toast.error(error instanceof Error?error.message:'Could not assign this crew.');}finally{setBusy(false);}};
 return <section className="panel form-stack" aria-label="Installation crew assignment"><div><div className="eyebrow">INSTALLATION CREW</div><h4>Assign a team</h4></div>
  {current?<div className="native-work-main"><b>{current.teamName}</b><small>{current.memberIds.length} active team members · assigned {new Date(current.assignedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small><p>{current.reason}</p></div>:<p className="muted">No crew is assigned yet.</p>}
  {history.length>1&&<details><summary>Previous crew assignments ({history.length-1})</summary><ol>{history.slice(0,-1).reverse().map(item=><li key={item.id}><b>{item.teamName}</b><span>{new Date(item.assignedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {item.reason}</span></li>)}</ol></details>}
  {canChange&&(teams.length? <div className="form-stack"><label className="field-wrap"><span className="field-label">Crew</span><select className="field" value={teamId} onChange={event=>setTeamId(event.target.value)}>{teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}</select></label>{current&&<label className="field-wrap"><span className="field-label">Why change the crew? *</span><input className="field" maxLength={500} value={reason} onChange={event=>setReason(event.target.value)} placeholder="For example, the first crew is on another site"/></label>}<button className="button button-light" type="button" disabled={busy||loading||!teamId||Boolean(current&&!reason.trim())} onClick={()=>void submit()}>{busy?'Assigning…':current?'Change assigned crew':'Assign crew'}</button></div>:<p className="muted">{loading?'Loading crews…':<>There is no team to choose yet. {canCreateTeam?<Link to="/workspace/settings/people">Create a team and add its members</Link>:'Ask an owner or manager to create one'}.</>}</p>)}
 </section>;
}

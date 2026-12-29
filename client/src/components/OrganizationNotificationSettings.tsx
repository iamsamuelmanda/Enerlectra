import { useCallback, useEffect, useState } from 'react';
import { Lock, RefreshCw } from 'lucide-react';
import { apiGet, apiPut } from '@/lib/api';
import PhoneAlerts from './PhoneAlerts';
type Preference = { notificationType: string; enabled: boolean; mandatory: boolean };
const LABELS: Record<string,{title:string;description:string}> = {
  TRUSTED_EVENT_REVIEW_STARTED:{title:'Ellie is looking into something',description:'When Ellie starts looking at something that happened, like a payment or an alert.'},
  SCHEDULED_OPERATIONAL_REVIEW_STARTED:{title:'Ellie’s regular check has started',description:'When Ellie starts one of her scheduled checks of the business.'},
  ELLIE_APPROVAL_REQUIRED:{title:'Ellie needs your approval',description:'When Ellie wants to do something that needs a yes from you.'},
  ELLIE_REVIEW_COMPLETED:{title:'Ellie finished a check',description:'When Ellie finishes looking into something.'},
  ELLIE_REVIEW_FAILED:{title:'Ellie couldn’t finish a check',description:'When something stopped Ellie and it needs a look.'},
  ELLIE_REVIEW_RECOVERY_REQUIRED:{title:'Something needs fixing',description:'When a job Ellie was running stopped part-way and someone must step in.'},
  CONTRACT_ACTION_DUE:{title:'Contract deadlines',description:'A day before something agreed in a contract is due, and when it is late.'},
  WARRANTY_EXPIRY:{title:'Warranties ending soon',description:'30, 14 and 7 days before an equipment warranty ends, and on the day.'},
  EQUIPMENT_ALERT:{title:'Equipment alerts',description:'When monitoring reports a problem with equipment you can see.'},
  PORTFOLIO_REPORT_DELIVERED:{title:'Report reminders',description:'When it is time to run a saved report.'},
  COLLECTIONS_OVERDUE:{title:'Overdue payments',description:'When a customer’s payment is late, and again after 7 and 30 days.'},
  VISIT_ASSIGNED:{title:'Your visits',description:'When a visit is given to you, moved, cancelled or given to someone else.'},
  VERIFIED_OPERATIONAL_OUTCOME:{title:'Work confirmed done',description:'When finished work has been checked and confirmed.'},
};
export default function OrganizationNotificationSettings(){
  const [preferences,setPreferences]=useState<Preference[]>([]);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const load=useCallback(async()=>{
    setLoading(true);setError('');setSuccess('');
    try{const result=await apiGet<{preferences:Preference[]}>('/intelligence/ellie/notifications/preferences');setPreferences(result.preferences??[]);}
    catch(cause){setError(cause instanceof Error?cause.message:'Your notification choices could not be loaded.');}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{void load();},[load]);
  const toggle=(notificationType:string,enabled:boolean)=>{setPreferences(current=>current.map(item=>item.notificationType===notificationType&&!item.mandatory?{...item,enabled}:item));setSuccess('');};
  const save=async()=>{
    setSaving(true);setError('');setSuccess('');
    try{const result=await apiPut<{preferences:Preference[]}>('/intelligence/ellie/notifications/preferences',{preferences:preferences.map(({notificationType,enabled})=>({notificationType,enabled}))});setPreferences(result.preferences??[]);setSuccess('Saved.');}
    catch(cause){setError(cause instanceof Error?cause.message:'Your notification choices could not be saved.');}
    finally{setSaving(false);}
  };
  return <section className="panel settings-single-column">
    <p className="muted">Choose what you’re told about. This only changes your own feed.</p>
    <div className="notice"><Lock size={15}/> Approvals, checks Ellie couldn’t finish and things that need fixing always stay on, so nothing important is missed.</div>
    <PhoneAlerts/>
    {loading?<p className="muted">Loading notification preferences…</p>:<>
      {error?<div className="notice" role="alert">{/^[A-Z_]+$/.test(error)?'Your notification choices could not be loaded.':error}</div>:null}{success?<div className="notice">{success}</div>:null}
      <div className="settings-list">{preferences.map(item=><label className="settings-row" key={item.notificationType}>
        <span><b>{LABELS[item.notificationType]?.title??item.notificationType}</b><small>{LABELS[item.notificationType]?.description??''}</small></span>
        <span className="settings-toggle"><input type="checkbox" checked={item.enabled} disabled={saving||item.mandatory} onChange={event=>toggle(item.notificationType,event.target.checked)} aria-label={'Enable '+(LABELS[item.notificationType]?.title??item.notificationType)}/><span>{item.mandatory?'Always on':item.enabled?'On':'Off'}</span></span>
      </label>)}</div>
      <div className="button-row"><button type="button" className="button button-dark" disabled={saving||loading} onClick={()=>void save()}>{saving?'Saving…':'Save'}</button><button type="button" className="button button-light" disabled={saving} onClick={()=>void load()}><RefreshCw size={14}/> Reload</button></div>
    </>}
  </section>;
}

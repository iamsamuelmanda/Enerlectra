import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { defaultPersonalPreferences, formatUserDateTime, readPersonalPreferences, type PersonalPreferences } from '@/lib/personal-preferences';
import { MAX_NAME_LENGTH, personName } from '@/lib/person-name';
import toast from 'react-hot-toast';

export default function PersonalPreferencesSettings() {
  const [preferences,setPreferences]=useState<PersonalPreferences>(defaultPersonalPreferences());
  const [busy,setBusy]=useState(true);
  const [saving,setSaving]=useState(false);
  const [timeZoneInput,setTimeZoneInput]=useState(preferences.timeZone);
  const [validationError,setValidationError]=useState('');
  const [name,setName]=useState('');
  const load=useCallback(async()=>{
    setBusy(true);
    try{
      const {data,error}=await supabase.auth.getUser();
      if(error)throw error;
      const next=readPersonalPreferences(data.user?.user_metadata);
      setPreferences(next);setTimeZoneInput(next.timeZone);setName(personName(data.user?.user_metadata));
    }catch(error){toast.error(error instanceof Error?error.message:'Could not load personal preferences');}
    finally{setBusy(false);}
  },[]);
  useEffect(()=>{void load();},[load]);
  const save=async()=>{
    let normalized=timeZoneInput.trim();
    try{new Intl.DateTimeFormat('en',{timeZone:normalized});}
    catch{setValidationError('Enter a valid IANA time zone, for example Africa/Lusaka or UTC.');return;}
    setValidationError('');setSaving(true);
    try{
      const {data,error}=await supabase.auth.getUser();if(error||!data.user)throw error||new Error('Sign in again to update preferences.');
      const next={timeZone:normalized,hourCycle:preferences.hourCycle};
      const {error:updateError}=await supabase.auth.updateUser({data:{...(data.user.user_metadata||{}),...(name.trim()?{full_name:name.trim()}:{}),enerlectra_preferences:next}});
      if(updateError)throw updateError;
      setPreferences(next);toast.success('Personal preferences saved.');
    }catch(error){toast.error(error instanceof Error?error.message:'Could not save preferences');}
    finally{setSaving(false);}
  };
  const useDeviceZone=()=>{const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';setTimeZoneInput(zone);setValidationError('');};
  return <section className="panel settings-single-column">
    <label className="field-wrap"><span className="field-label">Your name</span><input className="field" value={name} onChange={e=>setName(e.target.value)} maxLength={MAX_NAME_LENGTH} autoComplete="name" disabled={busy}/><small className="muted">Your team sees this next to the work you do.</small></label>
    <p className="muted">How dates and times are shown to you. This never changes anyone’s permissions.</p>
    <label className="field-wrap"><span className="field-label">Time zone</span><input className="field" value={timeZoneInput} onChange={e=>setTimeZoneInput(e.target.value)} placeholder="Africa/Lusaka" disabled={busy}/></label>
    <button type="button" className="button button-light" onClick={useDeviceZone} disabled={busy}>Use this device's time zone</button>
    {validationError?<p className="field-error" role="alert">{validationError}</p>:null}
    <fieldset className="settings-preference-fieldset"><legend>Clock format</legend>
      <label><input type="radio" name="hourCycle" checked={preferences.hourCycle==='h23'} onChange={()=>setPreferences(p=>({...p,hourCycle:'h23'}))}/> 24-hour (14:30)</label>
      <label><input type="radio" name="hourCycle" checked={preferences.hourCycle==='h12'} onChange={()=>setPreferences(p=>({...p,hourCycle:'h12'}))}/> 12-hour (2:30 PM)</label>
    </fieldset>
    <div className="notice">Preview: {formatUserDateTime(new Date(),{timeZone:timeZoneInput||preferences.timeZone,hourCycle:preferences.hourCycle})}</div>
    <button type="button" className="button button-dark" onClick={()=>void save()} disabled={busy||saving}>{saving?'Saving…':'Save preferences'}</button>
  </section>;
}

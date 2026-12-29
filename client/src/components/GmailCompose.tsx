import {useRef,useState} from 'react';
import type {FormEvent} from 'react';
import {apiGet,apiPost,type ApiWriteScope} from '@/lib/api';
import {MailPlus,Send} from 'lucide-react';

export default function GmailCompose({scope,connectionId,replyToId,onSent,startingText='',label}:{scope:ApiWriteScope;connectionId:string;replyToId?:string;onSent:()=>unknown;startingText?:string;label?:string}){
  const [open,setOpen]=useState(false),[to,setTo]=useState(''),[subject,setSubject]=useState(''),[body,setBody]=useState('');
  const [busy,setBusy]=useState(false),[feedback,setFeedback]=useState(''),[finished,setFinished]=useState(false);
  const inFlight=useRef(false),attempt=useRef('');
  const path='/communications/gmail/'+encodeURIComponent(connectionId);
  async function begin(){
    setFeedback('');setFinished(false);setBody(startingText);setTo('');setSubject('');attempt.current=crypto.randomUUID();
    if(!replyToId){setOpen(true);return;}
    setBusy(true);
    try{const r=await apiGet<{to:string;subject:string}>(path+'/reply/'+encodeURIComponent(replyToId));setTo(r.to);setSubject(r.subject);setOpen(true);}
    catch(e){setFeedback(e instanceof Error?e.message:'Could not verify who to reply to.');}
    finally{setBusy(false);}
  }
  async function submit(e:FormEvent){
    e.preventDefault();
    if(inFlight.current||finished||!to.trim()||!body.trim())return;
    inFlight.current=true;setBusy(true);setFeedback('');
    try{
      const result=await apiPost<{message:{delivery_status:string}}>(path+'/send',{attemptId:attempt.current,to,subject,body,...(replyToId?{replyToId}:{})},scope);
      setFinished(true);
      setFeedback(result.message.delivery_status==='SENT'?'Email sent.':result.message.delivery_status==='FAILED'?'Gmail rejected the email. It was not sent.':'Gmail could not confirm sending. Check Sent before sending again.');
      // A sent email closes the form; the message itself is now in the list.
      if(result.message.delivery_status==='SENT')setOpen(false);
      await onSent();
    }catch(e){
      // Keep the same attempt key and contents: retrying only checks the recorded outcome.
      setFinished(true);
      setFeedback((e instanceof Error?e.message:'Could not confirm the email.')+' Check Sent before composing the same email again.');
    }finally{inFlight.current=false;setBusy(false);}
  }
  if(!open)return <div><button className="button button-light" type="button" onClick={()=>void begin()} disabled={busy}><MailPlus size={16}/>{busy?'Checking…':label??(replyToId?'Reply':'Write email')}</button>{feedback&&<p role={finished?'status':'alert'}>{feedback}</p>}</div>;
  return <form className="form-stack" onSubmit={submit} aria-label={replyToId?'Reply to email':'Write email'}>
    <label className="field-wrap"><span className="field-label">To (email address)</span><input className="field" type="email" required value={to} readOnly={Boolean(replyToId)||finished||busy} onChange={e=>setTo(e.target.value)}/></label>
    <label className="field-wrap"><span className="field-label">Subject</span><input className="field" value={subject} maxLength={200} readOnly={Boolean(replyToId)||finished||busy} onChange={e=>setSubject(e.target.value)}/></label>
    <label className="field-wrap"><span className="field-label">Message</span><textarea className="field" rows={startingText?12:5} required value={body} maxLength={20000} readOnly={finished||busy} onChange={e=>setBody(e.target.value)}/></label>
    <div className="connection-actions"><button type="submit" className="button button-dark" disabled={busy||finished||!to.trim()||!body.trim()}>{busy?'Sending…':'Send email'} <Send size={15}/></button><button type="button" className="button button-light" disabled={busy} onClick={()=>setOpen(false)}>{finished?'Close':'Cancel'}</button></div>
    {feedback&&<p role="status">{feedback}</p>}
  </form>;
}

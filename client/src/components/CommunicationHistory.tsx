import GmailCompose from './GmailCompose';
import ResourcePicker from './ResourcePicker';
import {GmailOwnerRoutingCues} from './GmailSupportRouting';
import { confirmWhatsAppReply, resumeWhatsAppReply } from '@/lib/whatsapp-reply-attempt';
import ConnectedMessageSupportCases from './ConnectedMessageSupportCases';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Activity, ArrowDownLeft, ArrowUpRight, RefreshCw, Send, Link2, AlertCircle, CheckCircle2, Paperclip } from 'lucide-react';
import { ApiRequestError, apiGet, apiPost, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { subscribeToVisibleRecordReads } from '@/lib/visible-record-revalidation';
import { createPartyEngagement, listCustomers, listParties, listPartyEngagements, type Customer, type Party, type PartyEngagement, type WorkspaceCapability } from '@/lib/operational-api';

type Message = {
  id:string; connection_id:string|null; contact_id:string|null; channel:string; direction:string; message_type:string; text_body:string|null;
  delivery_status:string; occurred_at:string; provenance:Record<string,unknown>; content?: { subject?: unknown; from?: unknown; to?: unknown; cc?: unknown; attachments?: unknown };
  contact:{id:string;channel:string;display_name:string|null;external_contact_id:string;verification_status:string;customer_id:string|null;customer?:{id:string;name:string}|null}|null;
};
type Contact = { id:string; connection_id:string|null; channel:string; external_contact_id:string; display_name:string|null; customer_id:string|null; verification_status:string; metadata:Record<string,unknown> };
type MessagePage = { messages:Message[]; nextBefore:string|null };
type ContactList = { contacts:Contact[] };
type MessageContact = NonNullable<Message['contact']>;
type GmailSyncFeedback = { kind: 'confirmed' | 'partial' | 'access' | 'unconfirmed'; message: string };
const googleAccessCodes = new Set([
  'CREDENTIAL_EXPIRED', 'CREDENTIAL_REVOKED', 'INTEGRATION_CREDENTIALS_MISSING',
  'INTEGRATION_AUTHORIZATION_PENDING', 'GOOGLE_REFRESH_TOKEN_MISSING', 'GOOGLE_REFRESH_TOKEN_REQUIRED', 'INTEGRATION_CREDENTIAL_REFERENCE_MISSING',
  'GOOGLE_GMAIL_READ_SCOPE_REQUIRED', 'CONNECTOR_READ_SCOPE_NOT_GRANTED',
]);

const whatsappAddress = /^wa:[1-9][0-9]{7,14}$/;

export default function CommunicationHistory({permissions,inbox,scope,relationshipsOnly=false,canManage=false,onSyncComplete}:{permissions:string[];inbox?:WorkspaceCapability;scope?:ApiWriteScope;relationshipsOnly?:boolean;canManage?:boolean;onSyncComplete?:(status:string)=>Promise<unknown>|unknown}) {
  const [messages,setMessages]=useState<Message[]>([]);
  const [syncing,setSyncing]=useState(false);
  const syncInProgress=useRef(false);
  const lastSyncStarted=useRef(0);
  const automaticCheck=useRef<()=>Promise<void>>(async()=>{});
  const olderPagesLoaded=useRef(false);
  const [gmailFeedback,setGmailFeedback]=useState<GmailSyncFeedback|null>(null);
  const [emailQuery,setEmailQuery]=useState('');
  const [contacts,setContacts]=useState<Contact[]>([]);
  const [whatsappContacts,setWhatsappContacts]=useState<Contact[]>([]);
  const [discoveredContacts,setDiscoveredContacts]=useState<ReadonlyMap<string,MessageContact>>(new Map());
  const [whatsappContactId,setWhatsappContactId]=useState('');
  const [whatsappText,setWhatsappText]=useState('');
  const [sendingWhatsApp,setSendingWhatsApp]=useState(false);
  const [customers,setCustomers]=useState<Customer[]>([]);
  const [parties,setParties]=useState<Party[]>([]);
  const [engagements,setEngagements]=useState<PartyEngagement[]>([]);
  const [nextBefore,setNextBefore]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [contactFilter,setContactFilter]=useState('');
  const sendingAttempt = useRef(false);
  const [loadingEarlier,setLoadingEarlier]=useState(false);
  const [error,setError]=useState('');
  const [historyError,setHistoryError]=useState('');
  const [notice,setNotice]=useState('');
  const [channel,setChannel]=useState('PHONE');
  const [direction,setDirection]=useState('INBOUND');
  const [messageType,setMessageType]=useState('CALL_NOTE');
  const [manualPartyId,setManualPartyId]=useState('');
  const [linkCustomerIds,setLinkCustomerIds]=useState<Record<string,string>>({});
  const [textBody,setTextBody]=useState('');
  const [occurredAt,setOccurredAt]=useState('');
  const [saving,setSaving]=useState(false);
  const [linking,setLinking]=useState('');
  const [reviewOpen,setReviewOpen]=useState(false);
  const [reviewSearch,setReviewSearch]=useState('');
  const [activeReviewContact,setActiveReviewContact]=useState('');

  const canRead=permissions.includes('communication.read');
  const canWrite=permissions.includes('relationship.write')&&permissions.includes('relationship.read');
  const isWhatsAppInbox=Boolean(inbox&&!inbox.resourceKeys?.includes('gmail_messages'));
  const canLinkCustomers=!relationshipsOnly&&!isWhatsAppInbox&&permissions.includes('customer.write')&&permissions.includes('customer.read');
  const messageRequest = useRef(0);
  const connectionId = inbox?.connectionId;
  const isEmail=Boolean(inbox?.resourceKeys?.includes('gmail_messages'));
  const inboxChannel=isEmail?'EMAIL':'WHATSAPP';
  const canSendWhatsApp=!isEmail&&!relationshipsOnly&&permissions.includes('communication.send') && (!inbox || inbox.canReply === true && Boolean(scope?.userId && connectionId));
  const filters = connectionId ? '&channel='+inboxChannel+'&connectionId='+encodeURIComponent(connectionId) : '';
  // Directory entries are bounded; a readable page can reveal additional
  // threads. Retain those choices through navigation in this keyed inbox.
  const contactOptions = new Map<string, Pick<Contact,'id' | 'display_name' | 'external_contact_id'>>(discoveredContacts);
  for (const contact of whatsappContacts) contactOptions.set(contact.id, contact);
  const [replyWindow, setReplyWindow] = useState<{contactId:string; connectionId:string; receivedAt:number|null; verified:boolean; failed:boolean}>();
  const [replyWindowCheck,setReplyWindowCheck] = useState(0);
  const matchingReplyWindow = replyWindow?.contactId === contactFilter && replyWindow.connectionId === connectionId ? replyWindow : undefined;
  const latestIncomingAt = matchingReplyWindow?.receivedAt;
  const canReplyInThread = !inbox || (contactFilter && matchingReplyWindow && !matchingReplyWindow.failed &&
    typeof latestIncomingAt === 'number' && latestIncomingAt <= Date.now() && Date.now() - latestIncomingAt < 86400000);
  useEffect(()=>{
    if (!connectionId || !canRead || !canSendWhatsApp || !contactFilter) return;
    let stale = false;
    setReplyWindow(undefined);
    const suffix = filters + '&contactId=' + encodeURIComponent(contactFilter);
    // A history label is not send authority. Re-read current verification
    // from the exact scoped contact independently of the recent directory.
    void Promise.all([
      apiGet<ContactList>('/communications/contacts?' + suffix.slice(1)),
      apiGet<MessagePage>('/communications/messages?limit=1&direction=INBOUND'+suffix),
    ]).then(([directory, result])=>{
      const verified = directory.contacts.some(contact=>contact.id===contactFilter && contact.connection_id===connectionId
        && contact.channel==='WHATSAPP' && contact.verification_status==='VERIFIED' && whatsappAddress.test(contact.external_contact_id));
      const latest = result.messages.find(message=>message.contact_id===contactFilter && message.connection_id===connectionId
        && message.channel==='WHATSAPP' && message.direction==='INBOUND');
      if (!stale) setReplyWindow({contactId:contactFilter,connectionId,receivedAt:latest ? Date.parse(latest.occurred_at) : null,verified,failed:false});
    }).catch(()=>{if(!stale)setReplyWindow({contactId:contactFilter,connectionId,receivedAt:null,verified:false,failed:true});});
    return ()=>{stale=true;};
  },[connectionId,canRead,canSendWhatsApp,contactFilter,filters,replyWindowCheck]);

  const loadMessages=useCallback(async (before?:string,append=false)=>{
    if(!canRead||relationshipsOnly||(inbox&&!connectionId))return;
    const request=++messageRequest.current;
    setHistoryError('');
    if(append)setLoadingEarlier(true);else setLoading(true);
    try {
      const suffix=before?'&before='+encodeURIComponent(before):'';
      const result=await apiGet<MessagePage>('/communications/messages?limit=50'+filters+suffix+(contactFilter?'&contactId='+encodeURIComponent(contactFilter):''));
      if(request!==messageRequest.current)return;
      const scopedMessages = inbox ? result.messages.filter(message=>message.connection_id===connectionId
        && message.channel===inboxChannel && (!contactFilter || message.contact_id===contactFilter)) : result.messages;
      setMessages(current=>append?[...current,...scopedMessages]:scopedMessages);
      olderPagesLoaded.current=append;
      if (inbox) setDiscoveredContacts(current=>{
        const next = new Map(current);
        for (const message of scopedMessages) {
          const contact = message.contact;
          if (contact && contact.id===message.contact_id && contact.channel===inboxChannel) next.set(contact.id,contact);
        }
        return next;
      });
      setNextBefore(result.nextBefore);
    } catch(e) { if(request===messageRequest.current)setHistoryError(e instanceof ApiRequestError&&e.status===403?'Your role no longer has access to this conversation. Return to Home or ask your administrator.':e instanceof Error?e.message:'Could not load communication history'); }
    finally {if(request===messageRequest.current){setLoading(false);setLoadingEarlier(false);}}
  },[canRead,filters,contactFilter,relationshipsOnly,inbox,connectionId,inboxChannel]);

  const loadContacts=useCallback(async()=>{
    if(!canRead||!canLinkCustomers)return;
    try {
      const result=await apiGet<ContactList>('/communications/contacts?status=REVIEW'+filters);
      setContacts(result.contacts);
    } catch(e) {setError(e instanceof Error?e.message:'Could not load contact review queue');}
  },[canRead,canLinkCustomers,filters]);


  const loadWhatsAppContacts=useCallback(async()=>{
    if(isEmail||!canRead||(!inbox&&!canSendWhatsApp)||(inbox&&!connectionId))return;
    try {
      const result=await apiGet<ContactList>('/communications/contacts?channel=WHATSAPP'+(connectionId?'&connectionId='+encodeURIComponent(connectionId):''));
      const available=result.contacts.filter(contact=>Boolean(contact.connection_id)&&(!inbox||contact.connection_id===connectionId)&&contact.channel==='WHATSAPP'&&whatsappAddress.test(contact.external_contact_id));
      setWhatsappContacts(available);
      if(!inbox)setWhatsappContactId(current=>available.some(contact=>contact.id===current)?current:'');
    } catch(e) { setError(e instanceof Error?e.message:'Could not load WhatsApp recipients'); }
  },[canRead,canSendWhatsApp,inbox,connectionId,isEmail]);

  const loadCustomers=useCallback(async()=>{
    if(!canLinkCustomers)return;
    try {
      const result=await listCustomers({page:1,pageSize:100});
      setCustomers(result.customers??[]);
    } catch(e) {setError(e instanceof Error?e.message:'Could not load customer records');}
  },[canLinkCustomers]);

  const loadParties=useCallback(async()=>{
    if(!canWrite||inbox)return;
    try {
      const result=await listParties();
      setParties(result.parties??[]);
    } catch(e) {setError(e instanceof Error?e.message:'Could not load relationships');}
  },[canWrite,inbox]);

  const loadEngagements=useCallback(async()=>{
    if(inbox||!permissions.includes('relationship.read'))return;
    try {
      const result=await listPartyEngagements(50);
      setEngagements(result.engagements??[]);
    } catch(e) {setError(e instanceof Error?e.message:'Could not load recorded interactions');}
  },[permissions.join('|'),inbox]);

  useEffect(()=>{olderPagesLoaded.current=false;void loadMessages();},[loadMessages]);
  useEffect(()=>{void loadContacts();void loadCustomers();void loadParties();void loadEngagements();void loadWhatsAppContacts();},[loadContacts,loadCustomers,loadParties,loadEngagements,loadWhatsAppContacts]);

  async function refresh(){
    setError('');setNotice('');
    if (inbox && canSendWhatsApp && contactFilter) setReplyWindowCheck(value=>value+1);
    await Promise.all([loadMessages(),loadContacts(),loadCustomers(),loadParties(),loadEngagements(),loadWhatsAppContacts()]);
  }

  async function syncEmail(){
    if(!isEmail||!canManage||!scope?.userId||!connectionId||syncInProgress.current)return;
    syncInProgress.current=true;lastSyncStarted.current=Date.now();setSyncing(true);setGmailFeedback(null);
    const sameWorkspace=()=>scope.organizationId===getActiveOrganizationId();
    try {
      const result=await apiPost<{status:string;recordsSeen:number;moreAvailable?:boolean;identityResolution?:{failed:number}}>('/integrations/connections/'+encodeURIComponent(connectionId)+'/sync',{},scope);
      if(!sameWorkspace())return;
      if(result.status==='PARTIAL'){
        setGmailFeedback({kind:'partial',message:result.moreAvailable
          ? result.identityResolution?.failed ? 'More email is loading in the background, and some messages still need to be matched to contacts.'
            : 'More email is loading in the background.'
          : 'Gmail was checked, but some messages still need to be matched to the right contacts.'});
      } else if(result.status==='SUCCEEDED'){
        setGmailFeedback({kind:'confirmed',message:result.recordsSeen===0
          ? 'Gmail check complete. The sync did not find any messages to import.'
          : 'Gmail check complete.'});
      } else {
        setGmailFeedback({kind:'unconfirmed',message:'Couldn’t confirm that Gmail was checked. Previously imported email may still be available.'});
        return;
      }
      // A failed status read does not undo a completed provider check.
      await Promise.allSettled([Promise.resolve().then(()=>onSyncComplete?.(result.status)),...(olderPagesLoaded.current?[]:[loadMessages()])]);
    } catch(e) {
      if(!sameWorkspace())return;
      if(e instanceof ApiRequestError && e.code==='REQUEST_SCOPE_CHANGED')return;
      if(e instanceof ApiRequestError && googleAccessCodes.has(e.code??'')){
        setGmailFeedback({kind:'access',message:'Gmail access needs attention. New email couldn’t be checked.'});
      } else if(e instanceof ApiRequestError && e.code==='GMAIL_SYNC_IN_PROGRESS'){
        setGmailFeedback({kind:'unconfirmed',message:'Gmail is already being checked. Imported messages are still available.'});
      } else if(e instanceof ApiRequestError && e.code==='UNAUTHENTICATED'){
        setGmailFeedback({kind:'unconfirmed',message:'Your Enerlectra session ended. Sign in again before checking Gmail.'});
      } else if(e instanceof ApiRequestError && e.code==='GOOGLE_GMAIL_API_NOT_ENABLED'){
        setGmailFeedback({kind:'unconfirmed',message:'Gmail isn’t enabled for this connection. Signing in to Google again won’t fix it.'});
      } else {
        setGmailFeedback({kind:'unconfirmed',message:'Couldn’t check for new email. Saved messages are still available. We’ll try again.'});
      }
    } finally {syncInProgress.current=false;setSyncing(false);}
  }

  // No manual refresh control. An active Gmail workspace checks new mail using
  // the existing tenant-authorized, one-batch sync; other members refresh saved
  // messages. Do not reset a reader's older pages, reply or current filter.
  automaticCheck.current=async()=>{
    if(!isEmail||!canRead||!connectionId||!scope||getActiveOrganizationId()!==scope.organizationId||olderPagesLoaded.current||
      loadingEarlier||sendingWhatsApp||saving||linking||syncInProgress.current) return;
    if(canManage){
      if(gmailFeedback?.kind==='access')return;
      if(Date.now()-lastSyncStarted.current<(gmailFeedback?.kind==='unconfirmed'?5*60_000:60_000))return;
      if(lastSyncStarted.current===0&&inbox?.lastSyncAt&&Date.now()-Date.parse(inbox.lastSyncAt)<60_000)return;
      await syncEmail();
    } else if(canRead) await loadMessages();
  };
  useEffect(()=>{
    if(!isEmail||!connectionId||!scope?.organizationId)return;
    const tick=()=>{if(document.visibilityState==='visible')void automaticCheck.current();};
    tick();
    const stop=subscribeToVisibleRecordReads({document,window,isSafe:()=>true,read:()=>automaticCheck.current()});
    const interval=window.setInterval(tick,60_000);
    return()=>{stop();window.clearInterval(interval);};
  },[isEmail,connectionId,scope?.organizationId]);

  async function sendWhatsApp(event:FormEvent){
    event.preventDefault();
    if(!canSendWhatsApp||!canReplyInThread||!whatsappContactId||!whatsappText.trim()||sendingAttempt.current||!scope?.userId||!scope.organizationId||!connectionId
      ||(inbox && (whatsappContactId!==contactFilter || !matchingReplyWindow || Date.now() >= (matchingReplyWindow.receivedAt ?? 0) + 86400000)))return;
    sendingAttempt.current=true;setSendingWhatsApp(true);setError('');setNotice('');
    const body=whatsappText.trim();
    let attempt: Awaited<ReturnType<typeof resumeWhatsAppReply>> | undefined;
    try{
      attempt=await resumeWhatsAppReply({...scope,connectionId,contactId:whatsappContactId},body);
      const result=await apiPost<{message:{delivery_status:string}}>('/communications/whatsapp/send',{
        contactId:whatsappContactId,textBody:body,idempotencyKey:attempt.id,
      }, scope);
      if (result.message.delivery_status === 'FAILED') {
        confirmWhatsAppReply(attempt);
        setError('WhatsApp did not send the message. Your reply is still here so you can try again.');
        await loadMessages();
        return;
      }
      if (['SENT','DELIVERED','READ'].includes(result.message.delivery_status)) {
        setWhatsappText('');confirmWhatsAppReply(attempt);
        setNotice('Sent to WhatsApp. Delivery is shown in the conversation.');
      } else {
        setNotice('WhatsApp hasn’t confirmed delivery. Check the conversation; retrying this reply will check the same attempt.');
      }
      await loadMessages();
    }catch(e){
      if(attempt && e instanceof ApiRequestError && e.confirmedNotSent) confirmWhatsAppReply(attempt);
      const message=e instanceof ApiRequestError && e.code==='WHATSAPP_CUSTOMER_SERVICE_WINDOW_CLOSED'?'The reply window has closed. Continue in WhatsApp with an approved template.':e instanceof Error?e.message:'Could not send WhatsApp message';
      setError(message);
    }finally{sendingAttempt.current=false;setSendingWhatsApp(false);}
  }

  async function recordInteraction(event:FormEvent){
    event.preventDefault();
    if(!manualPartyId||!textBody.trim()||!canWrite)return;
    setSaving(true);setError('');setNotice('');
    try{
      const notes=textBody.trim();
      await createPartyEngagement(manualPartyId,{
        engagementType:('MANUAL_'+channel+'_'+messageType).replace(/[^A-Z0-9_]/g,'_').slice(0,64),
        subject:notes.slice(0,200),
        startedAt:occurredAt?new Date(occurredAt).toISOString():undefined,
        status:'COMPLETED',
        metadata:{source:'MANUAL',channel,direction,messageType,notes},
      });
      setTextBody('');setOccurredAt('');setManualPartyId('');
      setNotice('Interaction recorded against the selected relationship.');
      await loadEngagements();
    }catch(e){setError(e instanceof Error?e.message:'Could not record interaction');}
    finally{setSaving(false);}
  }

  async function linkContact(contact:Contact){
    const customerId=linkCustomerIds[contact.id];
    if(!customerId||!canLinkCustomers)return;
    setLinking(contact.id);setError('');setNotice('');
    try{
      await apiPost('/communications/contacts/'+encodeURIComponent(contact.id)+'/link',{customerId},scope);
      setNotice('Contact identity confirmed and linked to the selected customer record.');
      await Promise.all([loadMessages(),loadContacts(),loadCustomers()]);
      setLinkCustomerIds(current=>({...current,[contact.id]:''}));setActiveReviewContact('');
    }catch(e){setError(e instanceof Error?e.message:'Could not link contact');}
    finally{setLinking('');}
  }

  if(!canRead)return <section className="communication-history"><div className="evidence-alert evidence-error"><AlertCircle size={16}/>Your role doesn’t include access to messages. Ask a workspace administrator if you need message access for your work.</div></section>;

  const displayText=(value:unknown,max=500)=>typeof value==='string'?value.trim().slice(0,max):'';
  const subject=(message:Message) => displayText(message.content?.subject);
  // One date style across Messages: time today, otherwise day and month.
  const when=(iso:string)=>{const date=new Date(iso);return date.toDateString()===new Date().toDateString()?date.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}):date.toLocaleDateString('en-GB',{day:'numeric',month:'short'});};
  const senderName=(message:Message)=>{const from=displayText(message.content?.from);const name=from.replace(/<[^>]*>/g,'').replace(/"/g,'').trim();return message.contact?.customer?.name||message.contact?.display_name||name||from||'Unknown sender';};
  const attachmentNames=(value:unknown)=>Array.isArray(value) ? value.slice(0,100).map(item=>
    item && typeof item==='object' ? displayText((item as {filename?:unknown}).filename,255) : '').filter(Boolean) : [];
  const term=emailQuery.trim().toLowerCase();
  const visibleMessages=isEmail&&term ? messages.filter(message=>[subject(message),message.text_body,message.content?.from,message.content?.to,message.content?.cc,message.contact?.display_name,message.contact?.external_contact_id]
    .some(text=>typeof text==='string'&&text.toLowerCase().includes(term))) : messages;

  return <section className="communication-history">
    <header className="page-title"><div><h2>{inbox ? (isEmail?'Gmail':'WhatsApp') : 'Call and meeting notes'}</h2><p>{inbox ? (isEmail?'Your business email, all in one place.':'Open a conversation to read its history and see whether you can reply.') : 'Calls, meetings and other interactions recorded against business relationships.'}</p></div>{isEmail ? null : <button className="button button-light" onClick={()=>void refresh()} disabled={!relationshipsOnly && loading}><RefreshCw size={15}/> {inbox ? 'Check for new messages' : 'Refresh'}</button>}</header>
    {(error||historyError)&&<div className="evidence-alert evidence-error" role="alert"><AlertCircle size={16}/>{historyError||error} <button type="button" className="text-link" onClick={()=>void refresh()}>Try loading again</button></div>}
    {notice&&<div className="evidence-alert evidence-success"><CheckCircle2 size={16}/>{notice}</div>}
    {inbox && !isEmail && <label className="field-wrap"><span className="field-label">Conversation</span><select className="field" value={contactFilter} disabled={sendingWhatsApp} onChange={event=>{const id=event.target.value;++messageRequest.current;setContactFilter(id);setWhatsappContactId(id);setWhatsappText('');setMessages([]);setNextBefore(null);setLoadingEarlier(false);setReplyWindow(undefined);setLoading(true);setError('');setHistoryError('');setNotice('');}}><option value="">All conversations</option>{Array.from(contactOptions.values()).map(contact=><option key={contact.id} value={contact.id}>{contact.display_name || contact.external_contact_id.replace(/^wa:/,'+')}</option>)}</select></label>}
    {inbox && !isEmail && !canSendWhatsApp && <p className="muted">You can read messages. Replies aren’t available with your current access or connection.</p>}
    {isEmail && <div className="form-stack"><p className="muted">{inbox?.lastSyncAt ? 'Updated '+new Date(inbox.lastSyncAt).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}) : 'Waiting for first email check'}.</p>
      {syncing&&<p role="status" className="muted">Checking for new email…</p>}
      {gmailFeedback && gmailFeedback.kind!=='confirmed' && <p role={['access','unconfirmed'].includes(gmailFeedback.kind)?'alert':'status'}>
        {gmailFeedback.message}{' '}{gmailFeedback.kind==='access'&&<Link to="/workspace/settings/connections">Reconnect Google in Settings</Link>}
        {gmailFeedback.kind==='unconfirmed'&&canManage&&<button type="button" className="text-link" onClick={()=>void syncEmail()} disabled={syncing}>Try again</button>}
      </p>}
      <label className="field-wrap"><span className="field-label">Search email</span><input className="field" value={emailQuery} onChange={event=>setEmailQuery(event.target.value)}/></label></div>}
    {isEmail&&scope&&connectionId&&inbox?.canReply&&permissions.includes('communication.send')&&<GmailCompose scope={scope} connectionId={connectionId} onSent={loadMessages}/>}
    {isEmail&&!inbox?.canReply&&<p className="muted">Reading is available. Sending needs separate Gmail permission from your organisation.</p>}
    {isEmail&&scope&&connectionId&&permissions.includes('customer.read')&&<GmailOwnerRoutingCues key={scope.organizationId+':'+connectionId} organizationId={scope.organizationId} connectionId={connectionId} lastSyncAt={inbox?.lastSyncAt}/>}
    <div className="communication-layout">
      <div className="communication-main">
        {!relationshipsOnly && <>{!isEmail&&<div className="evidence-list-heading"><div><h2>Recent activity</h2></div><span>{visibleMessages.length} messages</span></div>}
        {loading&&messages.length===0?<div className="evidence-empty">Loading communication history…</div>:historyError&&messages.length===0?null:messages.length===0?<div className="evidence-empty"><Activity size={24}/><strong>{isEmail?'No email yet':'No communication history yet'}</strong><span>{isEmail ? 'New mail appears as Enerlectra checks your connected Gmail.' : inbox ? 'Messages will appear here as they are received from this connection.' : 'Connect WhatsApp or record an interaction against a business relationship to build the timeline.'}</span></div>:visibleMessages.length===0?<p role="status">No email matches that search.</p>:isEmail?<div className="gmail-list" aria-label="Email">
          {visibleMessages.map(message=>{const body=(message.text_body||'').replace(/\s+/g,' ').trim();const files=attachmentNames(message.content?.attachments);return <details className="gmail-row" key={message.id}>
            <summary><span className="gmail-row-top"><b>{message.direction==='INBOUND'?senderName(message):'You'}</b><time dateTime={message.occurred_at}>{when(message.occurred_at)}</time></span>
              <span className="gmail-row-subject">{subject(message)||'(No subject)'}{files.length>0&&<Paperclip size={13} aria-label="Has attachments"/>}</span>
              {body&&<span className="gmail-row-snippet">{body.slice(0,140)}</span>}</summary>
            <div className="gmail-message-reader">
              <p>From: {displayText(message.content?.from)||displayText(message.contact?.external_contact_id).replace(/^email:/,'')||'Not recorded'}</p>
              <p>To: {displayText(message.content?.to)||'Not recorded'}</p>
              {displayText(message.content?.cc)&&<p>Cc: {displayText(message.content?.cc)}</p>}
              <div className="gmail-message-body">{message.text_body||'This email has no readable text.'}</div>
              {files.length>0&&<p>Attachments: {files.join(', ')}</p>}
              {scope&&connectionId&&inbox?.canReply&&permissions.includes('communication.send')&&message.direction==='INBOUND'&&<GmailCompose scope={scope} connectionId={connectionId} replyToId={message.id} onSent={loadMessages}/>}
              {message.direction==='OUTBOUND'&&<p role="status">{message.delivery_status==='SENT'?'Sent to Gmail':message.delivery_status==='FAILED'?'Not sent':message.delivery_status==='UNKNOWN'?'Sending could not be confirmed. Check Gmail before sending again.':message.delivery_status}</p>}
              {inbox && message.direction === 'INBOUND' && <ConnectedMessageSupportCases
                key={message.id+':'+(message.contact?.verification_status??'')}
                customerId={message.contact?.verification_status === 'VERIFIED' ? message.contact.customer_id : null}
                messageId={message.id} scope={scope} canRead={permissions.includes('customer.read')}
                canWrite={permissions.includes('customer.write')} canReadEllie={permissions.includes('recommendation.read')} isGmail={isEmail}/>}
            </div>
          </details>;})}
        </div>:<div className="communication-timeline">
          {visibleMessages.map(message=><article className="communication-message" key={message.id}>
            <div className={'communication-direction '+message.direction.toLowerCase()}>{message.direction==='INBOUND'?<ArrowDownLeft size={16}/>:<ArrowUpRight size={16}/>}</div>
            <div className="communication-message-body">
              <header><strong>{message.contact?.display_name||message.contact?.customer?.name||'Unmatched contact'}</strong><span>{message.channel} · {message.direction}</span></header>
              {isEmail ? <details><summary>{subject(message)||'(No subject)'}</summary>
                  <div className="gmail-message-reader">
                    <p>From: {displayText(message.content?.from)||displayText(message.contact?.external_contact_id).replace(/^email:/,'')||'Not recorded'}</p>
                    <p>To: {displayText(message.content?.to)||'Not recorded'}</p>
                    {displayText(message.content?.cc)&&<p>Cc: {displayText(message.content?.cc)}</p>}
                    <div className="gmail-message-body">{message.text_body||'No readable message body was returned.'}</div>
                    {attachmentNames(message.content?.attachments).length>0&&<p>Attachments: {attachmentNames(message.content?.attachments).join(', ')}</p>}
                  </div>
                </details>
                : <p>{message.text_body||message.message_type.replaceAll('_',' ')}</p>}
              <footer><small>{new Date(message.occurred_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {message.message_type.replaceAll('_',' ')} · {message.delivery_status}</small><small>{message.contact?.verification_status==='VERIFIED'?'Identity confirmed':'Identity not confirmed'}</small></footer>
              {inbox && message.direction === 'INBOUND' && <ConnectedMessageSupportCases
                key={message.id+':'+(message.contact?.verification_status??'')}
                customerId={message.contact?.verification_status === 'VERIFIED' ? message.contact.customer_id : null}
                messageId={message.id} scope={scope} canRead={permissions.includes('customer.read')}
                canWrite={permissions.includes('customer.write')} canReadEllie={permissions.includes('recommendation.read')} isGmail={isEmail}/>}
            </div>
          </article>)}
        </div>}
        </>}
        {!inbox && <><div className="evidence-list-heading"><div><h2>Recorded interactions</h2><p>Calls, emails, meetings and other conversations linked to people or organisations.</p></div><span>{engagements.length} shown</span></div>
        {engagements.length===0?<div className="evidence-empty">No manual interactions have been recorded yet.</div>:<div className="communication-timeline">{engagements.map(engagement=>{const metadata=engagement.metadata||{};const channelName=typeof metadata.channel==='string'?metadata.channel:engagement.engagement_type.replace(/^MANUAL_/,'').replaceAll('_',' ');const directionName=typeof metadata.direction==='string'?metadata.direction:'';const notes=typeof metadata.notes==='string'?metadata.notes:engagement.subject;return <article className="communication-message" key={'engagement-'+engagement.id}><div className="communication-direction inbound"><Activity size={16}/></div><div className="communication-message-body"><header><strong>{engagement.party?.display_name||'Relationship'}</strong><span>{channelName}{directionName?' · '+directionName:''}</span></header><p>{notes}</p><footer><small>{new Date(engagement.started_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {engagement.status.replaceAll('_',' ')}</small><small>Manually recorded</small></footer></div></article>;})}</div>}</>}
        {nextBefore&&<button className="button button-light communication-load-earlier" disabled={loadingEarlier} onClick={()=>void loadMessages(nextBefore,true)}>{loadingEarlier?'Loading…':'Load earlier activity'}</button>}
      </div>
      <aside className="communication-side">
        {canSendWhatsApp&&canReplyInThread&&<form className="communication-manual-form" onSubmit={sendWhatsApp}>
          <div className="eyebrow">WHATSAPP BUSINESS · TWO-WAY MESSAGING</div><h2>Reply to a WhatsApp contact</h2>
          <p>Send a reply through the connected WhatsApp Business number while the 24-hour reply window is open for this confirmed contact.</p>
          {!inbox && <label className="field-wrap"><span className="field-label">WhatsApp contact</span><select className="field" value={whatsappContactId} onChange={e=>setWhatsappContactId(e.target.value)} required><option value="">Select a WhatsApp contact</option>{whatsappContacts.map(contact=><option key={contact.id} value={contact.id}>{contact.display_name||contact.external_contact_id.replace(/^wa:/,'+')}</option>)}</select></label>}
          <label className="field-wrap"><span className="field-label">Message</span><textarea className="field textarea" rows={4} maxLength={4096} value={whatsappText} onChange={e=>setWhatsappText(e.target.value)} placeholder="Write your reply…" required/></label>
          <button className="button button-dark" disabled={sendingWhatsApp||!whatsappContactId||!whatsappText.trim()}>{sendingWhatsApp?'Sending…':'Send WhatsApp message'} <Send size={15}/></button>
          {!inbox&&whatsappContacts.length===0&&<small>No provider-connected WhatsApp contacts are available yet. Connect WhatsApp and receive or synchronize a contact first.</small>}
        </form>}
        {inbox && canSendWhatsApp && contactFilter && !loading && !canReplyInThread && <div>{!matchingReplyWindow ? <p role="status">Checking whether you can reply…</p> : matchingReplyWindow.failed ? <><p role="alert">Couldn’t check whether you can reply.</p><button type="button" className="button button-light" onClick={()=>setReplyWindowCheck(value=>value+1)}>Check again</button></> : <p className="muted">You can reply here for 24 hours after their last message.</p>}</div>}
        {!inbox && canWrite&&<form className="communication-manual-form" onSubmit={recordInteraction}>
          <div className="eyebrow">RELATIONSHIP ACTIVITY</div><h2>Record an interaction</h2><p>Record a call, email, meeting or other conversation against a person or organisation. This is reported history, not an independently verified outcome.</p>
          <label className="field-wrap"><span className="field-label">Relationship</span><select className="field" value={manualPartyId} onChange={e=>setManualPartyId(e.target.value)} required><option value="">Select a person or organisation</option>{parties.map(party=><option key={party.id} value={party.id}>{party.display_name}</option>)}</select></label>
          <div className="two-fields"><label className="field-wrap"><span className="field-label">Channel</span><select className="field" value={channel} onChange={e=>setChannel(e.target.value)}>{['PHONE','EMAIL','WHATSAPP','SMS','IN_PERSON','OTHER'].map(value=><option key={value}>{value}</option>)}</select></label><label className="field-wrap"><span className="field-label">Direction</span><select className="field" value={direction} onChange={e=>setDirection(e.target.value)}><option value="INBOUND">Inbound</option><option value="OUTBOUND">Outbound</option></select></label></div>
          <label className="field-wrap"><span className="field-label">Interaction type</span><select className="field" value={messageType} onChange={e=>setMessageType(e.target.value)}><option value="CALL_NOTE">Call note</option><option value="EMAIL_NOTE">Email note</option><option value="MEETING_NOTE">Meeting note</option><option value="FOLLOW_UP_NOTE">Follow-up note</option><option value="MANUAL_NOTE">Other note</option></select></label>
          <label className="field-wrap"><span className="field-label">When did it happen? (optional)</span><input className="field" type="datetime-local" value={occurredAt} onChange={e=>setOccurredAt(e.target.value)}/></label>
          <label className="field-wrap"><span className="field-label">What was discussed?</span><textarea className="field textarea" rows={5} maxLength={5000} value={textBody} onChange={e=>setTextBody(e.target.value)} placeholder="Record what was discussed, commitments made and any uncertainty." required/></label>
          <button className="button button-dark" disabled={saving||!manualPartyId||!textBody.trim()}>{saving?'Saving…':'Record interaction'} <Send size={15}/></button>
          {parties.length===0&&<small>Add a relationship before recording an interaction.</small>}
        </form>}
        {isWhatsAppInbox&&permissions.includes('customer.write')&&<div className="communication-contact-review"><div className="eyebrow">NEW CONTACTS</div><p>Link people who aren’t customers yet in <a href="/workspace/messages">Messages › New contacts</a>.</p></div>}
        {canLinkCustomers&&<details className="communication-contact-review" open={reviewOpen} onToggle={event=>setReviewOpen(event.currentTarget.open)}>
          <summary>Link contacts to customers</summary>
          {reviewOpen&&<>
            <h2>Unmatched contacts</h2>
            <p>Only link someone when you know which customer they are. You can leave other contacts alone.</p>
            <label className="field-wrap"><span className="field-label">Find a contact</span><input className="field" type="search" placeholder="Name or email" value={reviewSearch} onChange={event=>setReviewSearch(event.target.value)}/></label>
            {contacts.filter(contact=>[contact.display_name,contact.external_contact_id].some(value=>value?.toLowerCase().includes(reviewSearch.trim().toLowerCase()))).map(contact=><article key={contact.id}>
              <div><strong>{contact.display_name||contact.external_contact_id}</strong><small>{contact.external_contact_id.replace(/^email:/,'').replace(/^wa:/,'+')}</small></div>
              {activeReviewContact===contact.id?<><ResourcePicker kind="customer" label="Customer" value={linkCustomerIds[contact.id]??''} onChange={id=>setLinkCustomerIds(current=>({...current,[contact.id]:id}))} initial={customers} canSearch={permissions.includes('customer.read')}/>
                <div className="button-row"><button className="button button-dark" disabled={!linkCustomerIds[contact.id]||Boolean(linking)} onClick={()=>void linkContact(contact)}><Link2 size={14}/> Link to customer</button><button type="button" className="button button-light" disabled={Boolean(linking)} onClick={()=>{setActiveReviewContact('');setLinkCustomerIds({});}}>Cancel</button></div>
              </>:<button type="button" className="button button-light" disabled={Boolean(linking)} onClick={()=>{setActiveReviewContact(contact.id);setLinkCustomerIds({});}}>Choose customer</button>}
            </article>)}
            {contacts.length===0?<small>No unmatched contacts are waiting for review.</small>:!contacts.some(contact=>[contact.display_name,contact.external_contact_id].some(value=>value?.toLowerCase().includes(reviewSearch.trim().toLowerCase())))?<small>No contacts match this search.</small>:null}
          </>}
        </details>}
      </aside>
    </div>
  </section>;
}

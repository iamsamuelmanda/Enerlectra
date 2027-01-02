import GmailCompose from './GmailCompose';
import { useSearchParams } from 'react-router-dom';
import { EllieReplyNotes, useEllieReply } from './InboxConversations';
import ConnectTool from './ConnectTool';
import EmailEnquiryQuote from './EmailEnquiryQuote';
import {GmailOwnerRoutingCues} from './GmailSupportRouting';
import { confirmWhatsAppReply, resumeWhatsAppReply } from '@/lib/whatsapp-reply-attempt';
import ConnectedMessageSupportCases from './ConnectedMessageSupportCases';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Activity, ArrowDownLeft, ArrowUpRight, RefreshCw, Send, Link2, AlertCircle, CheckCircle2, Paperclip } from 'lucide-react';
import { ApiRequestError, apiGet, apiPost, type ApiWriteScope } from '@/lib/api';
import { contactAddress, customerForContact } from '@/lib/contact-match';
import { createPartyEngagement, listCustomers, listParties, listPartyEngagements, type Customer, type Party, type PartyEngagement, type WorkspaceCapability } from '@/lib/operational-api';

type Message = {
  id:string; connection_id:string|null; contact_id:string|null; channel:string; direction:string; message_type:string; text_body:string|null;
  delivery_status:string; occurred_at:string; provenance:Record<string,unknown>; content?: { subject?: unknown; from?: unknown; to?: unknown; cc?: unknown; attachments?: unknown };
  contact:{id:string;channel:string;display_name:string|null;external_contact_id:string;verification_status:string;customer_id:string|null;prospect_party_id?:string|null;customer?:{id:string;name:string}|null}|null;
};
type Contact = { id:string; connection_id:string|null; channel:string; external_contact_id:string; display_name:string|null; customer_id:string|null; verification_status:string; metadata:Record<string,unknown> };
type MessagePage = { messages:Message[]; nextBefore:string|null };
type ContactList = { contacts:Contact[] };
type MessageContact = NonNullable<Message['contact']>;
const signInMessage='Google needs you to sign in again. New email isn’t coming in. Email already here is safe.';

const whatsappAddress = /^wa:[1-9][0-9]{7,14}$/;

const channelWords=(value:string)=>({PHONE:'Phone',EMAIL:'Email',WHATSAPP:'WhatsApp',SMS:'SMS',IN_PERSON:'In person',OTHER:'Other'} as Record<string,string>)[value]??value.charAt(0).toUpperCase()+value.slice(1).toLowerCase().replaceAll('_',' ');
export default function CommunicationHistory({permissions,inbox,scope,relationshipsOnly=false,canManage=false,onSyncComplete}:{permissions:string[];inbox?:WorkspaceCapability;scope?:ApiWriteScope;relationshipsOnly?:boolean;canManage?:boolean;onSyncComplete?:(status:string)=>Promise<unknown>|unknown}) {
  const [messages,setMessages]=useState<Message[]>([]);
  const statusRefresh=useRef(onSyncComplete);
  statusRefresh.current=onSyncComplete;
  const loadedEarlier=useRef(false);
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

  const canRead=permissions.includes('communication.read');
  const canWrite=permissions.includes('relationship.write')&&permissions.includes('relationship.read');
  const isWhatsAppInbox=Boolean(inbox&&!inbox.resourceKeys?.includes('gmail_messages'));
  const canLinkCustomers=!relationshipsOnly&&!isWhatsAppInbox&&permissions.includes('customer.write')&&permissions.includes('customer.read');
  const messageRequest = useRef(0);
  const connectionId = inbox?.connectionId;
  const hasInbox=Boolean(inbox);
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

  const loadMessages=useCallback(async (before?:string,append=false,background=false)=>{
    if(!canRead||relationshipsOnly||(inbox&&!connectionId))return;
    const request=++messageRequest.current;
    if(!background) setHistoryError('');
    if(append)setLoadingEarlier(true);else if(!background){loadedEarlier.current=false;setLoading(true);}
    try {
      const suffix=before?'&before='+encodeURIComponent(before):'';
      const result=await apiGet<MessagePage>('/communications/messages?limit=50'+filters+suffix+(contactFilter?'&contactId='+encodeURIComponent(contactFilter):''));
      if(request!==messageRequest.current)return;
      const scopedMessages = inbox ? result.messages.filter(message=>message.connection_id===connectionId
        && message.channel===inboxChannel && (!contactFilter || message.contact_id===contactFilter)) : result.messages;
      setMessages(current=>{
        if(append){loadedEarlier.current=true;return [...new Map([...current,...scopedMessages].map(message=>[message.id,message])).values()];}
        if(background&&loadedEarlier.current){return [...new Map([...scopedMessages,...current].map(message=>[message.id,message])).values()];}
        return scopedMessages;
      });
      if (inbox) setDiscoveredContacts(current=>{
        const next = new Map(current);
        for (const message of scopedMessages) {
          const contact = message.contact;
          if (contact && contact.id===message.contact_id && contact.channel===inboxChannel) next.set(contact.id,contact);
        }
        return next;
      });
      if(!background||!loadedEarlier.current)setNextBefore(result.nextBefore);
    } catch(e) { if(request===messageRequest.current)setHistoryError(e instanceof ApiRequestError&&e.status===403?'Your role no longer has access to this conversation. Return to Home or ask your administrator.':e instanceof Error?e.message:'Could not load communication history'); }
    finally {if(request===messageRequest.current){setLoading(false);setLoadingEarlier(false);}}
  },[canRead,filters,contactFilter,relationshipsOnly,hasInbox,connectionId,inboxChannel]);

  const loadContacts=useCallback(async()=>{
    if(!canRead||!canLinkCustomers)return;
    try {
      const result=await apiGet<ContactList>('/communications/contacts?status=REVIEW'+filters);
      setContacts(result.contacts);
    } catch(e) {setError(e instanceof Error?e.message:'Could not load the contacts to review');}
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

  useEffect(()=>{void loadMessages();},[loadMessages]);
  useEffect(()=>{void loadContacts();void loadCustomers();void loadParties();void loadEngagements();void loadWhatsAppContacts();},[loadContacts,loadCustomers,loadParties,loadEngagements,loadWhatsAppContacts]);

  async function refresh(){
    setError('');setNotice('');
    if (inbox && canSendWhatsApp && contactFilter) setReplyWindowCheck(value=>value+1);
    await Promise.all([loadMessages(),loadContacts(),loadCustomers(),loadParties(),loadEngagements(),loadWhatsAppContacts()]);
  }

  // The server imports email without this tab. While visible we only read
  // the stored messages and account status; never trigger provider work from UI.
  useEffect(()=>{
    if(!isEmail||!connectionId||!canRead)return;
    let running=false;
    const tick=async()=>{
      if(document.visibilityState!=='visible'||running||loadingEarlier)return;
      running=true;
      try {
        await Promise.allSettled([loadMessages(undefined,false,true),Promise.resolve().then(()=>statusRefresh.current?.('AUTOMATIC'))]);
      } finally {running=false;}
    };
    const timer=setInterval(()=>void tick(),30_000);
    const visible=()=>{if(document.visibilityState==='visible')void tick();};
    document.addEventListener('visibilitychange',visible);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[isEmail,connectionId,canRead,loadMessages,loadingEarlier]);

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

  // Someone who writes from an address or number already saved on a customer is offered as that customer.
  const [matched,setMatched]=useState<Record<string,Customer>>({});
  useEffect(()=>{
    if(!canLinkCustomers||!contacts.length)return;
    let live=true;
    void Promise.all(contacts.slice(0,20).map(async contact=>{
      const address=contactAddress(contact.external_contact_id);
      const found=await listCustomers({search:address.includes('@')?address:address.replace(/\D/g,'').slice(-9),pageSize:5}).catch(()=>null);
      const customer=customerForContact(contact.external_contact_id,found?.customers??[]);
      return customer?[contact.id,customer] as const:null;
    })).then(rows=>{if(live)setMatched(Object.fromEntries(rows.filter(row=>row!==null)));});
    return()=>{live=false;};
  },[canLinkCustomers,contacts]);

  async function linkContact(contact:Contact){
    const customerId=linkCustomerIds[contact.id]??matched[contact.id]?.id;
    if(!customerId||!canLinkCustomers)return;
    setLinking(contact.id);setError('');setNotice('');
    try{
      await apiPost('/communications/contacts/'+encodeURIComponent(contact.id)+'/link',{customerId},scope);
      setNotice('Linked. Their messages now show on the customer’s page.');
      await Promise.all([loadMessages(),loadContacts(),loadCustomers()]);
      setLinkCustomerIds(({[contact.id]:_done,...rest})=>rest);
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
  // Ellie links to one email, and can bring the reply she wrote for it.
  const [linkParams]=useSearchParams(),linkedId=isEmail?linkParams.get('message'):null;
  const [replyText,setReplyText]=useState('');
  const ellieReply=useEllieReply(linkedId&&linkParams.get('reply')==='1'?messages.find(message=>message.id===linkedId)?.contact_id??null:null,scope,setReplyText);
  const visibleMessages=isEmail&&term ? messages.filter(message=>[subject(message),message.text_body,message.content?.from,message.content?.to,message.content?.cc,message.contact?.display_name,message.contact?.external_contact_id]
    .some(text=>typeof text==='string'&&text.toLowerCase().includes(term))) : messages;
  // While searching email, list only the senders that match, so other people's addresses stay out of view.
  const visibleContacts=isEmail&&term ? contacts.filter(contact=>[contact.display_name,contact.external_contact_id]
    .some(text=>typeof text==='string'&&text.toLowerCase().includes(term))) : contacts;

  return <section className="communication-history">
    <header className="page-title"><div>{!inbox&&<h2>Call and meeting notes</h2>}<p>{inbox ? (isEmail?(inbox.canReply?'Read, reply, and turn an enquiry into a quote.':'Read email and turn an enquiry into a quote.'):'Open a conversation to read its history and see whether you can reply.') : 'Calls, meetings and other interactions recorded against business relationships.'}</p></div>{!isEmail && <button className="button button-light" onClick={()=>void refresh()} disabled={!relationshipsOnly && loading}><RefreshCw size={15}/> {inbox ? 'Check for new messages' : 'Refresh'}</button>}</header>
    {(error||historyError)&&<div className="evidence-alert evidence-error" role="alert"><AlertCircle size={16}/>{historyError||error} <button type="button" className="text-link" onClick={()=>void refresh()}>Try loading again</button></div>}
    {notice&&<div className="evidence-alert evidence-success"><CheckCircle2 size={16}/>{notice}</div>}
    {inbox && !isEmail && <label className="field-wrap"><span className="field-label">Conversation</span><select className="field" value={contactFilter} disabled={sendingWhatsApp} onChange={event=>{const id=event.target.value;++messageRequest.current;setContactFilter(id);setWhatsappContactId(id);setWhatsappText('');setMessages([]);setNextBefore(null);setLoadingEarlier(false);setReplyWindow(undefined);setLoading(true);setError('');setHistoryError('');setNotice('');}}><option value="">All conversations</option>{Array.from(contactOptions.values()).map(contact=><option key={contact.id} value={contact.id}>{contact.display_name || contact.external_contact_id.replace(/^wa:/,'+')}</option>)}</select></label>}
    {inbox && !isEmail && !canSendWhatsApp && <p className="muted">You can read messages. Replies aren’t available with your current access or connection.</p>}
    {isEmail && <div className="form-stack"><p className="muted">{inbox?.lastSyncAt ? 'Last synced '+new Date(inbox.lastSyncAt).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}) : 'Mail imports automatically once an account is connected'}.</p>
      {inbox?.signInNeeded && <div role="alert" className="google-sign-in-again"><p><AlertCircle size={18} aria-hidden="true"/>
        <span>{canManage?signInMessage:'New email isn’t coming in. The owner needs to sign in to Google again. Email already here is safe.'}</span></p>
        {canManage&&<ConnectTool label="Sign in to Google again" provider="GOOGLE_WORKSPACE" signIn className="button button-dark"/>}</div>}
      <label className="field-wrap"><span className="field-label">Search email</span><input className="field" value={emailQuery} onChange={event=>setEmailQuery(event.target.value)}/></label></div>}
    {isEmail&&scope&&connectionId&&inbox?.canReply&&permissions.includes('communication.send')&&<GmailCompose scope={scope} connectionId={connectionId} onSent={loadMessages}/>}
    {isEmail&&!inbox?.canReply&&!inbox?.signInNeeded&&<p className="muted">You can read email here. Replying from Enerlectra isn’t turned on, so reply in Gmail.</p>}
    {isEmail&&scope&&connectionId&&permissions.includes('customer.read')&&<GmailOwnerRoutingCues key={scope.organizationId+':'+connectionId} organizationId={scope.organizationId} connectionId={connectionId} lastSyncAt={inbox?.lastSyncAt}/>}
    <div className="communication-layout">
      <div className="communication-main">
        {!relationshipsOnly && <>{!isEmail&&<div className="evidence-list-heading"><div><h2>Recent activity</h2></div><span>{visibleMessages.length} messages</span></div>}
        {loading&&messages.length===0?<div className="evidence-empty">Loading communication history…</div>:historyError&&messages.length===0?null:messages.length===0?<div className="evidence-empty"><Activity size={24}/><strong>{isEmail?'No imported email to show':'No communication history yet'}</strong><span>{isEmail ? 'New email will appear here automatically.' : inbox ? 'Messages will appear here as they are received from this connection.' : 'Connect WhatsApp or record an interaction against a business relationship to build the timeline.'}</span></div>:visibleMessages.length===0?<p role="status">No email matches that search.</p>:isEmail?<div className="gmail-list" aria-label="Email">
          {visibleMessages.map(message=>{const body=(message.text_body||'').replace(/\s+/g,' ').trim();const files=attachmentNames(message.content?.attachments);return <details className="gmail-row" key={message.id} open={message.id===linkedId||undefined}>
            <summary><span className="gmail-row-top"><b>{message.direction==='INBOUND'?senderName(message):'You'}</b><time dateTime={message.occurred_at}>{when(message.occurred_at)}</time></span>
              <span className="gmail-row-subject">{subject(message)||'(No subject)'}{files.length>0&&<Paperclip size={13} aria-label="Has attachments"/>}</span>
              {body&&<span className="gmail-row-snippet">{body.slice(0,140)}</span>}</summary>
            <div className="gmail-message-reader">
              <p>From: {displayText(message.content?.from)||displayText(message.contact?.external_contact_id).replace(/^email:/,'')||'Not recorded'}</p>
              <p>To: {displayText(message.content?.to)||'Not recorded'}</p>
              {displayText(message.content?.cc)&&<p>Cc: {displayText(message.content?.cc)}</p>}
              <div className="gmail-message-body">{message.text_body||'This email has no readable text.'}</div>
              {files.length>0&&<p>Attachments: {files.join(', ')}</p>}
              {scope&&connectionId&&inbox?.canReply&&permissions.includes('communication.send')&&message.direction==='INBOUND'&&<GmailCompose scope={scope} connectionId={connectionId} replyToId={message.id} onSent={loadMessages} {...(message.id===linkedId&&replyText?{startingText:replyText,label:'Open Ellie’s reply'}:{})}/>}
              {message.id===linkedId&&replyText&&!(inbox?.canReply&&permissions.includes('communication.send'))&&<div><b>Ellie’s reply</b><div className="gmail-message-body">{replyText}</div><p className="muted">Sending isn’t turned on here. Copy this into Gmail.</p></div>}
              {message.id===linkedId&&<EllieReplyNotes reply={ellieReply}/>}
              {scope&&message.direction==='INBOUND'&&<EmailEnquiryQuote messageId={message.id} contact={message.contact} senderName={senderName(message)} permissions={permissions} scope={scope}/>}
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
        {!inbox && <><div className="evidence-list-heading"><div><h2>Calls and meetings</h2><p>What was said, and with whom.</p></div><span>{engagements.length} shown</span></div>
        {engagements.length===0?<div className="evidence-empty">No calls or meetings noted yet.</div>:<div className="communication-timeline">{engagements.map(engagement=>{const metadata=engagement.metadata||{};const channelName=typeof metadata.channel==='string'?metadata.channel:engagement.engagement_type.replace(/^MANUAL_/,'').replaceAll('_',' ');const directionName=typeof metadata.direction==='string'?metadata.direction:'';const notes=typeof metadata.notes==='string'?metadata.notes:engagement.subject;return <article className="communication-message" key={'engagement-'+engagement.id}><div className="communication-direction inbound"><Activity size={16}/></div><div className="communication-message-body"><header><strong>{engagement.party?.display_name||'Relationship'}</strong><span>{channelWords(channelName)}{directionName?' · '+(directionName==='INBOUND'?'They contacted us':directionName==='OUTBOUND'?'We contacted them':directionName):''}</span></header><p>{notes}</p><footer><small>{new Date(engagement.started_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {engagement.status.replaceAll('_',' ')}</small><small>Manually recorded</small></footer></div></article>;})}</div>}</>}
        {nextBefore&&<button className="button button-light communication-load-earlier" disabled={loadingEarlier} onClick={()=>void loadMessages(nextBefore,true)}>{loadingEarlier?'Loading…':'Load earlier activity'}</button>}
      </div>
      <aside className="communication-side">
        {canSendWhatsApp&&canReplyInThread&&<form className="communication-manual-form" onSubmit={sendWhatsApp}>
          <div className="eyebrow">WHATSAPP</div><h2>Reply to a WhatsApp contact</h2>
          <p>You can reply for 24 hours after their last message.</p>
          {!inbox && <label className="field-wrap"><span className="field-label">WhatsApp contact</span><select className="field" value={whatsappContactId} onChange={e=>setWhatsappContactId(e.target.value)} required><option value="">Select a WhatsApp contact</option>{whatsappContacts.map(contact=><option key={contact.id} value={contact.id}>{contact.display_name||contact.external_contact_id.replace(/^wa:/,'+')}</option>)}</select></label>}
          <label className="field-wrap"><span className="field-label">Message</span><textarea className="field textarea" rows={4} maxLength={4096} value={whatsappText} onChange={e=>setWhatsappText(e.target.value)} placeholder="Write your reply…" required/></label>
          <button className="button button-dark" disabled={sendingWhatsApp||!whatsappContactId||!whatsappText.trim()}>{sendingWhatsApp?'Sending…':'Send WhatsApp message'} <Send size={15}/></button>
          {!inbox&&whatsappContacts.length===0&&<small>No WhatsApp contacts yet. They appear when someone messages your business.</small>}
        </form>}
        {inbox && canSendWhatsApp && contactFilter && !loading && !canReplyInThread && <div>{!matchingReplyWindow ? <p role="status">Checking whether you can reply…</p> : matchingReplyWindow.failed ? <><p role="alert">Couldn’t check whether you can reply.</p><button type="button" className="button button-light" onClick={()=>setReplyWindowCheck(value=>value+1)}>Check again</button></> : <p className="muted">You can reply here for 24 hours after their last message.</p>}</div>}
        {!inbox && canWrite&&<form className="communication-manual-form" onSubmit={recordInteraction}>
          <h2>Add a note</h2><p>Write down a call, meeting or conversation so the whole team knows what was said.</p>
          <label className="field-wrap"><span className="field-label">Who with?</span><select className="field" value={manualPartyId} onChange={e=>setManualPartyId(e.target.value)} required><option value="">Select a person or organisation</option>{parties.map(party=><option key={party.id} value={party.id}>{party.display_name}</option>)}</select></label>
          <div className="two-fields"><label className="field-wrap"><span className="field-label">How?</span><select className="field" value={channel} onChange={e=>setChannel(e.target.value)}>{['PHONE','EMAIL','WHATSAPP','SMS','IN_PERSON','OTHER'].map(value=><option key={value} value={value}>{channelWords(value)}</option>)}</select></label><label className="field-wrap"><span className="field-label">Who started it?</span><select className="field" value={direction} onChange={e=>setDirection(e.target.value)}><option value="INBOUND">They contacted us</option><option value="OUTBOUND">We contacted them</option></select></label></div>
          <label className="field-wrap"><span className="field-label">Type of note</span><select className="field" value={messageType} onChange={e=>setMessageType(e.target.value)}><option value="CALL_NOTE">Call note</option><option value="EMAIL_NOTE">Email note</option><option value="MEETING_NOTE">Meeting note</option><option value="FOLLOW_UP_NOTE">Follow-up note</option><option value="MANUAL_NOTE">Other note</option></select></label>
          <label className="field-wrap"><span className="field-label">When did it happen? (optional)</span><input className="field" type="datetime-local" value={occurredAt} onChange={e=>setOccurredAt(e.target.value)}/></label>
          <label className="field-wrap"><span className="field-label">What was discussed?</span><textarea className="field textarea" rows={5} maxLength={5000} value={textBody} onChange={e=>setTextBody(e.target.value)} placeholder="Record what was discussed, commitments made and any uncertainty." required/></label>
          <button className="button button-dark" disabled={saving||!manualPartyId||!textBody.trim()}>{saving?'Saving…':'Save note'} <Send size={15}/></button>
          {parties.length===0&&<small>Add a customer or contact first.</small>}
        </form>}
        {isWhatsAppInbox&&permissions.includes('customer.write')&&<div className="communication-contact-review"><div className="eyebrow">NEW CONTACTS</div><p>Link people who aren’t customers yet in <a href="/workspace/messages">Messages › New contacts</a>.</p></div>}
        {canLinkCustomers&&<div className="communication-contact-review">
          {isEmail&&contacts.length>0 ? <details>
            <summary><h2>Not matched to a customer</h2><span className="muted">{term?visibleContacts.length+' of '+contacts.length+' match your search':contacts.length+(contacts.length===1?' sender':' senders')}</span></summary>
            <p>If one of these is your customer, choose them.</p>
            {visibleContacts.map(contact=><article key={contact.id}><div><strong>{contact.display_name||contactAddress(contact.external_contact_id)}</strong><small>{channelWords(contact.channel)} · {contactAddress(contact.external_contact_id)}</small>{matched[contact.id]&&<small>Same {contact.external_contact_id.includes('@')?'email':'number'} as {matched[contact.id].name}</small>}</div><select className="field" aria-label={'Customer for '+(contact.display_name||contactAddress(contact.external_contact_id))} value={linkCustomerIds[contact.id]??matched[contact.id]?.id??''} onChange={e=>setLinkCustomerIds(current=>({...current,[contact.id]:e.target.value}))}><option value="">Select customer</option>{[...(matched[contact.id]&&!customers.some(item=>item.id===matched[contact.id].id)?[matched[contact.id]]:[]),...customers].map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}</select><button className="button button-light" disabled={!(linkCustomerIds[contact.id]??matched[contact.id]?.id)||linking===contact.id} onClick={()=>void linkContact(contact)}><Link2 size={14}/> Link to customer</button></article>)}
            {term&&visibleContacts.length===0&&<small>No unmatched sender matches your search.</small>}
          </details> : <>
          <h2>Not matched to a customer</h2><p>If one of these is your customer, choose them.</p>
          {visibleContacts.map(contact=><article key={contact.id}><div><strong>{contact.display_name||contactAddress(contact.external_contact_id)}</strong><small>{channelWords(contact.channel)} · {contactAddress(contact.external_contact_id)}</small>{matched[contact.id]&&<small>Same {contact.external_contact_id.includes('@')?'email':'number'} as {matched[contact.id].name}</small>}</div><select className="field" aria-label={'Customer for '+(contact.display_name||contactAddress(contact.external_contact_id))} value={linkCustomerIds[contact.id]??matched[contact.id]?.id??''} onChange={e=>setLinkCustomerIds(current=>({...current,[contact.id]:e.target.value}))}><option value="">Select customer</option>{[...(matched[contact.id]&&!customers.some(item=>item.id===matched[contact.id].id)?[matched[contact.id]]:[]),...customers].map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}</select><button className="button button-light" disabled={!(linkCustomerIds[contact.id]??matched[contact.id]?.id)||linking===contact.id} onClick={()=>void linkContact(contact)}><Link2 size={14}/> Link to customer</button></article>)}
          {contacts.length===0&&<small>Everyone is matched.</small>}</>}
        </div>}
      </aside>
    </div>
  </section>;
}

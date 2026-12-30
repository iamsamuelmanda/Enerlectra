import { useEffect, useRef, useState } from 'react';
import { Camera, Mic, Paperclip, Square, X } from 'lucide-react';
import { apiOpenWhatsAppMedia, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { makeAttachment, recordedAttachment, WA_MEDIA_ACCEPT, type Attachment } from '@/lib/whatsapp-media';

const labels:Record<string,string>={image:'Photo',video:'Video',audio:'Audio',document:'Document',sticker:'Sticker'};
function objectName(value:unknown,fallback:string){return typeof value==='string'&&value.trim()?value.replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180):fallback;}
const extensions:Record<string,string[]>={'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp'],'video/mp4':['mp4'],'video/3gpp':['3gp'],'audio/ogg':['ogg'],'audio/mp4':['m4a','mp4'],'audio/aac':['aac'],'audio/mpeg':['mp3'],'audio/amr':['amr'],'application/pdf':['pdf'],'text/plain':['txt'],'application/msword':['doc'],'application/vnd.ms-excel':['xls'],'application/vnd.ms-powerpoint':['ppt'],'application/vnd.openxmlformats-officedocument.wordprocessingml.document':['docx'],'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['xlsx'],'application/vnd.openxmlformats-officedocument.presentationml.presentation':['pptx']};
function safeDownloadName(name:string,mimeType:string){
  const options=extensions[mimeType]??['bin'];
  const ext=name.split('.').at(-1)?.toLowerCase();
  return ext&&options.includes(ext)?name:name+'.'+options[0];
}
function previewAllowed(kind:string,mime:string) {
  return (kind==='image'&&['image/jpeg','image/png'].includes(mime))||(kind==='sticker'&&mime==='image/webp')||
    (kind==='audio'&&['audio/aac','audio/amr','audio/mpeg','audio/mp4','audio/ogg'].includes(mime))||
    (kind==='video'&&['video/mp4','video/3gpp'].includes(mime));
}
function MediaPreview({kind,url,mimeType,name}:{kind:string;url:string;mimeType:string;name:string}){
  return <div className="wa-media-preview">
    {previewAllowed(kind,mimeType)&&(kind==='image'||kind==='sticker')&&<img src={url} alt={name} loading="lazy"/>}
    {previewAllowed(kind,mimeType)&&kind==='video'&&<video src={url} controls playsInline preload="none" aria-label={name}/>}
    {previewAllowed(kind,mimeType)&&kind==='audio'&&<audio src={url} controls preload="none" aria-label={name}/>}
    <a href={url} download={safeDownloadName(name,mimeType)}>Download {kind==='document'?'document':labels[kind]?.toLowerCase()??'attachment'}</a>
  </div>;
}
export function WhatsAppMessageMedia({id,kind,mediaId,filename,voice,scope}:{
  id:string;kind:string;mediaId:unknown;filename:unknown;voice:unknown;scope:ApiWriteScope;
}){
  const [result,setResult]=useState<{url:string;mimeType:string}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const transfer=useRef<AbortController|null>(null);
  const url=useRef<string|null>(null);
  const label=kind==='audio'&&voice===true?'Voice note':labels[kind]??'Attachment';
  const name=objectName(filename,label);
  useEffect(()=>{
    setResult(null);setError('');
    return()=>{transfer.current?.abort();if(url.current)URL.revokeObjectURL(url.current);url.current=null;};
  },[id,scope.organizationId,scope.userId]);
  async function load(){
    if(busy||transfer.current||getActiveOrganizationId()!==scope.organizationId)return;
    const controller=new AbortController();transfer.current=controller;setBusy(true);setError('');
    const timeout=window.setTimeout(()=>controller.abort(),25000);
    try{
      const blob=await apiOpenWhatsAppMedia(id,scope,controller.signal);
      if(controller.signal.aborted||getActiveOrganizationId()!==scope.organizationId)return;
      const mimeType=blob.type.split(';')[0].toLowerCase();
      // Only a document may have a non-renderable provider MIME. Other types
      // must match the expected kind before creating a browser object URL.
      if(kind!=='document'&&!previewAllowed(kind,mimeType))throw new Error('This attachment format cannot be opened here.');
      if(url.current)URL.revokeObjectURL(url.current);
      url.current=URL.createObjectURL(blob);setResult({url:url.current,mimeType});
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not open this WhatsApp attachment.');else if(getActiveOrganizationId()===scope.organizationId)setError('Could not load the attachment in time.');}
    finally{window.clearTimeout(timeout);if(transfer.current===controller)transfer.current=null;setBusy(false);}
  }
  if(!labels[kind])return null;
  return <div className="wa-media-message">
    <strong>{label}{kind==='document'&&typeof filename==='string'?' · '+name:''}</strong>
    {result?<MediaPreview kind={kind} url={result.url} name={name} mimeType={result.mimeType}/>
      :typeof mediaId==='string'&&mediaId?<button type="button" className="button button-light" onClick={()=>void load()} disabled={busy}>{busy?'Opening…':'Open '+label.toLowerCase()}</button>
      :<span className="muted">Attachment is not available from WhatsApp.</span>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}

function DraftPreview({attachment}:{attachment:Attachment}){
  const [url,setUrl]=useState('');
  useEffect(()=>{const next=URL.createObjectURL(attachment.file);setUrl(next);return()=>URL.revokeObjectURL(next);},[attachment]);
  return url&&attachment.kind!=='document'?<MediaPreview kind={attachment.kind} mimeType={attachment.mimeType} name={attachment.file.name} url={url}/>:null;
}

export function WhatsAppAttachmentComposer({attachment,onSelected,onRecording,disabled}:{
  attachment:Attachment|null;onSelected:(file:Attachment|null)=>void;onRecording:(recording:boolean)=>void;disabled:boolean;
}){
  const fileInput=useRef<HTMLInputElement>(null),cameraInput=useRef<HTMLInputElement>(null);
  const active=useRef(false), mounted=useRef(true), current=useRef<MediaRecorder|null>(null), streamRef=useRef<MediaStream|null>(null);
  const timer=useRef<number|null>(null);
  const [recording,setRecording]=useState(false),[error,setError]=useState('');
  const stop=()=>{
    if(current.current?.state==='recording')current.current.stop();
    else{active.current=false;streamRef.current?.getTracks().forEach(t=>t.stop());setRecording(false);onRecording(false);}
  };
  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false;active.current=false;onRecording(false);if(timer.current!==null)clearTimeout(timer.current);streamRef.current?.getTracks().forEach(t=>t.stop());if(current.current?.state==='recording')current.current.stop();};
  },[]);
  function choose(input:HTMLInputElement){
    const selected=input.files?.[0];input.value='';
    if(!selected)return;
    setError('');try{onSelected(makeAttachment(selected));}catch(e){setError(e instanceof Error?e.message:'Choose a supported attachment.');}
  }
  async function record(){
    if(disabled||active.current||current.current)return;
    setError('');
    if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){setError('Voice recording is not available in this browser. You can attach an audio file.');return;}
    const type=['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4'].find(candidate=>MediaRecorder.isTypeSupported(candidate));
    if(!type){setError('This browser does not record in WhatsApp’s supported formats. Attach an audio file instead.');return;}
    active.current=true;setRecording(true);onRecording(true);
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
      if(!mounted.current||!active.current){stream.getTracks().forEach(t=>t.stop());return;}
      streamRef.current=stream;
      const recorder=new MediaRecorder(stream,{mimeType:type,audioBitsPerSecond:24000});
      current.current=recorder;
      const chunks:Blob[]=[];let size=0;let failed=false;
      const clear=()=>{stream.getTracks().forEach(t=>t.stop());streamRef.current=null;current.current=null;active.current=false;if(timer.current!==null)clearTimeout(timer.current);timer.current=null;};
      recorder.ondataavailable=event=>{if(!event.data.size)return;size+=event.data.size;if(size>16*1024*1024){failed=true;if(recorder.state==='recording')recorder.stop();return;}chunks.push(event.data);};
      recorder.onerror=()=>{failed=true;clear();if(mounted.current){setRecording(false);onRecording(false);setError('Recording interrupted. Please try again.');}};
      recorder.onstop=async()=>{
        clear();if(!mounted.current)return;
        setRecording(false);
        try{
          if(!failed&&chunks.length){const next=await recordedAttachment(new Blob(chunks,{type:recorder.mimeType||type}));if(mounted.current)onSelected(next);}
          else if(failed)throw new Error('Recording exceeded the size limit.');
        }catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not prepare voice note.');}
        finally{if(mounted.current)onRecording(false);}
      };
      recorder.start(1000);
      timer.current=window.setTimeout(()=>{if(recorder.state==='recording')recorder.stop();},120000);
    }catch{active.current=false;streamRef.current?.getTracks().forEach(t=>t.stop());streamRef.current=null;current.current=null;if(mounted.current){setRecording(false);onRecording(false);setError('Could not access the microphone. Check your browser microphone permission.');}}
  }
  return <div className="wa-media-composer">
    <input ref={fileInput} type="file" hidden accept={WA_MEDIA_ACCEPT} onChange={event=>choose(event.currentTarget)} aria-label="Select WhatsApp attachment"/>
    <input ref={cameraInput} type="file" hidden accept="image/jpeg,image/png" capture="environment" onChange={event=>choose(event.currentTarget)} aria-label="Capture WhatsApp photo"/>
    <div className="wa-media-buttons">
      <button type="button" className="button button-light" disabled={disabled||recording} onClick={()=>fileInput.current?.click()}><Paperclip size={16}/> Attach</button>
      <button type="button" className="button button-light" disabled={disabled||recording} onClick={()=>cameraInput.current?.click()}><Camera size={16}/> Camera</button>
      {recording?<button type="button" className="button button-light" onClick={stop}><Square size={16}/> Stop recording</button>
        :<button type="button" className="button button-light" disabled={disabled} onClick={()=>void record()}><Mic size={16}/> Voice note</button>}
    </div>
    {recording&&<p role="status">Recording… up to two minutes. Stop to review before sending.</p>}
    {attachment&&<div className="wa-media-draft"><div><strong>{attachment.voice?'Voice note':labels[attachment.kind]}</strong> · {attachment.file.name}
      <button type="button" className="button button-light" disabled={disabled||recording} aria-label="Remove attachment" onClick={()=>onSelected(null)}><X size={16}/></button></div>
      <DraftPreview attachment={attachment}/>
      {attachment.kind==='audio'&&<small>Audio sends without a caption. Any typed message stays separate.</small>}
    </div>}
    {error&&<p role="alert" className="chat-error">{error}</p>}
  </div>;
}

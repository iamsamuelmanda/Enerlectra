import { createHash } from 'node:crypto';

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type WhatsAppMediaKind = 'image' | 'audio' | 'video' | 'document';
export const WHATSAPP_MEDIA_MAX_BYTES = 16 * 1024 * 1024;
const mimeKinds: Readonly<Record<string, WhatsAppMediaKind>> = {
  'image/jpeg':'image', 'image/png':'image',
  'audio/aac':'audio', 'audio/amr':'audio', 'audio/mpeg':'audio', 'audio/mp4':'audio', 'audio/ogg':'audio',
  'video/mp4':'video', 'video/3gpp':'video',
  'application/pdf':'document', 'text/plain':'document', 'application/msword':'document',
  'application/vnd.ms-excel':'document', 'application/vnd.ms-powerpoint':'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'document',
};
const outboundVoiceMime = 'audio/ogg';
const MEDIA_ID = /^[0-9]{5,30}$/;
const WHATSAPP_ID = /^[0-9]{5,30}$/;
const mimeBase = (value: unknown) => typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : '';
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value==='object' && !Array.isArray(value));
const limit = (kind: WhatsAppMediaKind | 'sticker') => kind==='image' ? 5*1024*1024 : kind==='sticker' ? 500*1024 : WHATSAPP_MEDIA_MAX_BYTES;
export const mediaDigest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const fileNames: Record<string,string> = {'image/jpeg':'photo.jpg','image/png':'photo.png','image/webp':'sticker.webp','audio/ogg':'audio.ogg','audio/mp4':'audio.m4a','audio/mpeg':'audio.mp3','audio/aac':'audio.aac','video/mp4':'video.mp4','video/3gpp':'video.3gp','application/pdf':'document.pdf','text/plain':'document.txt'};
export function safeWhatsAppFilename(value: unknown, mime: string) {
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f/\\]/g,'_').trim().slice(0,180) : '';
  return name && name!=='.' && name!=='..' ? name : fileNames[mime] ?? 'attachment';
}
function signatureMatches(mime: string, data: Buffer) {
  const begins=(s:string)=>data.subarray(0,s.length).equals(Buffer.from(s));
  const hex=(s:string)=>data.subarray(0,s.length/2).equals(Buffer.from(s,'hex'));
  if (mime==='image/jpeg') return hex('ffd8ff');
  if (mime==='image/png') return hex('89504e470d0a1a0a');
  if (mime==='image/webp') return begins('RIFF')&&data.subarray(8,12).toString()==='WEBP';
  if (mime==='application/pdf') return begins('%PDF-');
  if (mime==='audio/ogg') return begins('OggS')&&data.subarray(0,4096).includes(Buffer.from('OpusHead'));
  if (['video/mp4','video/3gpp','audio/mp4'].includes(mime)) return data.subarray(4,8).toString()==='ftyp';
  if (mime==='audio/amr') return begins('#!AMR');
  if (mime==='audio/mpeg') return begins('ID3') || (data[0]===255&&(data[1]&0xe0)===0xe0);
  if (mime==='audio/aac') return begins('ID3') || (data[0]===255&&(data[1]&0xf6)===0xf0);
  if (mime.startsWith('application/vnd.openxmlformats-')) return hex('504b0304');
  if (['application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint'].includes(mime)) return hex('d0cf11e0a1b11ae1');
  if (mime==='text/plain') { try { new TextDecoder('utf-8',{fatal:true}).decode(data); return !data.includes(0); } catch {return false;} }
  return false;
}
export type WhatsAppMediaSubmission = { contactId:string; idempotencyKey:string; kind:WhatsAppMediaKind; mimeType:string; filename:string; caption:string|null; voice:boolean; bytes:Buffer; digest:string; fingerprint:string };

export function parseWhatsAppMediaSubmission(header: unknown, bytes: unknown): WhatsAppMediaSubmission | null {
  if (typeof header !== 'string' || header.length>6000 || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length>WHATSAPP_MEDIA_MAX_BYTES) return null;
  let data: unknown;
  try { data=JSON.parse(decodeURIComponent(header)); } catch { return null; }
  if (!isObject(data)) return null;
  const {contactId,idempotencyKey}=data;
  const mimeType=mimeBase(data.mimeType);
  const kind=mimeKinds[mimeType];
  const filename=safeWhatsAppFilename(data.filename,mimeType);
  const caption = typeof data.caption==='string' ? data.caption.trim() || null : null;
  const voice = data.voice===true;
  if (!kind || typeof contactId!=='string' || typeof idempotencyKey!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,168}$/.test(idempotencyKey) ||
      (data.kind!==kind) || (caption && (caption.length>1024 || kind==='audio')) ||
      (voice && (kind!=='audio'||mimeType!==outboundVoiceMime)) || bytes.length>limit(kind) || !signatureMatches(mimeType,bytes)) return null;
  const digest=mediaDigest(bytes);
  const fingerprint=createHash('sha256').update(JSON.stringify([contactId,kind,mimeType,filename,caption,voice,digest])).digest('hex');
  return {contactId,idempotencyKey,kind,mimeType,filename,caption,voice,bytes,digest,fingerprint};
}

type Credentials={phoneNumberId:string; accessToken:string; graphApiVersion:string};
function validCredentials(input: Credentials) {
  if (!WHATSAPP_ID.test(input.phoneNumberId)||!input.accessToken||!/^v[0-9]+\.[0-9]+$/.test(input.graphApiVersion)) throw new Error('WHATSAPP_MEDIA_CONNECTION_INVALID');
}
export async function uploadWhatsAppMedia(input: Credentials, media: WhatsAppMediaSubmission, fetcher:FetchLike=fetch):Promise<string> {
  validCredentials(input);
  const form = new FormData();
  form.append('messaging_product','whatsapp');form.append('type',media.mimeType);
  form.append('file',new Blob([new Uint8Array(media.bytes)],{type:media.mimeType}),media.filename);
  let response:Response;
  try {response=await fetcher(new URL('https://graph.facebook.com/'+input.graphApiVersion+'/'+input.phoneNumberId+'/media'),{
    method:'POST',headers:{authorization:'Bearer '+input.accessToken},body:form,redirect:'error',signal:AbortSignal.timeout(30000),
  });} catch {throw new Error('WHATSAPP_MEDIA_UPLOAD_FAILED');}
  const payload:unknown=await response.json().catch(()=>null);
  if (!response.ok||!isObject(payload)||typeof payload.id!=='string'||!MEDIA_ID.test(payload.id)) throw new Error('WHATSAPP_MEDIA_UPLOAD_FAILED');
  return payload.id;
}

// Do not fetch arbitrary media URLs or follow a provider redirect while carrying credentials.
// Meta returns a signed attachment URL on the fixed host documented for Cloud API.
export async function downloadWhatsAppMedia(input:Credentials, mediaId:string, expectedKind:string, expectedDigest:unknown, fetcher:FetchLike=fetch):Promise<{bytes:Buffer;mimeType:string}> {
  validCredentials(input);
  if(!MEDIA_ID.test(mediaId))throw new Error('WHATSAPP_MEDIA_UNAVAILABLE');
  const metadataUrl=new URL('https://graph.facebook.com/'+input.graphApiVersion+'/'+mediaId);
  metadataUrl.searchParams.set('phone_number_id',input.phoneNumberId);
  const options:RequestInit={headers:{authorization:'Bearer '+input.accessToken},redirect:'error',signal:AbortSignal.timeout(20000)};
  const metadata=await fetcher(metadataUrl,options);
  const info:unknown=await metadata.json().catch(()=>null);
  if(!metadata.ok||!isObject(info)||typeof info.url!=='string')throw new Error('WHATSAPP_MEDIA_UNAVAILABLE');
  const mime=mimeBase(info.mime_type);
  const kind=mime==='image/webp'?'sticker':mimeKinds[mime];
  const size=Number(info.file_size);
  if(!kind||kind!==expectedKind||!Number.isSafeInteger(size)||size<1||size>limit(kind))throw new Error('WHATSAPP_MEDIA_UNSUPPORTED');
  const url=new URL(info.url);
  if(url.protocol!=='https:'||url.hostname!=='lookaside.fbsbx.com'||url.port||url.username||url.password||!url.pathname.startsWith('/whatsapp_business/attachments/'))throw new Error('WHATSAPP_MEDIA_UNAVAILABLE');
  const response=await fetcher(url,options);
  if(!response.ok||!response.body||mimeBase(response.headers.get('content-type'))!==mime)throw new Error('WHATSAPP_MEDIA_UNAVAILABLE');
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];let total=0;
  try{
    while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;
      if(total>size||total>limit(kind)){await reader.cancel();throw new Error('WHATSAPP_MEDIA_UNSUPPORTED');}chunks.push(part.value);}
  }finally{reader.releaseLock();}
  const bytes=Buffer.concat(chunks,total);
  if(total!==size||!signatureMatches(mime,bytes))throw new Error('WHATSAPP_MEDIA_UNSUPPORTED');
  const actual=mediaDigest(bytes);
  for(const digest of [expectedDigest,info.sha256]) {
    if(typeof digest==='string'&&digest.length&&digest!==actual&&digest!==Buffer.from(actual,'hex').toString('base64')) throw new Error('WHATSAPP_MEDIA_UNAVAILABLE');
  }
  return {bytes,mimeType:mime};
}

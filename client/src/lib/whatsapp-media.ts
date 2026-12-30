export type MediaKind='image'|'video'|'audio'|'document';
const kinds:Readonly<Record<string,MediaKind>>={
  'image/jpeg':'image','image/png':'image','video/mp4':'video','video/3gpp':'video',
  'audio/aac':'audio','audio/amr':'audio','audio/mpeg':'audio','audio/mp4':'audio','audio/ogg':'audio',
  'application/pdf':'document','text/plain':'document','application/msword':'document',
  'application/vnd.ms-excel':'document','application/vnd.ms-powerpoint':'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'document',
};
export const WA_MEDIA_ACCEPT=Object.keys(kinds).join(',');
export type Attachment={file:File;kind:MediaKind;mimeType:string;voice:boolean};
export function makeAttachment(file:File,voice=false):Attachment{
  const mimeType=file.type.split(';')[0].trim().toLowerCase();
  const kind=kinds[mimeType];
  if(!kind||!file.size||file.size>(kind==='image'?5:16)*1024*1024||voice&&mimeType!=='audio/ogg')
    throw new Error('Choose a JPG/PNG photo up to 5 MB or a supported video, audio or document up to 16 MB.');
  return {file,kind,mimeType,voice};
}

// Chrome records Opus audio in WebM, whereas the WhatsApp voice-message API
// requires Ogg Opus. Repackage the original Opus packets without re-encoding or
// transmitting microphone data. Only an audio-only, unlaced Opus WebM is accepted.
const children=new Set([0x18538067,0x1654ae6b,0x1f43b675,0xa0]);
function elementVint(data:Uint8Array,offset:number,keepMarker=false){
  if(offset>=data.length||data[offset]===0)throw new Error('Invalid recording.');
  const first=data[offset];let length=1,mask=0x80;while(!(first&mask)){mask>>=1;length++;}
  if(offset+length>data.length||length>8)throw new Error('Invalid recording.');
  let value=first&(keepMarker?0xff:mask-1),unknown=!keepMarker&&value===mask-1;
  for(let i=1;i<length;i++){value=value*256+data[offset+i];unknown=unknown&&data[offset+i]===255;}
  if(!unknown&&!Number.isSafeInteger(value))throw new Error('Invalid recording.');
  return {value,length,unknown};
}
function uint(data:Uint8Array){return data.reduce((v,x)=>v*256+x,0);}
function packetSamples(packet:Uint8Array){
  if(!packet.length)throw new Error('Invalid audio packet.');
  const config=packet[0]>>3,mode=packet[0]&3;
  const perFrame=config<12?[480,960,1920,2880][config%4]:config<16?[480,960][config%2]:[120,240,480,960][config%4];
  const count=mode===0?1:mode===3?(packet[1]??0)&0x3f:2;
  const samples=perFrame*count;if(samples<1||samples>5760)throw new Error('Invalid audio duration.');return samples;
}
function oggPage(packet:Uint8Array,serial:number,index:number,position:bigint,flags:number) {
  const segments=Math.floor(packet.length/255)+1;
  if(segments>255)throw new Error('Audio packet too large.');
  const page=new Uint8Array(27+segments+packet.length);const view=new DataView(page.buffer);
  page.set([79,103,103,83,0,flags]);view.setBigUint64(6,position,true);
  view.setUint32(14,serial,true);view.setUint32(18,index,true);page[26]=segments;
  for(let n=0;n<segments;n++)page[27+n]=n===segments-1?packet.length%255:255;
  page.set(packet,27+segments);
  let crc=0;for(const byte of page){crc=(crc^(byte<<24))>>>0;for(let b=0;b<8;b++)crc=((crc<<1)^((crc&0x80000000)?0x04c11db7:0))>>>0;}
  view.setUint32(22,crc,true);return page;
}
export function webmOpusToOgg(data:Uint8Array,serial=crypto.getRandomValues(new Uint32Array(1))[0]) {
  if(!data.length||data.length>16*1024*1024)throw new Error('The recording is too large.');
  const packets:Uint8Array[]=[];let privateHeader:Uint8Array|undefined;let track=0;
  function walk(from:number,to:number,depth=0){
    if(depth>8)throw new Error('Invalid recording.');
    for(let offset=from;offset<to;){
      const id=elementVint(data,offset,true);offset+=id.length;
      const size=elementVint(data,offset);offset+=size.length;
      const end=size.unknown?to:offset+size.value;
      if(end>to||end<offset)throw new Error('Invalid recording.');
      if(id.value===0xae){ // TrackEntry
        let number=0,type=0,codec='',head:Uint8Array|undefined;
        for(let i=offset;i<end;){
          const key=elementVint(data,i,true);i+=key.length;const length=elementVint(data,i);i+=length.length;
          if(length.unknown||i+length.value>end)throw new Error('Invalid track.');
          const value=data.subarray(i,i+length.value);i+=length.value;
          if(key.value===0xd7)number=uint(value);if(key.value===0x83)type=uint(value);
          if(key.value===0x86)codec=new TextDecoder().decode(value);if(key.value===0x63a2)head=value;
        }
        if(type===2&&codec==='A_OPUS'&&head?.length&&new TextDecoder().decode(head.subarray(0,8))==='OpusHead'&&head[9]===1){
          if(track)throw new Error('Multiple audio tracks are not supported.');track=number;privateHeader=head;
        }
      }else if(id.value===0xa3||id.value===0xa1){
        const channel=elementVint(data,offset),flags=data[offset+channel.length+2];
        if(channel.value===track&&track){
          if(flags===undefined||(flags&0x06)!==0||offset+channel.length+3>=end)throw new Error('Unsupported audio packet.');
          packets.push(data.subarray(offset+channel.length+3,end));
        }
      }else if(children.has(id.value))walk(offset,end,depth+1);
      else if(size.unknown)throw new Error('Invalid recording size.');
      offset=end;
    }
  }
  walk(0,data.length);
  if(!privateHeader||!track||!packets.length)throw new Error('Could not prepare a mono Opus voice note.');
  const vendor=new TextEncoder().encode('Enerlectra');
  const tags=new Uint8Array(16+vendor.length);tags.set(new TextEncoder().encode('OpusTags'));new DataView(tags.buffer).setUint32(8,vendor.length,true);tags.set(vendor,12);
  const pages=[oggPage(privateHeader,serial,0,0n,2),oggPage(tags,serial,1,0n,0)];
  let position=0n;
  packets.forEach((packet,index)=>{position+=BigInt(packetSamples(packet));pages.push(oggPage(packet,serial,index+2,position,index===packets.length-1?4:0));});
  // One contiguous payload fits the checked size bound.
  const total=pages.reduce((v,p)=>v+p.length,0);if(total>16*1024*1024)throw new Error('The recording is too large.');
  const result=new Uint8Array(total);let offset=0;
  for(const p of pages){result.set(p,offset);offset+=p.length;}
  return result;
}
export async function recordedAttachment(blob:Blob):Promise<Attachment>{
  if(blob.type.startsWith('audio/ogg'))return makeAttachment(new File([blob],'voice-note.ogg',{type:'audio/ogg'}),true);
  if(blob.type.startsWith('audio/webm')){
    const ogg=webmOpusToOgg(new Uint8Array(await blob.arrayBuffer()));
    return makeAttachment(new File([ogg],'voice-note.ogg',{type:'audio/ogg'}),true);
  }
  if(blob.type.startsWith('audio/mp4'))return makeAttachment(new File([blob],'audio-recording.m4a',{type:'audio/mp4'}));
  throw new Error('This browser did not produce a supported recording. Try attaching an audio file.');
}

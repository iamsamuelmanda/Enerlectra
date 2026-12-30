export interface WhatsAppTextSendInput {
  phoneNumberId: string;
  recipient: string;
  text: string;
  accessToken: string;
  graphApiVersion: string;
}
export interface WhatsAppTextSendResult { messageId: string; }
export function isWhatsAppCustomerServiceWindowOpen(lastInboundAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastInboundAt) return false;
  const timestamp = Date.parse(lastInboundAt);
  const age = now - timestamp;
  return Number.isFinite(timestamp) && age >= 0 && age < 24 * 60 * 60 * 1000;
}
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export async function sendWhatsAppTextMessage(
  input: WhatsAppTextSendInput,
  fetcher: FetchLike = fetch,
): Promise<WhatsAppTextSendResult> {
  if (!/^[0-9]{5,30}$/.test(input.phoneNumberId) ||
      !/^[1-9][0-9]{7,14}$/.test(input.recipient) ||
      !input.text.trim() || input.text.length > 4096 ||
      !input.accessToken || !/^v[0-9]+\.[0-9]+$/.test(input.graphApiVersion)) {
    throw new Error('WHATSAPP_OUTBOUND_PAYLOAD_INVALID');
  }
  const url = new URL('https://graph.facebook.com/' + input.graphApiVersion + '/' +
    encodeURIComponent(input.phoneNumberId) + '/messages');
  return postWhatsAppMessage(url, input.accessToken, {
    messaging_product:'whatsapp',recipient_type:'individual',to:input.recipient,
    type:'text',text:{preview_url:false,body:input.text},
  }, fetcher);
}

/** A file previously uploaded by this tenant's WhatsApp phone number. */
export async function sendWhatsAppMediaMessage(input: {
  phoneNumberId:string;recipient:string;accessToken:string;graphApiVersion:string;
  kind:'image'|'audio'|'video'|'document';mediaId:string;caption:string|null;filename:string;voice:boolean;
},fetcher:FetchLike=fetch):Promise<WhatsAppTextSendResult> {
  if(!/^[0-9]{5,30}$/.test(input.phoneNumberId)||!/^[1-9][0-9]{7,14}$/.test(input.recipient)||
     !/^[0-9]{5,30}$/.test(input.mediaId)||!input.accessToken||!/^v[0-9]+\.[0-9]+$/.test(input.graphApiVersion)) {
    throw new Error('WHATSAPP_OUTBOUND_PAYLOAD_INVALID');
  }
  const media:Record<string,unknown>={id:input.mediaId};
  if(input.caption&&input.kind!=='audio')media.caption=input.caption;
  if(input.kind==='document')media.filename=input.filename;
  if(input.kind==='audio'&&input.voice)media.voice=true;
  return postWhatsAppMessage(new URL('https://graph.facebook.com/'+input.graphApiVersion+'/'+input.phoneNumberId+'/messages'),input.accessToken,{
    messaging_product:'whatsapp',recipient_type:'individual',to:input.recipient,type:input.kind,[input.kind]:media,
  }, fetcher);
}

export interface WhatsAppTemplateSendInput {
  phoneNumberId: string;
  recipient: string;
  templateName: string;
  languageCode: string;
  bodyParameters: string[];
  accessToken: string;
  graphApiVersion: string;
}

/**
 * Business-initiated message outside the 24-hour window. Meta only delivers it
 * when the named template is approved for the business's WhatsApp account.
 */
export async function sendWhatsAppTemplateMessage(
  input: WhatsAppTemplateSendInput,
  fetcher: FetchLike = fetch,
): Promise<WhatsAppTextSendResult> {
  if (!/^[0-9]{5,30}$/.test(input.phoneNumberId) ||
      !/^[1-9][0-9]{7,14}$/.test(input.recipient) ||
      !/^[a-z0-9_]{1,512}$/.test(input.templateName) ||
      !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(input.languageCode) ||
      input.bodyParameters.length > 20 ||
      input.bodyParameters.some(value => typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\n\t]| {5,}/.test(value)) ||
      !input.accessToken || !/^v[0-9]+\.[0-9]+$/.test(input.graphApiVersion)) {
    throw new Error('WHATSAPP_OUTBOUND_PAYLOAD_INVALID');
  }
  const url = new URL('https://graph.facebook.com/' + input.graphApiVersion + '/' +
    encodeURIComponent(input.phoneNumberId) + '/messages');
  return postWhatsAppMessage(url, input.accessToken, {
    messaging_product:'whatsapp',recipient_type:'individual',to:input.recipient,type:'template',
    template:{
      name:input.templateName,language:{code:input.languageCode},
      ...(input.bodyParameters.length ? {components:[{type:'body',parameters:input.bodyParameters.map(text=>({type:'text',text}))}]} : {}),
    },
  }, fetcher);
}

async function postWhatsAppMessage(url: URL, accessToken: string, body: Record<string,unknown>, fetcher: FetchLike): Promise<WhatsAppTextSendResult> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method:'POST',
      headers:{authorization:'Bearer ' + accessToken,'content-type':'application/json'},
      body:JSON.stringify(body),redirect:'error',
      signal:AbortSignal.timeout(20000),
    });
  } catch {
    // A network timeout may happen after Meta accepted the request. Never blindly retry.
    throw new Error('WHATSAPP_META_SEND_OUTCOME_UNKNOWN');
  }
  let payload: unknown;
  try { payload = await response.json(); } catch { payload = null; }
  const root = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string,unknown> : {};
  const messages = Array.isArray(root.messages) ? root.messages : [];
  const first = messages[0] !== null && typeof messages[0] === 'object' && !Array.isArray(messages[0])
    ? messages[0] as Record<string,unknown> : {};
  if (!response.ok || typeof first.id !== 'string' || !/^wamid\./.test(first.id)) {
    const error = root.error !== null && typeof root.error === 'object' && !Array.isArray(root.error)
      ? root.error as Record<string,unknown> : {};
    // A provider or proxy error can arrive after acceptance. Only a structured
    // provider rejection in a 4xx response is safe to retry with a new key.
    if (response.status < 400 || response.status >= 500 || typeof error.code !== 'number') {
      throw new Error('WHATSAPP_META_SEND_OUTCOME_UNKNOWN');
    }
    throw new Error('WHATSAPP_META_SEND_REJECTED_' + String(error.code));
  }
  return {messageId:first.id};
}

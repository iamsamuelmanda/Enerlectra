// Enerlectra Market sourcing page. Submits a request, then (from the private emailed link) confirms
// the email, shows Ellie's picks and the exact enquiries, takes the buyer's one approval, and shows
// the answer. The private key lives only in the link's #fragment and is sent in POST bodies.
// Everything shown comes from the server and is written with textContent, never as HTML.
const API = '/api/market/sourcing';

export const sourcingMessages = {
  ITEM_REQUIRED: 'Add the exact item or model.', QUANTITY_INVALID: 'Add a quantity between 1 and 100,000.',
  DESTINATION_REQUIRED: 'Add where it should be delivered.', NEED_BY_INVALID: 'Pick a need-by date after today and within a year.',
  EMAIL_INVALID: 'Check the email address.', TOO_MANY_REQUESTS: 'Too many requests from here. Try again later.',
  NOT_FOUND: 'This link is not valid. Check you opened the whole link from the email.', LINK_EXPIRED: 'This link has expired. Please send the request again.',
  ENQUIRIES_INVALID: 'Pick at least one supplier to ask.', ALREADY_APPROVED: 'You already approved this request.',
  MARKET_SOURCING_CLOSED: 'Sourcing requests are not open yet.',
};

const STAGE_TEXT = {
  CONFIRM_EMAIL: 'Confirming your email…', SEARCHING: 'Ellie is checking suppliers…',
  NO_MATCH: 'Ellie could not find a supplier who can meet this request. Nobody was contacted.',
  READY_TO_APPROVE: 'Ellie found these suppliers. Untick any you do not want her to ask, then approve. Nothing is sent until you do.',
  IN_PROGRESS: 'Ellie has asked the suppliers you approved.', CANCELLED: 'You cancelled this request. No more emails will be sent.', CLOSED: 'This request is closed.',
};

function el(doc, tag, text, cls) { const n = doc.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; }

export function parseLink(hash) {
  const params = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  const r = params.get('r'); const k = params.get('k');
  return r && k && /^[0-9a-f-]{36}$/i.test(r) && /^[A-Za-z0-9_-]{43}$/.test(k) ? { id: r, key: k } : null;
}

async function post(fetcher, path, body) {
  const response = await fetcher(API + path, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.code || 'ERROR'), { code: data.code });
  return data;
}

export function renderRequest(doc, view, onApprove, onCancel) {
  const box = el(doc, 'div', null, 'market-sourcing-request');
  box.append(el(doc, 'h2', `${view.item.quantity} x ${view.item.model}`), el(doc, 'p', `Delivered to ${view.item.destination} by ${view.item.needBy}`));
  box.append(el(doc, 'p', STAGE_TEXT[view.stage] ?? '', 'market-sourcing-stage'));
  if (view.stage === 'READY_TO_APPROVE') {
    const form = el(doc, 'form'); form.noValidate = true;
    for (const p of view.picks) {
      const item = el(doc, 'fieldset', null, 'market-sourcing-pick');
      const label = el(doc, 'label'); const box2 = doc.createElement('input'); box2.type = 'checkbox'; box2.name = 'enquiry'; box2.value = p.enquiryId; box2.checked = true;
      label.append(box2, el(doc, 'strong', ` ${p.supplier}`)); item.append(label, el(doc, 'p', p.reason));
      if (p.unknowns.length) { const ul = el(doc, 'ul'); for (const u of p.unknowns) ul.append(el(doc, 'li', `Still to confirm: ${u}`)); item.append(ul); }
      const details = el(doc, 'details'); details.append(el(doc, 'summary', 'The exact email Ellie will send'), el(doc, 'p', `To: ${p.message.to}`), el(doc, 'p', `Subject: ${p.message.subject}`), el(doc, 'pre', p.message.text));
      item.append(details); form.append(item);
    }
    const follow = el(doc, 'label', 'Follow-ups if a supplier does not answer '); const select = doc.createElement('select'); select.name = 'follow_up_max';
    for (const [v, t] of [['0', 'none'], ['1', 'one, after 2 days'], ['2', 'up to two, 2 days apart']]) { const o = el(doc, 'option', t); o.value = v; if (v === '1') o.selected = true; select.append(o); }
    follow.append(select); form.append(follow);
    form.append(el(doc, 'button', 'Approve and let Ellie send these', 'btn dark'));
    form.addEventListener('submit', (e) => { e.preventDefault(); const ids = [...form.querySelectorAll('input[name=enquiry]:checked')].map(i => i.value); onApprove(ids, Number(select.value)); });
    box.append(form);
  }
  if (view.answer) {
    const a = view.answer;
    if (a.state === 'OPTIONS_READY') {
      box.append(el(doc, 'h3', 'Options you can act on'));
      for (const o of a.options) { box.append(el(doc, 'p', `${o.kind === 'SPLIT' ? 'Split order: ' : ''}${o.suppliers.join(' + ')}: ${o.deliveredTotal.currency} ${o.deliveredTotal.amount.toLocaleString('en')} delivered, ${o.quantity} units, by ${o.latestDelivery}. ${o.caveats.join('; ')}.`));
        if(o.kind==='FULL'&&/^[0-9a-f-]{36}$/i.test(o.offerId??'')){
          const link=el(doc,'a','Prepare purchase in Platform','btn');link.href='https://app.enerlectra.com/workspace/capabilities/STOCK?marketOffer='+encodeURIComponent(o.offerId);box.append(link);
          box.append(el(doc,'small','Sign in with the email used for this request. Nothing is ordered until you decide.'));
        }
      }
      if (a.notes.length) { box.append(el(doc, 'h3', 'Not counted')); for (const n of a.notes) box.append(el(doc, 'p', n)); }
      box.append(el(doc, 'p', 'These are quotes, not reservations. You decide whether to order, directly with the supplier.'));
    } else if (a.state === 'AWAITING_REPLIES') {
      box.append(el(doc, 'p', `Waiting on: ${a.waitingOn.join(', ')}. ${a.nextStep}`));
    } else {
      box.append(el(doc, 'h3', 'No confirmed option')); for (const r of a.reasons) box.append(el(doc, 'p', r)); box.append(el(doc, 'p', a.nextStep));
    }
  }
  if (view.stage === 'READY_TO_APPROVE' || view.stage === 'IN_PROGRESS') {
    const cancel = el(doc, 'button', 'Cancel this request', 'btn'); cancel.type = 'button'; cancel.addEventListener('click', onCancel); box.append(cancel);
  }
  return box;
}

export async function startSourcing(root = document, fetcher = globalThis.fetch, hash = globalThis.location?.hash ?? '') {
  const doc = root.ownerDocument ?? root;
  const status = root.querySelector('[data-sourcing-status]'); const form = root.querySelector('[data-sourcing-form]'); const holder = root.querySelector('[data-sourcing-request]');
  if (!status || !form || !holder) return;
  const say = (t) => { status.textContent = t; };
  const link = parseLink(hash);
  const show = (view) => {
    holder.replaceChildren(renderRequest(doc, view,
      async (ids, followUpMax) => { try { show(await post(fetcher, `/requests/${link.id}/approve`, { key: link.key, enquiry_ids: ids, follow_up_max: followUpMax })); } catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong. Try again.'); } },
      async () => { try { show(await post(fetcher, `/requests/${link.id}/cancel`, { key: link.key })); } catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong.'); } }));
    holder.hidden = false; say('');
  };
  if (link) {
    say('Opening your request…');
    try { show(await post(fetcher, `/requests/${link.id}/verify`, { key: link.key })); } catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong. Try again.'); }
    return;
  }
  let open = null;
  try { const r = await fetcher(API + '/status', { credentials: 'omit', headers: { Accept: 'application/json' } }); open = r.ok ? await r.json() : null; } catch { open = null; }
  if (!open?.open) { say(sourcingMessages.MARKET_SOURCING_CLOSED); return; }
  root.querySelector('[data-sourcing-consent]').textContent = String(open.consent ?? '');
  form.hidden = false; say('');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.alternatives = data.alternatives ? String(data.alternatives).split(/[,/]/).map(s => s.trim()).filter(Boolean) : [];
    data.quantity = Number(data.quantity);
    try { await post(fetcher, '/requests', data); form.hidden = true; say('Check your email for a private link. Ellie starts once you open it.'); }
    catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong. Try again.'); }
  });
}

if (typeof document !== 'undefined' && document.querySelector?.('[data-sourcing-root]')) startSourcing(document.querySelector('[data-sourcing-root]'));

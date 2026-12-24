// Enerlectra Market: the "get new deals every Monday" email box. It shows only when the sign-up is open
// (the server answers /follow/status), so the page never offers something that can't work yet.
// Used on the Market feed and on each brief page; any element with data-market-follow gets a box.
const API = '/api/market/follow';

export const followMessages = {
  MARKET_FOLLOW_EMAIL_INVALID: 'Check the email address and try again.',
  MARKET_FOLLOW_LIMIT: 'Too many tries from here in the last hour. Try again later.',
  MARKET_FOLLOW_BUSY: 'Sign-ups are busy today. Please try again tomorrow.',
};

function box(doc, consent) {
  const form = doc.createElement('form');
  form.className = 'wrap market-inner market-follow-form';
  form.noValidate = true;
  form.innerHTML = `<h2>Get new deals every Monday</h2>
<p class="market-follow-consent"></p>
<div class="market-follow-row"><label><span class="market-follow-label">Email address</span><input name="email" type="email" required maxlength="254" autocomplete="email" inputmode="email" placeholder="you@company.com"></label>
<button type="submit" class="btn dark">Sign up</button></div>
<label class="market-hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
<p class="market-follow-status" role="status" aria-live="polite"></p>`;
  form.querySelector('.market-follow-consent').textContent = consent + ' We email you once to confirm first.';
  return form;
}

export async function startFollow(root = document, fetcher = globalThis.fetch, path = globalThis.location?.pathname ?? '/market/') {
  const places = [...root.querySelectorAll('[data-market-follow]')];
  if (!places.length) return 0;
  let status;
  try {
    const response = await fetcher(API + '/status', {credentials:'omit', headers:{Accept:'application/json'}, signal:AbortSignal.timeout(8000)});
    status = response.ok ? await response.json() : null;
  } catch { status = null; }
  if (!status?.open) return 0;
  for (const place of places) {
    const form = box(root.ownerDocument ?? root, String(status.consent ?? ''));
    const note = form.querySelector('.market-follow-status');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const button = form.querySelector('button[type=submit]');
      button.disabled = true; note.textContent = 'Sending…';
      try {
        const response = await fetcher(API, {method:'POST', credentials:'omit', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({email:data.email, website:data.website, page:path}), signal:AbortSignal.timeout(10000)});
        const body = await response.json().catch(() => ({}));
        if (!response.ok) { note.textContent = followMessages[body.code] ?? 'That didn’t work. Please try again.'; return; }
        form.reset();
        note.textContent = 'Check your inbox for an email from Enerlectra Market and press Confirm. Nothing else is sent until you do.';
      } catch { note.textContent = 'That didn’t work. Check your connection and try again.'; }
      finally { button.disabled = false; }
    });
    place.replaceChildren(form);
    place.hidden = false;
  }
  return places.length;
}

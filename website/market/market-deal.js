// Enerlectra Market: one deal's brief page. The page itself is rendered by the server;
// this adds the Share button and a Back link that returns to the feed as it was left.
import { startFollow } from './market-follow.js';

export const RETURN_KEY = 'market:return';

/** The feed address to go back to: only a same-site /market/ address saved by the feed, otherwise /market/. */
export function backHref(saved) {
  try {
    const url = JSON.parse(saved ?? 'null')?.url;
    return typeof url === 'string' && /^\/market\/(\?[\w=&%+.-]*)?$/.test(url) ? url : '/market/';
  } catch { return '/market/'; }
}

/** Share with the phone's share sheet where there is one, otherwise copy the link. */
export async function shareDeal(button, status, nav = globalThis.navigator) {
  const url = button.dataset.shareUrl, title = button.dataset.shareTitle;
  try {
    if (nav?.share) { await nav.share({title, url}); return 'shared'; }
    await nav.clipboard.writeText(url);
    if (status) status.textContent = 'Link copied.';
    return 'copied';
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    if (status) status.textContent = 'Copy this link: ' + url;
    return 'failed';
  }
}

export function startDealPage(root = document, storage = globalThis.sessionStorage) {
  for (const button of root.querySelectorAll('[data-share-url]')) {
    const status = button.parentElement?.querySelector('.market-share-status');
    button.addEventListener('click', () => void shareDeal(button, status));
  }
  const back = root.querySelector('[data-market-back]');
  if (back) back.setAttribute('href', backHref(storage?.getItem(RETURN_KEY)));
  // On a brief page (it has the Back link), the weekly email box goes under the brief. It shows only once the sign-up is open.
  const main = root.querySelector('main');
  if (!back || !main) return;
  if (!root.querySelector('[data-market-follow]')) {
    const place = (root.ownerDocument ?? root).createElement('section');
    place.className = 'market-follow'; place.hidden = true; place.setAttribute('data-market-follow', ''); place.setAttribute('aria-label', 'Get Market by email');
    main.append(place);
  }
  void startFollow(root);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => startDealPage()); else startDealPage();
}

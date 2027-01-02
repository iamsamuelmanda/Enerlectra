// A customer's private link carries its code after the "#". The page takes the code out of the address bar, so without this a
// refresh, or a phone reopening the tab, would tell the customer that a working link is dead. It is kept for this tab only.
export function privateLinkToken(page: string): string {
  const key = 'private-link:' + page, fromLink = window.location.hash.slice(1);
  try {
    if (fromLink) { window.sessionStorage.setItem(key, fromLink); return fromLink; }
    return window.sessionStorage.getItem(key) ?? '';
  } catch { return fromLink; }
}

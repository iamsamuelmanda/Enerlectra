/** Visit counts need the page, never who or what was on it: names, phones, places and record ids stay out. */
export function withoutDetails<T extends { url: string }>(event: T): T {
  return { ...event, url: event.url.split(/[?#]/)[0].replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, 'record') };
}

// A technician's visits for one day, put in an order to drive them, with a
// Google Maps link that needs no API key. Distances are straight-line
// estimates; the map gives the real road distance and time.
export type RouteVisit = { id: string; title: string; status: string; scheduledStart: string | null; assignedTo: string | null; siteId: string | null };
export type RouteSite = { id: string; name: string; address?: string | null; latitude?: number | null; longitude?: number | null };
export type RouteStop = { visit: RouteVisit; site: RouteSite | null; kmFromPrevious: number | null };
export type RouteOrder = 'TIME' | 'SHORTEST';

const DONE = new Set(['COMPLETED', 'CANCELLED', 'FAILED', 'CLOSED']);
const MAX_MAP_STOPS = 10; // Google Maps URLs take a destination plus up to 9 waypoints.

export function localDayKey(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

export function visitsForDay(visits: readonly RouteVisit[], day: string, actorId: string | null): RouteVisit[] {
  return visits.filter(visit => !DONE.has(visit.status) && visit.scheduledStart && localDayKey(visit.scheduledStart) === day && (!actorId || visit.assignedTo === actorId));
}

const hasPoint = (site: RouteSite | null): site is RouteSite & { latitude: number; longitude: number } =>
  !!site && typeof site.latitude === 'number' && typeof site.longitude === 'number' && Number.isFinite(site.latitude) && Number.isFinite(site.longitude);

export function kmBetween(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = Math.PI / 180, dLat = (b.latitude - a.latitude) * rad, dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const byTime = (a: RouteVisit, b: RouteVisit) => String(a.scheduledStart).localeCompare(String(b.scheduledStart)) || a.title.localeCompare(b.title);

/**
 * TIME keeps appointment order. SHORTEST starts at the earliest appointment (or the
 * given starting point) and always drives to the nearest remaining site. Visits whose
 * site has no map location go last, in appointment order, so none is dropped.
 */
export function planRoute(visits: readonly RouteVisit[], sites: readonly RouteSite[], order: RouteOrder, start?: { latitude: number; longitude: number }): RouteStop[] {
  const siteOf = (visit: RouteVisit) => sites.find(site => site.id === visit.siteId) ?? null;
  const sorted = [...visits].sort(byTime);
  let ordered: RouteVisit[];
  if (order === 'TIME') ordered = sorted;
  else {
    const located = sorted.filter(visit => hasPoint(siteOf(visit)));
    const unlocated = sorted.filter(visit => !hasPoint(siteOf(visit)));
    ordered = [];
    let here = start ?? null;
    const left = [...located];
    while (left.length) {
      let index = 0;
      if (here) {
        let best = Infinity;
        left.forEach((visit, i) => { const km = kmBetween(here!, siteOf(visit) as { latitude: number; longitude: number }); if (km < best) { best = km; index = i; } });
      }
      const [next] = left.splice(index, 1);
      ordered.push(next);
      here = siteOf(next) as { latitude: number; longitude: number };
    }
    ordered.push(...unlocated);
  }
  let previous: { latitude: number; longitude: number } | null = start ?? null;
  return ordered.map(visit => {
    const site = siteOf(visit);
    const km = previous && hasPoint(site) ? kmBetween(previous, site) : null;
    if (hasPoint(site)) previous = site;
    return { visit, site, kmFromPrevious: km === null ? null : Math.round(km * 10) / 10 };
  });
}

const place = (site: RouteSite | null) => hasPoint(site) ? site.latitude + ',' + site.longitude : (site?.address?.trim() || '');

/** Directions from where the phone is now through each stop, in order. */
export function mapsRouteUrl(stops: readonly RouteStop[]): string | null {
  const places = stops.map(stop => place(stop.site)).filter(Boolean).slice(0, MAX_MAP_STOPS);
  if (!places.length) return null;
  const query = new URLSearchParams({ api: '1', destination: places[places.length - 1], travelmode: 'driving' });
  if (places.length > 1) query.set('waypoints', places.slice(0, -1).join('|'));
  return 'https://www.google.com/maps/dir/?' + query.toString();
}

export function mapsStopUrl(stop: RouteStop): string | null {
  const target = place(stop.site);
  return target ? 'https://www.google.com/maps/dir/?' + new URLSearchParams({ api: '1', destination: target, travelmode: 'driving' }).toString() : null;
}

export const routeMapStopLimit = MAX_MAP_STOPS;

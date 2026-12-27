import { useMemo, useState } from 'react';
import './day-route.css';
import { MapPin, Navigation } from 'lucide-react';
import type { NativeCapabilityRecord, Site } from '@/lib/operational-api';
import { localDayKey, mapsRouteUrl, mapsStopUrl, routeMapStopLimit, planRoute, visitsForDay, type RouteOrder, type RouteStop, type RouteVisit } from '@/lib/day-route';
import { GOOGLE_MAPS_API_KEY } from '@/lib/google-maps';
import { InAppRouteMap } from './SiteMapComponents';

type Props = { visits: NativeCapabilityRecord[]; sites: Site[]; currentActorId: string };

const text = (value: unknown) => typeof value === 'string' && value ? value : null;
const time = (value: string | null) => value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

function stopCoords(stop: RouteStop): { lat: number; lng: number; label: string } | null {
  if (stop.site && typeof stop.site.latitude === 'number' && typeof stop.site.longitude === 'number') {
    return {
      lat: stop.site.latitude,
      lng: stop.site.longitude,
      label: stop.site.name || stop.visit.title,
    };
  }
  return null;
}

export default function DayRoutePlanner({ visits, sites, currentActorId }: Props) {
  const [day, setDay] = useState(() => localDayKey(new Date()));
  const [mine, setMine] = useState(true);
  const [order, setOrder] = useState<RouteOrder>('TIME');
  const [routeMode, setRouteMode] = useState<'none' | 'all' | 'stop'>('none');
  const [activeStops, setActiveStops] = useState<Array<{ lat: number; lng: number; label: string }>>([]);
  const [routeTitle, setRouteTitle] = useState('Day route');
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState('');

  const routeVisits = useMemo<RouteVisit[]>(() => visits.map(row => ({ id: row.id, title: row.title, status: row.status,
    scheduledStart: text(row.scheduled_start), assignedTo: text(row.assigned_to), siteId: text(row.site_id) })), [visits]);
  const today = visitsForDay(routeVisits, day, mine && currentActorId ? currentActorId : null);
  const stops = planRoute(today, sites, order);
  const total = stops.reduce((sum, stop) => sum + (stop.kmFromPrevious ?? 0), 0);
  const routeUrl = mapsRouteUrl(stops);
  const locatedStops = useMemo(() => stops.map(stopCoords).filter((s): s is { lat: number; lng: number; label: string } => Boolean(s)), [stops]);
  const unlocated = stops.filter(stop => !stop.site || (typeof stop.site.latitude !== 'number' && !stop.site.address?.trim())).length;

  const openSingleStop = (stop: RouteStop) => {
    const dest = stopCoords(stop);
    if (!dest) return;
    setGpsError('');
    const idx = locatedStops.findIndex(s => s.lat === dest.lat && s.lng === dest.lng);
    if (idx > 0) {
      setActiveStops([locatedStops[idx - 1], dest]);
      setRouteTitle(`Route to ${dest.label}`);
      setRouteMode('stop');
      return;
    }
    if (navigator.geolocation) {
      setLocating(true);
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          setLocating(false);
          setActiveStops([{ lat: coords.latitude, lng: coords.longitude, label: 'My location' }, dest]);
          setRouteTitle(`Route to ${dest.label}`);
          setRouteMode('stop');
        },
        () => {
          setLocating(false);
          setGpsError('Allow location access to route from where you are now, or view the full multi-stop route.');
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
      );
    } else {
      setGpsError('Device location is unavailable for single-stop directions.');
    }
  };

  return <details className="panel day-route">
    <summary><Navigation size={16} aria-hidden="true"/> Plan the day’s route</summary>
    <div className="form-stack">
      <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Day</span><input className="field" type="date" value={day} onChange={event => setDay(event.target.value)}/></label>
        <label className="field-wrap"><span className="field-label">Order</span><select className="field" value={order} onChange={event => setOrder(event.target.value as RouteOrder)}>
          <option value="TIME">By appointment time</option>
          <option value="SHORTEST">Shortest drive between locations</option>
        </select></label>
      </div>
      {currentActorId && <label className="day-route-check"><input type="checkbox" checked={mine} onChange={event => setMine(event.target.checked)}/> Only jobs assigned to me</label>}
      {stops.length === 0 ? <p className="muted">No open service or repair jobs are scheduled for this day{mine && currentActorId ? ' for you' : ''}. Jobs on the pages you have open are included.</p> : <>
        <ol className="day-route-stops">
          {stops.map((stop, index) => {
            const coords = stopCoords(stop);
            const directions = mapsStopUrl(stop);
            return <li key={stop.visit.id}>
              <span className="day-route-number">{index + 1}</span>
              <span className="day-route-copy">
                <b>{stop.visit.title}</b>
                <small>{[time(stop.visit.scheduledStart), stop.site?.name, stop.site?.address].filter(Boolean).join(' · ') || 'No site on this visit'}</small>
                <small>{stop.kmFromPrevious !== null && stop.kmFromPrevious < 0.5 ? 'Same place as the previous stop' : stop.kmFromPrevious !== null ? `About ${stop.kmFromPrevious >= 10 ? Math.round(stop.kmFromPrevious) : stop.kmFromPrevious} km from the previous stop` : stop.site && typeof stop.site.latitude === 'number' ? 'First stop' : 'No map location on this site'}</small>
              </span>
              {directions && <a className="button button-light" href={directions} target="_blank" rel="noreferrer"><MapPin size={14} aria-hidden="true"/> Directions</a>}
              {coords && GOOGLE_MAPS_API_KEY && (
                <button type="button" className="button button-light" disabled={locating} onClick={() => openSingleStop(stop)}>
                  <MapPin size={14} aria-hidden="true"/> {locating ? 'Locating…' : 'View route in app'}
                </button>
              )}
            </li>;
          })}
        </ol>
        <p className="muted">{stops.length} {stops.length === 1 ? 'stop' : 'stops'}{total > 0 ? ` · about ${Math.round(total)} km in a straight line between sites` : ''}.{unlocated ? ` ${unlocated} ${unlocated === 1 ? 'visit has' : 'visits have'} no site location; add one on the site to include it on the map.` : ''}</p>
        {routeUrl && <a className="button button-dark" href={routeUrl} target="_blank" rel="noreferrer"><Navigation size={15} aria-hidden="true"/> Open the route in Google Maps</a>}
        {stops.length > routeMapStopLimit && <p className="muted">Google Maps takes {routeMapStopLimit} stops at a time. Use Directions for the remaining stops.</p>}
        {gpsError && <small role="alert" className="text-amber-800">{gpsError}</small>}
        {locatedStops.length >= 2 && GOOGLE_MAPS_API_KEY && (
          <button
            type="button"
            className="button button-dark"
            onClick={() => {
              setGpsError('');
              setActiveStops(locatedStops);
              setRouteTitle('Today’s route');
              setRouteMode(routeMode === 'all' ? 'none' : 'all');
            }}
          >
            <Navigation size={15} aria-hidden="true"/> {routeMode === 'all' ? 'Hide route map' : 'View route on map'}
          </button>
        )}
        {routeMode !== 'none' && activeStops.length >= 2 && GOOGLE_MAPS_API_KEY && (
          <InAppRouteMap
            stops={activeStops}
            title={routeTitle}
            onClose={() => setRouteMode('none')}
          />
        )}
      </>}
    </div>
  </details>;
}

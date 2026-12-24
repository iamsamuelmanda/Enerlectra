import { useMemo, useState } from 'react';
import './day-route.css';
import { MapPin, Navigation } from 'lucide-react';
import type { NativeCapabilityRecord, Site } from '@/lib/operational-api';
import { localDayKey, mapsRouteUrl, mapsStopUrl, planRoute, routeMapStopLimit, visitsForDay, type RouteOrder, type RouteVisit } from '@/lib/day-route';

type Props = { visits: NativeCapabilityRecord[]; sites: Site[]; currentActorId: string };

const text = (value: unknown) => typeof value === 'string' && value ? value : null;
const time = (value: string | null) => value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

export default function DayRoutePlanner({ visits, sites, currentActorId }: Props) {
  const [day, setDay] = useState(() => localDayKey(new Date()));
  const [mine, setMine] = useState(true);
  const [order, setOrder] = useState<RouteOrder>('TIME');
  const routeVisits = useMemo<RouteVisit[]>(() => visits.map(row => ({ id: row.id, title: row.title, status: row.status,
    scheduledStart: text(row.scheduled_start), assignedTo: text(row.assigned_to), siteId: text(row.site_id) })), [visits]);
  const today = visitsForDay(routeVisits, day, mine && currentActorId ? currentActorId : null);
  const stops = planRoute(today, sites, order);
  const total = stops.reduce((sum, stop) => sum + (stop.kmFromPrevious ?? 0), 0);
  const routeUrl = mapsRouteUrl(stops);
  const unlocated = stops.filter(stop => !stop.site || (typeof stop.site.latitude !== 'number' && !stop.site.address?.trim())).length;

  return <details className="panel day-route">
    <summary><Navigation size={16} aria-hidden="true"/> Plan the day’s route</summary>
    <div className="form-stack">
      <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Day</span><input className="field" type="date" value={day} onChange={event => setDay(event.target.value)}/></label>
        <label className="field-wrap"><span className="field-label">Order</span><select className="field" value={order} onChange={event => setOrder(event.target.value as RouteOrder)}>
          <option value="TIME">By appointment time</option>
          <option value="SHORTEST">Shortest drive between sites</option>
        </select></label>
      </div>
      {currentActorId && <label className="day-route-check"><input type="checkbox" checked={mine} onChange={event => setMine(event.target.checked)}/> Only visits assigned to me</label>}
      {stops.length === 0 ? <p className="muted">No open visits are scheduled for this day{mine && currentActorId ? ' for you' : ''}. Visits on the pages you have open are included.</p> : <>
        <ol className="day-route-stops">
          {stops.map((stop, index) => {
            const directions = mapsStopUrl(stop);
            return <li key={stop.visit.id}>
              <span className="day-route-number">{index + 1}</span>
              <span className="day-route-copy">
                <b>{stop.visit.title}</b>
                <small>{[time(stop.visit.scheduledStart), stop.site?.name, stop.site?.address].filter(Boolean).join(' · ') || 'No site on this visit'}</small>
                <small>{stop.kmFromPrevious !== null && stop.kmFromPrevious < 0.5 ? 'Same place as the previous stop' : stop.kmFromPrevious !== null ? `About ${stop.kmFromPrevious >= 10 ? Math.round(stop.kmFromPrevious) : stop.kmFromPrevious} km from the previous stop` : stop.site && typeof stop.site.latitude === 'number' ? 'First stop' : 'No map location on this site'}</small>
              </span>
              {directions && <a className="button button-light" href={directions} target="_blank" rel="noreferrer"><MapPin size={14} aria-hidden="true"/> Directions</a>}
            </li>;
          })}
        </ol>
        <p className="muted">{stops.length} {stops.length === 1 ? 'stop' : 'stops'}{total > 0 ? ` · about ${Math.round(total)} km in a straight line between sites` : ''}. The map shows the real road distance and time.{unlocated ? ` ${unlocated} ${unlocated === 1 ? 'visit has' : 'visits have'} no site location; add one on the site to include it on the map.` : ''}</p>
        {routeUrl && <a className="button button-dark" href={routeUrl} target="_blank" rel="noreferrer"><Navigation size={15} aria-hidden="true"/> Open the route in Google Maps</a>}
        {stops.length > routeMapStopLimit && <p className="muted">Google Maps takes {routeMapStopLimit} stops at a time, so the route opens with the first {routeMapStopLimit}. Use Directions for the rest.</p>}
      </>}
    </div>
  </details>;
}

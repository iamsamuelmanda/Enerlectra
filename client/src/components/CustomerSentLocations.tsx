import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { apiGet } from '@/lib/api';
import { coordinate, pinPreviewUrl, sentLocations, type Located, type MessageRow } from '@/lib/sent-locations';
import { GOOGLE_MAPS_API_KEY } from '@/lib/google-maps';
import { InteractiveSiteMap, SiteMapsProvider } from './SiteMapComponents';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Locations the customer sent on WhatsApp, offered as the site's pin. Staff preview the pin
 * right inside Enerlectra and choose "Use this location"; that only fills the pin in the form.
 */
export default function CustomerSentLocations({ customerId, canRead, hasPin, onUse }: {
  customerId: string; canRead: boolean; hasPin: boolean; onUse: (latitude: string, longitude: string) => void;
}) {
  const [locations, setLocations] = useState<Located[]>([]);
  const [used, setUsed] = useState('');
  const [previewId, setPreviewId] = useState('');
  useEffect(() => {
    setLocations([]); setUsed(''); setPreviewId('');
    if (!canRead || !customerId) return;
    let live = true;
    apiGet<{ messages: MessageRow[] }>('/communications/messages?limit=100&channel=WHATSAPP&customerId=' + encodeURIComponent(customerId))
      .then(result => { if (live) setLocations(sentLocations(Array.isArray(result?.messages) ? result.messages : [])); })
      .catch(() => { if (live) setLocations([]); });
    return () => { live = false; };
  }, [customerId, canRead]);
  if (!locations.length) return null;
  return <section className="form-stack" aria-label="Locations the customer sent">
    <p className="field-label">The customer sent {locations.length === 1 ? 'a location' : 'these locations'} on WhatsApp</p>
    <ul className="form-stack">{locations.map(item => {
      const showing = previewId === item.id;
      return <li key={item.id} className="space-y-2">
        <p><b>{[item.name, item.address].filter(Boolean).join(', ') || 'Pin without a name'}</b> · sent {when(item.at)}<br/>
          <span className="muted">{coordinate(item.latitude)}, {coordinate(item.longitude)}</span></p>
        <div className="button-row">
          {GOOGLE_MAPS_API_KEY ? (
            <button type="button" className="button button-light" onClick={() => setPreviewId(showing ? '' : item.id)}>
              {showing ? <><EyeOff size={14}/> Hide map</> : <><Eye size={14}/> Preview on map</>}
            </button>
          ) : <a className="button button-light" href={pinPreviewUrl(item.latitude,item.longitude)} target="_blank" rel="noopener noreferrer">Preview the pin</a>}
          <button type="button" className="button button-light" onClick={() => { onUse(coordinate(item.latitude), coordinate(item.longitude)); setUsed(item.id); }}>
            {used === item.id ? 'Using this location' : 'Use this location'}</button>
        </div>
        {showing && GOOGLE_MAPS_API_KEY && (
          <SiteMapsProvider fallback={<a className="button button-light" href={pinPreviewUrl(item.latitude,item.longitude)} target="_blank" rel="noopener noreferrer">Preview the pin</a>}>
            <InteractiveSiteMap
              selectedPin={{ lat: item.latitude, lng: item.longitude }}
              heightClass="h-[190px]"
              label="WhatsApp location preview"
            />
          </SiteMapsProvider>
        )}
      </li>;
    })}</ul>
    <small className="muted">{used ? 'The pin above now shows this location. It’s saved only when you save.' : hasPin ? 'Using one changes the pin above in this form only. Nothing is saved until you save.' : 'Or search for a landmark or use your location above, if they didn’t send the right spot.'}</small>
  </section>;
}

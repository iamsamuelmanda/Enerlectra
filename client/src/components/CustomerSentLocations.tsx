import { useEffect, useState } from 'react';
import { apiGet } from '@/lib/api';
import { coordinate, pinPreviewUrl, sentLocations, type Located, type MessageRow } from '@/lib/sent-locations';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Locations the customer sent on WhatsApp, offered as the site's pin. Staff preview the pin and
 * choose "Use this location"; that only fills the pin in the form. Nothing is saved until they
 * save the site, so a saved pin is never replaced by itself.
 */
export default function CustomerSentLocations({ customerId, canRead, hasPin, onUse }: {
  customerId: string; canRead: boolean; hasPin: boolean; onUse: (latitude: string, longitude: string) => void;
}) {
  const [locations, setLocations] = useState<Located[]>([]);
  const [used, setUsed] = useState('');
  useEffect(() => {
    setLocations([]); setUsed('');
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
    <ul className="form-stack">{locations.map(item => <li key={item.id}>
      <p><b>{[item.name, item.address].filter(Boolean).join(', ') || 'Pin without a name'}</b> · sent {when(item.at)}<br/>
        <span className="muted">{coordinate(item.latitude)}, {coordinate(item.longitude)}</span></p>
      <div className="button-row">
        <a className="button button-light" href={pinPreviewUrl(item.latitude, item.longitude)} target="_blank" rel="noopener noreferrer">Preview the pin</a>
        <button type="button" className="button button-light" onClick={() => { onUse(coordinate(item.latitude), coordinate(item.longitude)); setUsed(item.id); }}>
          {used === item.id ? 'Using this location' : 'Use this location'}</button>
      </div>
    </li>)}</ul>
    <small className="muted">{used ? 'The pin above now shows this location. It’s saved only when you save.' : hasPin ? 'Using one changes the pin above in this form only. Nothing is saved until you save.' : 'Or search for a landmark or use your location above, if they didn’t send the right spot.'}</small>
  </section>;
}

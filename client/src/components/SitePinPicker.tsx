import { useEffect, useId, useRef, useState } from 'react';
import { Crosshair, MapPin, Search } from 'lucide-react';
import { parseSharedSitePin, parseSitePin, sitePlaceSearchUrl, siteSatelliteUrl } from '../lib/site-pin';

type Props = {
  latitude: string;
  longitude: string;
  onLatitude: (value: string) => void;
  onLongitude: (value: string) => void;
  onPin: (latitude: string, longitude: string) => void;
};

export default function SitePinPicker({ latitude, longitude, onLatitude, onLongitude, onPin }: Props) {
  const hint = useId();
  const searchHint = useId();
  const searchLink = useRef<HTMLAnchorElement>(null);
  const [place, setPlace] = useState('');
  const placeSearch = sitePlaceSearchUrl(place);
  const pasteInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [locationMessage, setLocationMessage] = useState('');
  const [locating, setLocating] = useState(false);
  const locationRequest = useRef(0);
  useEffect(() => () => { locationRequest.current += 1; }, []);
  let pin: ReturnType<typeof parseSitePin>;
  try { pin = parseSitePin(latitude, longitude); } catch { pin = undefined; }
  const satellite = siteSatelliteUrl(pin?.latitude, pin?.longitude);

  function cancelLocation() {
    locationRequest.current += 1;
    setLocating(false);
    setLocationMessage('');
  }

  function changeDraft(value: string) {
    setDraft(value);
    setPasteError('');
    pasteInput.current?.setCustomValidity(value.trim() ? 'Use or clear the pasted pin before saving.' : '');
  }

  function setPin(next: { latitude: number; longitude: number }) {
    cancelLocation();
    onPin(String(next.latitude), String(next.longitude));
  }

  function applyPastedPin() {
    try {
      setPin(parseSharedSitePin(draft));
      changeDraft('');
      setPlace('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'That pin could not be read.';
      setPasteError(message);
      pasteInput.current?.setCustomValidity(message);
    }
  }

  function locate() {
    if (!navigator.geolocation) { setLocationMessage('Device location is unavailable. Paste a pin or enter coordinates instead.'); return; }
    const revision = ++locationRequest.current;
    setLocating(true);
    setLocationMessage('');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (revision !== locationRequest.current) return;
      setLocating(false);
      if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude) || Math.abs(coords.latitude) > 90 || Math.abs(coords.longitude) > 180) {
        setLocationMessage('The device did not return a usable location. Paste a pin or enter coordinates instead.');
        return;
      }
      setPin(coords);
      const accuracy = Number.isFinite(coords.accuracy) && coords.accuracy >= 0 ? ' (about ±' + Math.round(coords.accuracy) + ' m)' : '';
      setLocationMessage('Device location selected' + accuracy + '. Check the pin before saving.');
    }, () => {
      if (revision !== locationRequest.current) return;
      setLocating(false);
      setLocationMessage('Could not get your location. Paste a pin or enter coordinates instead.');
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
  }

  return <fieldset className="form-stack" style={{minWidth:0}}>
    <legend>Find the site (optional)</legend>
    <label className="field-wrap"><span className="field-label">Place name and town</span>
      <input className="field" value={place} maxLength={160} autoComplete="off" placeholder="e.g. a clinic in Kitwe"
        aria-describedby={searchHint} onChange={event=>setPlace(event.target.value)}
        onKeyDown={event=>{
          if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();searchLink.current?.click();}
        }}/>
    </label>
    <div className="button-row">
      {placeSearch
        ? <a ref={searchLink} className="button button-light" href={placeSearch} target="_blank" rel="noopener noreferrer"><Search size={15}/> Find a place in Google Maps</a>
        : <button type="button" className="button button-light" disabled><Search size={15}/> Find a place in Google Maps</button>}
    </div>
    <small id={searchHint} className="muted">Opens Google Maps with what you typed above. When you find the right spot, copy the pin or its coordinates and paste them below.</small>
    <label className="field-wrap"><span className="field-label">Paste a pin</span>
      <input ref={pasteInput} className="field" value={draft} maxLength={4096}
        autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder="Google Maps pin link or latitude, longitude" aria-describedby={hint}
        onChange={event=>{cancelLocation();changeDraft(event.target.value);}}
        onKeyDown={event=>{if(event.key==='Enter'&&draft.trim()){event.preventDefault();applyPastedPin();}}}/>
    </label>
    <small id={hint} className="muted">Already have a pin from a customer? Paste it here. If you’re at the site, use your location.</small>
    {pasteError && <small role="alert">{pasteError}</small>}
    <div className="button-row">
      <button type="button" className="button button-light" onClick={applyPastedPin} disabled={!draft.trim()}><MapPin size={15}/> Use pasted pin</button>
      <button type="button" className="button button-light" onClick={locate} disabled={locating||!!draft.trim()}><Crosshair size={15}/> {locating ? 'Finding your location…' : 'Use my location'}</button>
      {locating && <button type="button" className="button button-light" onClick={cancelLocation}>Cancel location lookup</button>}
    </div>
    <small className="muted" role="status">{locationMessage || (pin ? 'Pin selected: '+pin.latitude+', '+pin.longitude+'. Save the form to keep it.' : 'No pin selected. You can still save the site.')}</small>
    {satellite && <div className="button-row"><a className="button button-light" href={satellite} target="_blank" rel="noopener noreferrer">Check satellite in Google Maps</a></div>}
    <details>
      <summary>Enter coordinates manually</summary>
      <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Latitude</span><input className="field" inputMode="decimal" value={latitude} onChange={event=>{cancelLocation(); onLatitude(event.target.value);}}/></label>
        <label className="field-wrap"><span className="field-label">Longitude</span><input className="field" inputMode="decimal" value={longitude} onChange={event=>{cancelLocation(); onLongitude(event.target.value);}}/></label>
      </div>
    </details>
  </fieldset>;
}

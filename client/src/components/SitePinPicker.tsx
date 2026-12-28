import { useEffect, useId, useRef, useState } from 'react';
import { Crosshair, ExternalLink, MapPin, Search } from 'lucide-react';
import { parseSharedSitePin, parseSitePin, sitePlaceSearchUrl } from '../lib/site-pin';
import { GOOGLE_MAPS_API_KEY, formatCoord, type SelectedPlace } from '../lib/google-maps';
import { InteractiveSiteMap, PlaceAutocompleteInput, SiteMapsProvider } from './SiteMapComponents';

type Props = {
  latitude: string;
  longitude: string;
  onLatitude: (value: string) => void;
  onLongitude: (value: string) => void;
  onPin: (latitude: string, longitude: string) => void;
  /** Optional callback invoked when the user picks a place from live search, allowing parent forms to pre-fill name & address. */
  onPlaceDetails?: (place: SelectedPlace) => void;
  /** What the user types to look a place up, so the form can use it as the location's name instead of asking twice. */
  onPlaceText?: (text: string) => void;
};

export default function SitePinPicker({ latitude, longitude, onLatitude, onLongitude, onPin, onPlaceDetails, onPlaceText }: Props) {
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
  const hasLiveMaps = Boolean(GOOGLE_MAPS_API_KEY);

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

  function setPin(next: { latitude: number; longitude: number }, message?: string) {
    cancelLocation();
    onPin(formatCoord(next.latitude), formatCoord(next.longitude));
    if (message) setLocationMessage(message);
  }

  function applyPastedPin() {
    try {
      setPin(parseSharedSitePin(draft), 'Pasted pin selected. Save the form to keep it.');
      changeDraft('');
      setPlace('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'That pin could not be read.';
      setPasteError(message);
      pasteInput.current?.setCustomValidity(message);
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      setLocationMessage('Device location is unavailable. Search above, drop a pin, or paste coordinates instead.');
      return;
    }
    const revision = ++locationRequest.current;
    setLocating(true);
    setLocationMessage('');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (revision !== locationRequest.current) return;
      setLocating(false);
      if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude) || Math.abs(coords.latitude) > 90 || Math.abs(coords.longitude) > 180) {
        setLocationMessage('The device did not return a usable location. Search above or paste a pin instead.');
        return;
      }
      const accuracy = Number.isFinite(coords.accuracy) && coords.accuracy >= 0 ? ' (about ±' + Math.round(coords.accuracy) + ' m)' : '';
      setPin(coords, 'Device location selected' + accuracy + '. Check the pin before saving.');
    }, () => {
      if (revision !== locationRequest.current) return;
      setLocating(false);
      setLocationMessage('Could not get your location. Check location permission in your browser, or search above / paste a pin instead.');
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
  }

  const fallbackSearch = (
    <div className="form-stack">
      <label className="field-wrap">
        <span className="field-label">Place name and town</span>
        <input
          className="field"
          value={place}
          maxLength={160}
          autoComplete="off"
          placeholder="e.g. a clinic in Kitwe"
          aria-describedby={searchHint}
          onChange={event => {
            setPlace(event.target.value);
            onPlaceText?.(event.target.value);
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              searchLink.current?.click();
            }
          }}
        />
      </label>
      <div className="button-row">
        {placeSearch ? (
          <a ref={searchLink} className="button button-light min-h-[36px]" href={placeSearch} target="_blank" rel="noopener noreferrer">
            <Search size={15} /> Find a place in Google Maps <ExternalLink size={13} />
          </a>
        ) : (
          <button type="button" className="button button-light min-h-[36px]" disabled>
            <Search size={15} /> Find a place in Google Maps
          </button>
        )}
      </div>
      <small id={searchHint} className="muted">
        Opens Google Maps with what you typed above. Copy the pin link or coordinates and paste them below.
      </small>
    </div>
  );

  return (
    <fieldset className="form-stack" style={{ minWidth: 0 }}>
      <legend>Location & map pin (optional)</legend>

      {hasLiveMaps ? (
        <SiteMapsProvider fallback={fallbackSearch}>
          <div className="form-stack">
            <PlaceAutocompleteInput
              label="Search for a place or address"
              placeholder="Type an address, landmark, shop or town anywhere"
              value={place}
              onChange={setPlace}
              hint="Choose a result to drop the pin and fill the address automatically, or tap the map below."
              onSelectPlace={(selected) => {
                setPin(selected, `Selected ${selected.name || selected.address || 'location'}. Drag the pin to fine-tune, then save.`);
                onPlaceDetails?.(selected);
              }}
            />
            <InteractiveSiteMap
              selectedPin={pin ? { lat: pin.latitude, lng: pin.longitude } : null}
              heightClass="h-[220px]"
              bloomHeightClass="h-[380px]"
              bloomOnHover
              label="Site pin map"
              onPinChange={(lat, lng) => setPin({ latitude: lat, longitude: lng }, 'Map pin updated. Save the form to keep it.')}
            />
          </div>
        </SiteMapsProvider>
      ) : (
        fallbackSearch
      )}

      <div className="button-row">
        <button type="button" className="button button-light min-h-[36px]" onClick={locate} disabled={locating || !!draft.trim()}>
          <Crosshair size={15} /> {locating ? 'Finding your location…' : 'Use my location'}
        </button>
        {locating && (
          <button type="button" className="button button-light min-h-[36px]" onClick={cancelLocation}>
            Cancel location lookup
          </button>
        )}
      </div>

      <small className="muted" role="status">
        {locationMessage || (pin ? `Pin selected: ${pin.latitude}, ${pin.longitude}. Save the form to keep it.` : 'No pin selected yet. You can still save the site.')}
      </small>

      <details open={!hasLiveMaps || Boolean(draft)}>
        <summary className="cursor-pointer text-sm font-medium text-slate-700">
          Paste a pin from WhatsApp or Google Maps
        </summary>
        <div className="form-stack mt-2">
          <label className="field-wrap">
            <span className="field-label">Paste a Google Maps link or coordinates</span>
            <input
              ref={pasteInput}
              className="field"
              value={draft}
              maxLength={4096}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Google Maps pin link or -15.4167, 28.2833"
              aria-describedby={hint}
              onChange={event => { cancelLocation(); changeDraft(event.target.value); }}
              onKeyDown={event => { if (event.key === 'Enter' && draft.trim()) { event.preventDefault(); applyPastedPin(); } }}
            />
          </label>
          <small id={hint} className="muted">Useful for rural plots without street addresses.</small>
          {pasteError && <small role="alert" className="text-amber-800">{pasteError}</small>}
          <div className="button-row">
            <button type="button" className="button button-light min-h-[36px]" onClick={applyPastedPin} disabled={!draft.trim()}>
              <MapPin size={15} /> Use pasted pin
            </button>
          </div>
          <div className="two-fields" aria-label="Enter coordinates manually">
            <label className="field-wrap">
              <span className="field-label">Latitude</span>
              <input className="field" inputMode="decimal" value={latitude} onChange={event => { cancelLocation(); onLatitude(event.target.value); }} />
            </label>
            <label className="field-wrap">
              <span className="field-label">Longitude</span>
              <input className="field" inputMode="decimal" value={longitude} onChange={event => { cancelLocation(); onLongitude(event.target.value); }} />
            </label>
          </div>
        </div>
      </details>
    </fieldset>
  );
}

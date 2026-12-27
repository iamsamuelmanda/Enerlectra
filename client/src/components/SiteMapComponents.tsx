// Avoid importing anything named Map as a data structure in this file because Map is the React map component.
import { Component, type ErrorInfo, type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { ChevronDown, ChevronUp, Crosshair, Layers, Loader2, MapPin, Maximize2, Minimize2, Navigation, Plus, Route, Search, X } from 'lucide-react';
import {
  DEFAULT_MAP_CENTER,
  GMP_ATTRIBUTION_ID,
  GMP_MAP_ID,
  GOOGLE_MAPS_API_KEY,
  formatCoord,
  isGmpQuotaError,
  notifyGmpQuotaExceeded,
  useAutocompleteSuggestions,
  type SelectedPlace,
} from '@/lib/google-maps';
import { siteDirectionsUrl, siteSatelliteUrl, sitePlaceSearchUrl } from '@/lib/site-pin';
import type { Site } from '@/lib/operational-api';

function readCoords(value: google.maps.LatLng | google.maps.LatLngLiteral): { lat: number; lng: number } {
  return {
    lat: typeof value.lat === 'function' ? value.lat() : value.lat,
    lng: typeof value.lng === 'function' ? value.lng() : value.lng,
  };
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function serializeLatLng(pt: { lat: number; lng: number } | null | undefined): string {
  return pt ? `${pt.lat.toFixed(6)},${pt.lng.toFixed(6)}` : '';
}

export type RouteStepSummary = {
  instruction: string;
  distanceText: string;
};

export type ComputedRouteSummary = {
  distanceMeters: number;
  durationMillis: number;
  steps: RouteStepSummary[];
};

export type ExplorerFocus = {
  key: number;
  lat: number;
  lng: number;
  name?: string;
  address?: string;
  mode: 'view' | 'directions';
  mapType?: 'roadmap' | 'hybrid';
};

class MapsErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  componentDidCatch(error: Error, _info: ErrorInfo) {
    if (isGmpQuotaError(error)) notifyGmpQuotaExceeded();
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

export function SiteMapsProvider({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const [loadFailed, setLoadFailed] = useState(false);
  if (!GOOGLE_MAPS_API_KEY) return <>{fallback ?? children}</>;
  if (loadFailed) return <>{fallback ?? <p className="muted">The interactive map couldn’t load. You can still use saved coordinates.</p>}</>;
  return (
    <MapsErrorBoundary fallback={fallback ?? null}>
      <APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={['places', 'marker', 'routes']} language="en" region="ZM" onError={() => setLoadFailed(true)}>
        {children}
      </APIProvider>
    </MapsErrorBoundary>
  );
}

/** Programmatically pans and zooms the map when a focus or pin selection changes. */
function MapCameraSync({
  center,
  zoom,
  revision = 0,
}: {
  center: { lat: number; lng: number } | null;
  zoom: number;
  revision?: number;
}) {
  const map = useMap();
  const lastKeyRef = useRef('');
  const centerKey = center ? `${center.lat.toFixed(6)},${center.lng.toFixed(6)},${zoom},${revision}` : '';
  useEffect(() => {
    if (!map || !center || lastKeyRef.current === centerKey) return;
    lastKeyRef.current = centerKey;
    map.panTo(center);
    if ((map.getZoom() ?? 0) < zoom || revision > 0) {
      map.setZoom(zoom);
    }
  }, [map, center, zoom, revision, centerKey]);
  return null;
}

/** Keeps Google Maps tiles painted and centered across smooth bloom/collapse height transitions. */
function MapResizeSync({ sizeKey }: { sizeKey: string }) {
  const map = useMap();
  const initializedRef = useRef(false);
  useEffect(() => {
    if (!map) return;
    if (!initializedRef.current) {
      initializedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      const currentCenter = map.getCenter();
      google.maps.event.trigger(map, 'resize');
      if (currentCenter) {
        map.panTo(currentCenter);
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [map, sizeKey]);
  return null;
}

/** Fits map bounds once when displaying multiple saved sites without an active pin or route. */
function FitSavedSites({ sites, active }: { sites: Array<{ lat: number; lng: number }>; active: boolean }) {
  const map = useMap();
  const fittedRef = useRef('');
  const key = sites.map((s) => `${s.lat.toFixed(4)},${s.lng.toFixed(4)}`).join('|');
  useEffect(() => {
    if (!map || !active || sites.length === 0 || fittedRef.current === key) return;
    fittedRef.current = key;
    if (sites.length === 1) {
      map.setCenter(sites[0]);
      map.setZoom(15);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    for (const s of sites) bounds.extend(s);
    map.fitBounds(bounds, 48);
  }, [map, active, key, sites]);
  return null;
}

/**
 * Modern Routes API polyline & turn-by-turn renderer using Route.computeRoutes().
 * Adapted from Google Maps Platform React reference patterns (Apache-2.0):
 * https://developers.google.com/maps/documentation/javascript/routes?utm_campaign=gmp_mcp_codeassist_v1_aistudio
 */
type ComputeRoutesPromise = ReturnType<typeof google.maps.routes.Route.computeRoutes>;

function RouteDisplayOverlay({
  origin,
  destination,
  intermediates = [],
  travelMode = 'DRIVING',
  onComputed,
  onLoadingChange,
  onError,
}: {
  origin: { lat: number; lng: number } | null;
  destination: { lat: number; lng: number } | null;
  intermediates?: Array<{ lat: number; lng: number }>;
  travelMode?: 'DRIVING' | 'WALKING';
  onComputed?: (summary: ComputedRouteSummary | null) => void;
  onLoadingChange?: (loading: boolean) => void;
  onError?: (message: string | null) => void;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const inFlightRef = useRef<{ key: string; promise: ComputeRoutesPromise } | null>(null);

  const originRef = useRef(origin);
  const destRef = useRef(destination);
  const intermediatesRef = useRef(intermediates);
  const onComputedRef = useRef(onComputed);
  const onLoadingRef = useRef(onLoadingChange);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    originRef.current = origin;
    destRef.current = destination;
    intermediatesRef.current = intermediates;
    onComputedRef.current = onComputed;
    onLoadingRef.current = onLoadingChange;
    onErrorRef.current = onError;
  });

  const originKey = serializeLatLng(origin);
  const destinationKey = serializeLatLng(destination);
  const intermediatesKey = intermediates.map(serializeLatLng).filter(Boolean).join('|');

  useEffect(() => {
    if (!originKey || !destinationKey) {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      lastFetchedKeyRef.current = null;
      inFlightRef.current = null;
      onComputedRef.current?.(null);
      onErrorRef.current?.(null);
      onLoadingRef.current?.(false);
      return;
    }

    if (!routesLib || !map) {
      polylinesRef.current.forEach((p) => p.setMap(null));
      return;
    }

    const requestKey = `${originKey}->${intermediatesKey}->${destinationKey}:${travelMode}`;
    if (lastFetchedKeyRef.current === requestKey) {
      polylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      onLoadingRef.current?.(false);
      return;
    }

    let cancelled = false;
    const reusesInFlight = inFlightRef.current?.key === requestKey;
    let activePromise: ComputeRoutesPromise;

    if (reusesInFlight && inFlightRef.current) {
      activePromise = inFlightRef.current.promise;
    } else {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      lastFetchedKeyRef.current = null;

      const currentOrigin = originRef.current;
      const currentDest = destRef.current;
      if (!currentOrigin || !currentDest) return;

      const request: google.maps.routes.ComputeRoutesRequest = {
        origin: { lat: currentOrigin.lat, lng: currentOrigin.lng },
        destination: { lat: currentDest.lat, lng: currentDest.lng },
        ...(intermediatesKey && intermediatesRef.current.length > 0
          ? {
              intermediates: intermediatesRef.current.map((pt) => ({
                location: { lat: pt.lat, lng: pt.lng },
              })),
            }
          : {}),
        travelMode,
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport', 'legs'],
      };

      activePromise = routesLib.Route.computeRoutes(request);
      inFlightRef.current = { key: requestKey, promise: activePromise };
    }

    onErrorRef.current?.(null);
    onLoadingRef.current?.(true);

    activePromise
      .then(({ routes }) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;
        onLoadingRef.current?.(false);

        if (!routes || routes.length === 0) {
          onComputedRef.current?.(null);
          onErrorRef.current?.('No route could be found between these points.');
          return;
        }

        const primaryRoute = routes[0];
        const newPolylines = primaryRoute.createPolylines();
        newPolylines.forEach((polyline: google.maps.Polyline) => {
          polyline.setOptions({
            strokeColor: '#0f172a',
            strokeOpacity: 0.9,
            strokeWeight: 5,
          });
          polyline.setMap(map);
        });
        polylinesRef.current = newPolylines;

        if (primaryRoute.viewport) {
          map.fitBounds(primaryRoute.viewport, 48);
        }

        const steps: RouteStepSummary[] = [];
        for (const leg of primaryRoute.legs ?? []) {
          for (const step of leg.steps ?? []) {
            const rawInstruction = step.instructions ? stripTags(step.instructions) : '';
            if (!rawInstruction) continue;
            const distanceText =
              step.localizedValues?.distance ||
              (step.distanceMeters >= 1000
                ? `${(step.distanceMeters / 1000).toFixed(1)} km`
                : `${Math.round(step.distanceMeters)} m`);
            steps.push({ instruction: rawInstruction, distanceText });
          }
        }

        onComputedRef.current?.({
          distanceMeters: primaryRoute.distanceMeters ?? 0,
          durationMillis: primaryRoute.durationMillis ?? 0,
          steps,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;
        onLoadingRef.current?.(false);
        onComputedRef.current?.(null);
        if (isGmpQuotaError(err)) {
          notifyGmpQuotaExceeded();
        }
        onErrorRef.current?.('Could not calculate directions right now. Try adjusting the starting point.');
      });

    return () => {
      cancelled = true;
    };
  }, [routesLib, map, originKey, destinationKey, intermediatesKey, travelMode]);

  useEffect(() => {
    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, []);

  return null;
}

function SavedSiteMarker({
  site,
  isSelected,
  onSelect,
  onClose,
  onDirections,
  onSatellite,
}: {
  site: Site & { latitude: number; longitude: number };
  isSelected: boolean;
  onSelect: () => void;
  onClose: () => void;
  onDirections?: (site: Site & { latitude: number; longitude: number }) => void;
  onSatellite?: (site: Site & { latitude: number; longitude: number }) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: site.latitude, lng: site.longitude }}
        title={site.name}
        onClick={onSelect}
      >
        <Pin background="#0f172a" borderColor="#0f172a" glyphColor="#facc15" scale={isSelected ? 1.15 : 0.95} />
      </AdvancedMarker>
      {isSelected && marker && (
        <InfoWindow anchor={marker} maxWidth={250} onCloseClick={onClose}>
          <div className="space-y-2 text-slate-900">
            <div>
              <p className="m-0 text-sm font-semibold">{site.name}</p>
              {site.address && <p className="m-0 text-xs text-slate-600">{site.address}</p>}
            </div>
            {(onDirections || onSatellite) && (
              <div className="flex flex-wrap gap-1.5">
                {onDirections && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onDirections(site);
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-md bg-slate-900 px-2.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    <Navigation size={12} /> Directions
                  </button>
                )}
                {onSatellite && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onSatellite(site);
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    <Layers size={12} /> Satellite
                  </button>
                )}
              </div>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
}

/**
 * Interactive 2D Google Map using AdvancedMarkerElement with click-to-drop-pin,
 * draggable marker adjustment, Map/Satellite toggle, optional saved site pins,
 * and optional overlay children (such as RouteDisplayOverlay).
 */
export function InteractiveSiteMap({
  selectedPin,
  onPinChange,
  savedSites = [],
  heightClass = 'h-[250px]',
  bloomHeightClass = 'h-[440px]',
  bloomOnHover = true,
  label = 'Interactive site map',
  onRegisterSiteHere,
  onSiteDirections,
  onSiteSatellite,
  mapType: controlledMapType,
  onMapTypeChange,
  targetZoom = 16,
  cameraRevision = 0,
  skipAutoCamera = false,
  originPin,
  waypointPins = [],
  children,
}: {
  selectedPin: { lat: number; lng: number } | null;
  onPinChange?: (lat: number, lng: number) => void;
  savedSites?: Site[];
  heightClass?: string;
  bloomHeightClass?: string;
  bloomOnHover?: boolean;
  label?: string;
  onRegisterSiteHere?: (lat: number, lng: number) => void;
  onSiteDirections?: (site: Site & { latitude: number; longitude: number }) => void;
  onSiteSatellite?: (site: Site & { latitude: number; longitude: number }) => void;
  mapType?: 'roadmap' | 'hybrid';
  onMapTypeChange?: (next: 'roadmap' | 'hybrid') => void;
  targetZoom?: number;
  cameraRevision?: number;
  skipAutoCamera?: boolean;
  originPin?: { lat: number; lng: number; label?: string } | null;
  waypointPins?: Array<{ lat: number; lng: number; label?: string }>;
  children?: ReactNode;
}) {
  const [internalMapType, setInternalMapType] = useState<'roadmap' | 'hybrid'>('roadmap');
  const mapType = controlledMapType ?? internalMapType;
  const setMapType = onMapTypeChange ?? setInternalMapType;
  const [openSiteId, setOpenSiteId] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [manuallyExpanded, setManuallyExpanded] = useState(false);
  const [suppressHoverUntilLeave, setSuppressHoverUntilLeave] = useState(false);
  const isExpanded = manuallyExpanded || (bloomOnHover && hovered && !suppressHoverUntilLeave);

  const pinnedSites = useMemo(
    () =>
      savedSites.filter(
        (site): site is Site & { latitude: number; longitude: number } =>
          typeof site.latitude === 'number' &&
          Number.isFinite(site.latitude) &&
          typeof site.longitude === 'number' &&
          Number.isFinite(site.longitude),
      ),
    [savedSites],
  );
  const fitPoints = useMemo(
    () => pinnedSites.map((s) => ({ lat: s.latitude, lng: s.longitude })),
    [pinnedSites],
  );
  const initialCenter = selectedPin ?? originPin ?? fitPoints[0] ?? DEFAULT_MAP_CENTER;
  const initialZoom = selectedPin ? targetZoom : fitPoints.length > 0 ? 12 : 11;

  return (
    <div
      data-testid="interactive-site-map"
      data-expanded={isExpanded ? 'true' : 'false'}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch' && bloomOnHover) {
          setHovered(true);
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'touch') {
          setHovered(false);
          setSuppressHoverUntilLeave(false);
        }
      }}
      className={`relative overflow-hidden rounded-xl border bg-slate-100 transition-shadow duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        isExpanded ? 'border-slate-300 shadow-lg ring-1 ring-slate-900/10' : 'border-slate-200 shadow-none'
      }`}
      aria-label={label}
    >
      <div
        data-testid="interactive-site-map-viewport"
        className={`w-full transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          isExpanded ? bloomHeightClass : heightClass
        }`}
      >
        <GoogleMap
          mapId={GMP_MAP_ID}
          internalUsageAttributionIds={[GMP_ATTRIBUTION_ID]}
          defaultCenter={initialCenter}
          defaultZoom={initialZoom}
          mapTypeId={mapType}
          gestureHandling="greedy"
          streetViewControl={false}
          fullscreenControl={false}
          mapTypeControl={false}
          cameraControl={false}
          zoomControl
          onClick={(event) => {
            setOpenSiteId(null);
            const latLng = event.detail?.latLng;
            if (onPinChange && latLng && Number.isFinite(latLng.lat) && Number.isFinite(latLng.lng)) {
              onPinChange(Number(latLng.lat.toFixed(6)), Number(latLng.lng.toFixed(6)));
            }
          }}
        >
          {!skipAutoCamera && <MapCameraSync center={selectedPin} zoom={targetZoom} revision={cameraRevision} />}
          <MapResizeSync sizeKey={isExpanded ? bloomHeightClass : heightClass} />
          <FitSavedSites sites={fitPoints} active={!skipAutoCamera && !selectedPin && !originPin && fitPoints.length > 0} />
          {pinnedSites.map((site) => (
            <SavedSiteMarker
              key={site.id}
              site={site}
              isSelected={openSiteId === site.id}
              onSelect={() => setOpenSiteId(site.id)}
              onClose={() => setOpenSiteId(null)}
              onDirections={onSiteDirections}
              onSatellite={onSiteSatellite}
            />
          ))}
          {originPin && (
            <AdvancedMarker position={{ lat: originPin.lat, lng: originPin.lng }} title={originPin.label || 'Starting point'}>
              <Pin background="#15803d" borderColor="#14532d" glyphColor="#ffffff" scale={1.1} />
            </AdvancedMarker>
          )}
          {waypointPins.map((wp, index) => (
            <AdvancedMarker
              key={`${wp.lat}-${wp.lng}-${index}`}
              position={{ lat: wp.lat, lng: wp.lng }}
              title={wp.label || `Stop ${index + 2}`}
            >
              <Pin background="#1e293b" borderColor="#0f172a" glyphColor="#ffffff" glyphText={String(index + 2)} scale={1} />
            </AdvancedMarker>
          ))}
          {selectedPin && (
            <AdvancedMarker
              position={selectedPin}
              draggable={Boolean(onPinChange)}
              title={onPinChange ? 'Selected location — drag to fine-tune' : 'Destination'}
              onDragEnd={(event) => {
                if (!onPinChange || !event.latLng) return;
                const { lat: latVal, lng: lngVal } = readCoords(event.latLng);
                if (Number.isFinite(latVal) && Number.isFinite(lngVal)) {
                  onPinChange(Number(latVal.toFixed(6)), Number(lngVal.toFixed(6)));
                }
              }}
            >
              <Pin background="#ca8a04" borderColor="#713f12" glyphColor="#ffffff" scale={1.15} />
            </AdvancedMarker>
          )}
          {children}
        </GoogleMap>
      </div>
      <div className="absolute right-2.5 top-2.5 z-10 flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm backdrop-blur-sm">
        <button
          type="button"
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
            mapType === 'roadmap' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
          onClick={() => setMapType('roadmap')}
        >
          Map
        </button>
        <button
          type="button"
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
            mapType === 'hybrid' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
          onClick={() => setMapType('hybrid')}
        >
          <Layers size={13} aria-hidden="true" /> Satellite
        </button>
        <button
          type="button"
          aria-pressed={manuallyExpanded}
          aria-label={isExpanded ? 'Restore compact map size' : 'Expand map size'}
          className={`inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors ${
            manuallyExpanded ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
          onClick={() => {
            if (isExpanded) {
              setManuallyExpanded(false);
              if (hovered) setSuppressHoverUntilLeave(true);
            } else {
              setSuppressHoverUntilLeave(false);
              setManuallyExpanded(true);
            }
          }}
        >
          {isExpanded ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
          <span className="hidden sm:inline">{isExpanded ? 'Compact' : 'Expand'}</span>
        </button>
      </div>
      {onPinChange && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
          <span>
            {selectedPin
              ? `Pin at ${formatCoord(selectedPin.lat)}, ${formatCoord(selectedPin.lng)} · Tap map or drag pin to adjust.`
              : 'Tap anywhere on the map to drop a pin.'}
          </span>
          {selectedPin && onRegisterSiteHere && (
            <button
              type="button"
              className="button button-dark min-h-[36px] px-3 py-1.5 text-xs"
              onClick={() => onRegisterSiteHere(selectedPin.lat, selectedPin.lng)}
            >
              <Plus size={14} /> Add site here
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Modern Places API (New) search input with debounced autocomplete suggestions,
 * session-token bundling, keyboard navigation, and accessible status messaging.
 */
export function PlaceAutocompleteInput({
  label = 'Search any location',
  placeholder = 'Address, landmark, shop, town or place anywhere',
  value,
  onChange,
  onSelectPlace,
  hint,
}: {
  label?: string;
  placeholder?: string;
  value: string;
  onChange: (next: string) => void;
  onSelectPlace: (place: SelectedPlace) => void;
  hint?: string;
}) {
  const inputId = useId();
  const listId = useId();
  const hintId = useId();
  const placesLib = useMapsLibrary('places');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [fetchingDetails, setFetchingDetails] = useState(false);
  const [detailError, setDetailError] = useState('');
  const wrapperRef = useRef<HTMLDivElement>(null);

  const requestOpts = useMemo<Partial<google.maps.places.AutocompleteRequest>>(
    () => ({ language: 'en' }),
    [],
  );
  const { suggestions, isLoading, error, retry, resetSession } = useAutocompleteSuggestions(value, requestOpts);

  useEffect(() => {
    setActiveIndex(-1);
  }, [suggestions]);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const selectSuggestion = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      const pred = suggestion.placePrediction;
      if (!placesLib || !pred) return;
      setFetchingDetails(true);
      setDetailError('');
      try {
        const place = pred.toPlace();
        await place.fetchFields({
          fields: ['id', 'displayName', 'formattedAddress', 'location'],
        });
        const loc = place.location;
        if (!loc) {
          throw new Error('This place did not include exact coordinates. Try a nearby landmark or drop a pin on the map.');
        }
        const { lat: latVal, lng: lngVal } = readCoords(loc);
        if (!Number.isFinite(latVal) || !Number.isFinite(lngVal)) {
          throw new Error('Could not read coordinates for this place.');
        }
        const name = place.displayName || pred.mainText?.text || undefined;
        const address = place.formattedAddress || pred.text?.text || undefined;
        onChange(name && address && !address.startsWith(name) ? `${name}, ${address}` : address || name || '');
        setOpen(false);
        resetSession();
        onSelectPlace({
          placeId: place.id || pred.placeId || undefined,
          name,
          address,
          latitude: Number(latVal.toFixed(6)),
          longitude: Number(lngVal.toFixed(6)),
        });
      } catch (err) {
        if (isGmpQuotaError(err)) {
          notifyGmpQuotaExceeded();
        }
        setDetailError(err instanceof Error ? err.message : 'Could not load details for this place.');
      } finally {
        setFetchingDetails(false);
      }
    },
    [placesLib, onChange, onSelectPlace, resetSession],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!open || suggestions.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((i) => (i + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (event.key === 'Enter' && activeIndex >= 0 && suggestions[activeIndex]) {
      event.preventDefault();
      void selectSuggestion(suggestions[activeIndex]);
    }
  };

  const showDropdown = open && value.trim().length >= 2;

  return (
    <div ref={wrapperRef} className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="field-label">
        {label}
      </label>
      <div className="relative">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
        />
        <input
          id={inputId}
          type="text"
          className="field w-full !pl-10 !pr-10"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          aria-controls={listId}
          aria-describedby={hint ? hintId : undefined}
          autoComplete="off"
          maxLength={160}
          placeholder={placeholder}
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            onChange(event.target.value);
            setDetailError('');
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {(isLoading || fetchingDetails) ? (
          <Loader2
            size={16}
            aria-label="Searching"
            className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-slate-500"
          />
        ) : value ? (
          <button
            type="button"
            aria-label="Clear location search"
            className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            onClick={() => {
              onChange('');
              setDetailError('');
              resetSession();
            }}
          >
            <X size={15} />
          </button>
        ) : null}

        {showDropdown && (
          <div
            id={listId}
            role="listbox"
            className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg"
          >
            {error ? (
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs text-amber-900" role="alert">
                <span>Live place search is unavailable right now.</span>
                <button type="button" className="button button-light min-h-[36px] px-2.5 text-xs" onClick={retry}>
                  Try again
                </button>
              </div>
            ) : isLoading && suggestions.length === 0 ? (
              <p className="m-0 px-3 py-3 text-xs text-slate-500" role="status">
                Searching locations…
              </p>
            ) : suggestions.length === 0 ? (
              <div className="space-y-1 p-3 text-xs text-slate-600" role="status">
                <p className="m-0 font-medium text-slate-800">No matching places found.</p>
                <p className="m-0">Try a town, landmark or road name — or drop a pin directly on the map.</p>
              </div>
            ) : (
              <ul className="m-0 list-none p-1">
                {suggestions.map((suggestion, index) => {
                  const pred = suggestion.placePrediction;
                  if (!pred) return null;
                  const main = pred.mainText?.text || pred.text?.text || '';
                  const secondary = pred.secondaryText?.text || '';
                  const isActive = index === activeIndex;
                  return (
                    <li key={pred.placeId || `${main}-${index}`} role="option" aria-selected={isActive}>
                      <button
                        type="button"
                        className={`flex min-h-[44px] w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          isActive ? 'bg-slate-100 text-slate-950' : 'text-slate-900 hover:bg-slate-50'
                        }`}
                        onClick={() => void selectSuggestion(suggestion)}
                      >
                        <MapPin size={15} className="mt-0.5 shrink-0 text-slate-500" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{main}</span>
                          {secondary && <span className="block truncate text-xs text-slate-500">{secondary}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      {hint && (
        <small id={hintId} className="muted">
          {hint}
        </small>
      )}

      {detailError && (
        <small role="alert" className="text-amber-800">
          {detailError}
        </small>
      )}
    </div>
  );
}

function formatDurationMinutes(durationMillis: number): string {
  const totalMins = Math.max(1, Math.round(durationMillis / 60000));
  if (totalMins < 60) return `${totalMins} min`;
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
}

/**
 * Self-contained in-app multi-stop or point-to-point route viewer with
 * distance, duration, Map/Satellite toggle, and turn-by-turn steps — zero redirects.
 */
export function InAppRouteMap({
  stops,
  title = 'Route inside Enerlectra',
  onClose,
}: {
  stops: Array<{ lat: number; lng: number; label: string }>;
  title?: string;
  onClose?: () => void;
}) {
  const [travelMode, setTravelMode] = useState<'DRIVING' | 'WALKING'>('DRIVING');
  const [summary, setSummary] = useState<ComputedRouteSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [stepsOpen, setStepsOpen] = useState(true);

  if (stops.length < 2) return null;

  const origin = stops[0];
  const destination = stops[stops.length - 1];
  const intermediates = stops.slice(1, -1);

  return (
    <SiteMapsProvider
      fallback={
        <div className="panel form-stack">
          <p className="muted m-0 text-sm">Interactive route map is unavailable in this preview.</p>
        </div>
      }
    >
      <div className="panel form-stack" aria-label={title}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Route size={16} className="text-slate-700" aria-hidden="true" />
            <b className="text-sm text-slate-900">{title}</b>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={`min-h-[36px] rounded-md px-2.5 text-xs font-medium ${
                travelMode === 'DRIVING' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700'
              }`}
              onClick={() => setTravelMode('DRIVING')}
            >
              Drive
            </button>
            <button
              type="button"
              className={`min-h-[36px] rounded-md px-2.5 text-xs font-medium ${
                travelMode === 'WALKING' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700'
              }`}
              onClick={() => setTravelMode('WALKING')}
            >
              Walk
            </button>
            {onClose && (
              <button type="button" className="button button-light min-h-[36px]" onClick={onClose}>
                <X size={14} /> Close route
              </button>
            )}
          </div>
        </div>

        <InteractiveSiteMap
          originPin={origin}
          waypointPins={intermediates}
          selectedPin={destination}
          skipAutoCamera
          heightClass="h-[280px] sm:h-[320px]"
          bloomHeightClass="h-[460px] sm:h-[520px]"
          bloomOnHover
          label={title}
        >
          <RouteDisplayOverlay
            origin={origin}
            destination={destination}
            intermediates={intermediates}
            travelMode={travelMode}
            onComputed={setSummary}
            onLoadingChange={setLoading}
            onError={setRouteError}
          />
        </InteractiveSiteMap>

        {loading && (
          <p className="m-0 flex items-center gap-2 text-xs text-slate-600" role="status">
            <Loader2 size={14} className="animate-spin" /> Calculating route…
          </p>
        )}
        {routeError && (
          <p className="m-0 text-xs text-amber-800" role="alert">
            {routeError}
          </p>
        )}
        {summary && !loading && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm text-slate-900">
                <b>{(summary.distanceMeters / 1000).toFixed(1)} km</b> · about {formatDurationMinutes(summary.durationMillis)}
              </div>
              {summary.steps.length > 0 && (
                <button
                  type="button"
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70"
                  onClick={() => setStepsOpen((open) => !open)}
                >
                  {stepsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  {stepsOpen ? 'Hide steps' : `Show ${summary.steps.length} steps`}
                </button>
              )}
            </div>
            {stepsOpen && summary.steps.length > 0 && (
              <ol className="m-0 max-h-48 space-y-1.5 overflow-y-auto pl-5 text-xs text-slate-700">
                {summary.steps.map((step, index) => (
                  <li key={`${index}-${step.instruction.slice(0, 16)}`} className="leading-relaxed">
                    <span>{step.instruction}</span>{' '}
                    <span className="text-slate-500">({step.distanceText})</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </SiteMapsProvider>
  );
}

/**
 * Top-level location explorer & in-app directions view for the Sites workspace.
 * Everything—place search, satellite inspection, and route directions—stays
 * inside Enerlectra without redirecting out to external tabs.
 */
export function SiteLocationExplorer({
  savedSites,
  canWrite,
  explorerFocus,
  onUseLocationForSite,
}: {
  savedSites: Site[];
  canWrite: boolean;
  explorerFocus?: ExplorerFocus | null;
  onUseLocationForSite: (place: SelectedPlace) => void;
}) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<SelectedPlace | null>(null);
  const [mapType, setMapType] = useState<'roadmap' | 'hybrid'>('roadmap');
  const [targetZoom, setTargetZoom] = useState(16);
  const [cameraRevision, setCameraRevision] = useState(0);

  // In-app directions state
  const [directionsOpen, setDirectionsOpen] = useState(false);
  const [originPlace, setOriginPlace] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [originQuery, setOriginQuery] = useState('');
  const [originGpsBusy, setOriginGpsBusy] = useState(false);
  const [originError, setOriginError] = useState('');
  const [travelMode, setTravelMode] = useState<'DRIVING' | 'WALKING'>('DRIVING');
  const [routeSummary, setRouteSummary] = useState<ComputedRouteSummary | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [stepsExpanded, setStepsExpanded] = useState(true);

  const pinnedSavedSites = useMemo(
    () =>
      savedSites.filter(
        (site): site is Site & { latitude: number; longitude: number } =>
          typeof site.latitude === 'number' &&
          Number.isFinite(site.latitude) &&
          typeof site.longitude === 'number' &&
          Number.isFinite(site.longitude),
      ),
    [savedSites],
  );

  // React to site-row "Directions" or "View satellite" clicks from parent
  useEffect(() => {
    if (!explorerFocus) return;
    setPicked({
      name: explorerFocus.name,
      address: explorerFocus.address,
      latitude: explorerFocus.lat,
      longitude: explorerFocus.lng,
    });
    setQuery(explorerFocus.name || explorerFocus.address || '');
    setMapType(explorerFocus.mapType ?? 'roadmap');
    setTargetZoom(explorerFocus.mapType === 'hybrid' ? 18 : 16);
    setCameraRevision((r) => r + 1);
    if (explorerFocus.mode === 'directions') {
      setDirectionsOpen(true);
      setRouteError(null);
      setOriginError('');
    } else {
      setDirectionsOpen(false);
    }
  }, [explorerFocus]);

  const useMyLocationAsOrigin = () => {
    if (!navigator.geolocation) {
      setOriginError('Device location is unavailable here. Choose a saved site or search a starting place instead.');
      return;
    }
    setOriginGpsBusy(true);
    setOriginError('');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setOriginGpsBusy(false);
        if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) {
          setOriginError('Could not read your device coordinates.');
          return;
        }
        setOriginPlace({
          lat: Number(coords.latitude.toFixed(6)),
          lng: Number(coords.longitude.toFixed(6)),
          label: 'My current location',
        });
        setOriginQuery('My current location');
      },
      () => {
        setOriginGpsBusy(false);
        setOriginError('Could not get your location. Choose a saved site or type a starting place below.');
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  };

  const fallbackSiteActions = picked && <div className="button-row"><a className="button button-light" href={siteDirectionsUrl(picked.latitude,picked.longitude)} target="_blank" rel="noopener noreferrer">Open directions in Google Maps</a><a className="button button-light" href={siteSatelliteUrl(picked.latitude,picked.longitude)} target="_blank" rel="noopener noreferrer">View satellite in Google Maps</a></div>;
  if (!GOOGLE_MAPS_API_KEY) {
    const externalSearch = sitePlaceSearchUrl(query);
    return (
      <section className="panel form-stack" aria-label="Find any location">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-base font-semibold">Find any location</h3>
            <p className="muted m-0 text-sm">
              In-app map search is unavailable. You can still find places with Google Maps, use device GPS or paste a WhatsApp pin.
            </p>
          </div>
          {externalSearch && (
            <a className="button button-light min-h-[36px]" href={externalSearch} target="_blank" rel="noopener noreferrer">
              Find a place in Google Maps
            </a>
          )}
        </div>
        <label className="field-wrap">
          <span className="field-label">Place name, address or town</span>
          <input
            className="field"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. Levy Junction Lusaka, or a clinic in Kitwe"
          />
        </label>
        {fallbackSiteActions}
      </section>
    );
  }

  const pinnedCount = pinnedSavedSites.length;
  const destinationCoords = picked ? { lat: picked.latitude, lng: picked.longitude } : null;

  return (
    <SiteMapsProvider
      fallback={
        <section className="panel form-stack" aria-label="Find any location">
          <p className="muted m-0 text-sm">
            The interactive map couldn’t load right now. You can still add sites, paste WhatsApp pins, or use GPS.
          </p>
          {fallbackSiteActions}
        </section>
      }
    >
      <section className="panel form-stack" aria-label="Find any location">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="m-0 text-base font-semibold">Search any location</h3>
            <p className="muted m-0 text-sm">
              {pinnedCount > 0
                ? `${pinnedCount} saved ${pinnedCount === 1 ? 'site' : 'sites'} on the map. Search anywhere, inspect satellite view, or plan directions right here.`
                : 'Search an address, landmark or town anywhere — or tap the map to drop a pin.'}
            </p>
          </div>
        </div>

        <PlaceAutocompleteInput
          label="Search places, addresses or landmarks"
          placeholder="e.g. Kabulonga Shopping Mall, Kitwe Central Hospital, or anywhere worldwide"
          value={query}
          onChange={setQuery}
          onSelectPlace={(place) => {
            setPicked(place);
            setTargetZoom(16);
            setCameraRevision((r) => r + 1);
          }}
        />

        {directionsOpen && picked && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3" aria-label="In-app directions">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="m-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Directions inside Enerlectra</p>
                <p className="m-0 truncate text-sm font-semibold text-slate-900">
                  To: {picked.name || picked.address || `${formatCoord(picked.latitude)}, ${formatCoord(picked.longitude)}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className={`min-h-[36px] rounded-md px-2.5 text-xs font-medium ${
                    travelMode === 'DRIVING' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700'
                  }`}
                  onClick={() => setTravelMode('DRIVING')}
                >
                  Drive
                </button>
                <button
                  type="button"
                  className={`min-h-[36px] rounded-md px-2.5 text-xs font-medium ${
                    travelMode === 'WALKING' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700'
                  }`}
                  onClick={() => setTravelMode('WALKING')}
                >
                  Walk
                </button>
                <button
                  type="button"
                  className="button button-light min-h-[36px]"
                  onClick={() => {
                    setDirectionsOpen(false);
                    setRouteSummary(null);
                    setRouteError(null);
                  }}
                >
                  <X size={14} /> Close directions
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <button
                type="button"
                className="button button-light min-h-[36px]"
                disabled={originGpsBusy}
                onClick={useMyLocationAsOrigin}
              >
                <Crosshair size={14} /> {originGpsBusy ? 'Getting location…' : 'Start from my location'}
              </button>
              {pinnedSavedSites.length > 0 && (
                <label className="field-wrap min-w-[180px] flex-1">
                  <span className="field-label">Or start from a saved site</span>
                  <select
                    className="field"
                    value=""
                    onChange={(event) => {
                      const chosen = pinnedSavedSites.find((s) => s.id === event.target.value);
                      if (!chosen) return;
                      setOriginError('');
                      setOriginPlace({ lat: chosen.latitude, lng: chosen.longitude, label: chosen.name });
                      setOriginQuery(chosen.name);
                    }}
                  >
                    <option value="">Choose a saved site…</option>
                    {pinnedSavedSites
                      .filter(
                        (s) =>
                          Math.abs(s.latitude - picked.latitude) > 0.0001 ||
                          Math.abs(s.longitude - picked.longitude) > 0.0001,
                      )
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>

            <PlaceAutocompleteInput
              label="Or search a starting address"
              placeholder="Type starting location, town or landmark"
              value={originQuery}
              onChange={setOriginQuery}
              onSelectPlace={(start) => {
                setOriginError('');
                setOriginPlace({
                  lat: start.latitude,
                  lng: start.longitude,
                  label: start.name || start.address || 'Starting point',
                });
              }}
            />

            {originError && (
              <small role="alert" className="block text-amber-800">
                {originError}
              </small>
            )}
          </div>
        )}

        <InteractiveSiteMap
          selectedPin={destinationCoords}
          savedSites={savedSites}
          originPin={directionsOpen ? originPlace : null}
          mapType={mapType}
          onMapTypeChange={setMapType}
          targetZoom={targetZoom}
          cameraRevision={cameraRevision}
          skipAutoCamera={Boolean(directionsOpen && originPlace && destinationCoords)}
          heightClass={directionsOpen ? 'h-[300px] sm:h-[340px]' : 'h-[240px] sm:h-[270px]'}
          bloomHeightClass={directionsOpen ? 'h-[480px] sm:h-[540px]' : 'h-[420px] sm:h-[460px]'}
          bloomOnHover
          label="Sites and location explorer map"
          onPinChange={
            directionsOpen
              ? undefined
              : (lat, lng) =>
                  setPicked((prev) => ({
                    name: prev?.name,
                    address: prev?.address,
                    latitude: lat,
                    longitude: lng,
                  }))
          }
          onSiteDirections={(site) => {
            setPicked({
              name: site.name,
              address: site.address ?? undefined,
              latitude: site.latitude,
              longitude: site.longitude,
            });
            setQuery(site.name);
            setDirectionsOpen(true);
            setRouteError(null);
            setOriginError('');
          }}
          onSiteSatellite={(site) => {
            setPicked({
              name: site.name,
              address: site.address ?? undefined,
              latitude: site.latitude,
              longitude: site.longitude,
            });
            setQuery(site.name);
            setDirectionsOpen(false);
            setMapType('hybrid');
            setTargetZoom(18);
            setCameraRevision((r) => r + 1);
          }}
        >
          {directionsOpen && originPlace && destinationCoords && (
            <RouteDisplayOverlay
              origin={{ lat: originPlace.lat, lng: originPlace.lng }}
              destination={destinationCoords}
              travelMode={travelMode}
              onComputed={setRouteSummary}
              onLoadingChange={setRouteLoading}
              onError={setRouteError}
            />
          )}
        </InteractiveSiteMap>

        {directionsOpen && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
            {!originPlace ? (
              <p className="m-0 text-xs text-slate-600">
                Choose <strong>Start from my location</strong>, pick a saved site, or search a starting address above to see the route and turn-by-turn steps right here.
              </p>
            ) : routeLoading ? (
              <p className="m-0 flex items-center gap-2 text-xs text-slate-600" role="status">
                <Loader2 size={14} className="animate-spin" /> Calculating route inside Enerlectra…
              </p>
            ) : routeError ? (
              <p className="m-0 text-xs text-amber-800" role="alert">
                {routeError}
              </p>
            ) : routeSummary ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm text-slate-900">
                    <b>{(routeSummary.distanceMeters / 1000).toFixed(1)} km</b> · about {formatDurationMinutes(routeSummary.durationMillis)} ({originPlace.label} → {picked?.name || 'Destination'})
                  </span>
                  {routeSummary.steps.length > 0 && (
                    <button
                      type="button"
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70"
                      onClick={() => setStepsExpanded((v) => !v)}
                    >
                      {stepsExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      {stepsExpanded ? 'Hide steps' : `Show ${routeSummary.steps.length} steps`}
                    </button>
                  )}
                </div>
                {stepsExpanded && routeSummary.steps.length > 0 && (
                  <ol className="m-0 max-h-52 space-y-1.5 overflow-y-auto pl-5 text-xs text-slate-700">
                    {routeSummary.steps.map((step, index) => (
                      <li key={`${index}-${step.instruction.slice(0, 16)}`} className="leading-relaxed">
                        <span>{step.instruction}</span>{' '}
                        <span className="text-slate-500">({step.distanceText})</span>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            ) : null}
          </div>
        )}

        {picked && (
          <div
            data-testid="picked-location-summary"
            className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3"
          >
            <div className="min-w-0">
              <p className="m-0 break-words text-sm font-semibold text-slate-900">
                {picked.name || 'Dropped pin'}
              </p>
              <p className="m-0 mt-0.5 break-words text-xs text-slate-600">
                {picked.address || `${formatCoord(picked.latitude)}, ${formatCoord(picked.longitude)}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canWrite && (
                <button
                  type="button"
                  className="button button-dark min-h-[36px]"
                  onClick={() => onUseLocationForSite(picked)}
                >
                  <Plus size={15} /> Register site here
                </button>
              )}
              <button
                type="button"
                className="button button-light min-h-[36px]"
                onClick={() => {
                  setDirectionsOpen((open) => !open);
                  setRouteError(null);
                  setOriginError('');
                }}
              >
                <Navigation size={14} /> {directionsOpen ? 'Hide directions' : 'Directions'}
              </button>
              <button
                type="button"
                className="button button-light min-h-[36px]"
                onClick={() => {
                  const next = mapType === 'hybrid' ? 'roadmap' : 'hybrid';
                  setMapType(next);
                  setTargetZoom(next === 'hybrid' ? 18 : 16);
                  setCameraRevision((r) => r + 1);
                }}
              >
                <Layers size={14} /> {mapType === 'hybrid' ? 'Street map' : 'Satellite view'}
              </button>
              <button
                type="button"
                className="button button-light min-h-[36px]"
                onClick={() => {
                  setPicked(null);
                  setQuery('');
                  setDirectionsOpen(false);
                  setRouteSummary(null);
                  setRouteError(null);
                }}
              >
                Clear pin
              </button>
            </div>
          </div>
        )}
      </section>
    </SiteMapsProvider>
  );
}

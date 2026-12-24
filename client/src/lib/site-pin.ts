type SitePin = { latitude: number; longitude: number };
const degrees = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function validPin(latitude: unknown, longitude: unknown): boolean {
  return typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90
    && typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

export function parseSitePin(latitude: string, longitude: string): SitePin | undefined {
  const lat = latitude.trim();
  const lon = longitude.trim();
  if (!lat && !lon) return undefined;
  if (!lat || !lon) throw new Error('Enter both latitude and longitude, or leave both blank.');
  if (!degrees.test(lat) || !degrees.test(lon) || !validPin(Number(lat), Number(lon))) {
    throw new Error('Enter decimal coordinates: latitude from -90 to 90 and longitude from -180 to 180.');
  }
  return { latitude: Number(lat), longitude: Number(lon) };
}

function parseCoordinatePair(text: string): SitePin | undefined {
  const parts = text.split(',');
  return parts.length === 2 ? parseSitePin(parts[0], parts[1]) : undefined;
}

export function parseSharedSitePin(value: string): SitePin {
  const text = value.trim();
  if (text.length > 4096) throw new Error('That link is too long. Paste the decimal coordinates instead.');
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(text)) {
    const pin = parseCoordinatePair(text);
    if (pin) return pin;
    throw new Error('Paste a Google Maps pin link or coordinates such as -14.4265, 28.4396.');
  }
  let url: URL;
  try { url = new URL(text); } catch { throw new Error('That link is incomplete. Paste the decimal coordinates instead.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error('Use an HTTPS Google Maps pin link or paste the coordinates.');
  }
  if (url.hostname === 'maps.app.goo.gl' || (url.hostname === 'goo.gl' && url.pathname.startsWith('/maps/'))) {
    throw new Error('Open the short link in Google Maps, then copy the pin’s coordinates and paste them here.');
  }
  if (!['www.google.com', 'google.com', 'maps.google.com'].includes(url.hostname) ||
      (!(url.pathname === '/maps' || url.pathname.startsWith('/maps/')) && !(url.hostname === 'maps.google.com' && url.pathname === '/'))) {
    throw new Error('Use a Google Maps pin link or paste the coordinates.');
  }
  const isDirections = /^\/maps\/dir(?:\/|$)/.test(url.pathname) || url.searchParams.has('destination');
  if (!isDirections && !url.searchParams.has('map_action')) {
    for (const key of ['q', 'query']) {
      const target = url.searchParams.get(key);
      if (target && target.split(',').length === 2 && target.split(',').every(part=>degrees.test(part.trim()))) {
        const pin = parseCoordinatePair(target);
        if (pin) return pin;
      }
    }
    // A place geometry may differ from the current camera centre (@lat,lng).
    if (url.pathname.startsWith('/maps/place/')) {
      const matches = [...url.pathname.matchAll(/!3d([-+]?[0-9.]+)!4d([-+]?[0-9.]+)(?=!|\/|$)/g)];
      if (matches.length === 1) {
        const pin = parseSitePin(matches[0][1], matches[0][2]);
        if (pin) return pin;
      }
    }
  }
  throw new Error('That link doesn’t specify an exact pin. Open it in Google Maps, then copy the pin’s coordinates.');
}

export function sitePlaceSearchUrl(value: string): string | undefined {
  const query = value.trim().replace(/\s+/g, ' ');
  if (query.length < 2 || query.length > 160) return undefined;
  return 'https://www.google.com/maps/search/?' + new URLSearchParams({ api:'1', query });
}

export function siteDirectionsUrl(latitude: number | null | undefined, longitude: number | null | undefined): string | undefined {
  if (!validPin(latitude, longitude)) return undefined;
  return 'https://www.google.com/maps/dir/?' + new URLSearchParams({ api:'1', destination:latitude+','+longitude, travelmode:'driving' });
}

export function siteSatelliteUrl(latitude: number | null | undefined, longitude: number | null | undefined): string | undefined {
  if (!validPin(latitude, longitude)) return undefined;
  return 'https://www.google.com/maps/@?' + new URLSearchParams({ api:'1', map_action:'map', center:latitude+','+longitude, zoom:'18', basemap:'satellite' });
}

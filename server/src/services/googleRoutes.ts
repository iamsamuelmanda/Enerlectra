type Coordinates = { latitude: number; longitude: number };

export type GoogleRouteSummary = {
  distanceMeters: number;
  durationSeconds: number;
};

const GOOGLE_ROUTES_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes';

export async function computeGoogleRoute(
  origin: Coordinates,
  destination: Coordinates,
  apiKey = process.env.GOOGLE_MAPS_API_KEY,
): Promise<GoogleRouteSummary> {
  if (!apiKey?.trim()) throw new Error('GOOGLE_MAPS_NOT_CONFIGURED');

  const response = await fetch(GOOGLE_ROUTES_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
    },
    body: JSON.stringify({
      origin: { location: { latLng: origin } },
      destination: { location: { latLng: destination } },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_UNAWARE',
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (response.status === 401 || response.status === 403) throw new Error('GOOGLE_MAPS_API_ACCESS_DENIED');
  if (response.status === 429) throw new Error('GOOGLE_MAPS_RATE_LIMITED');
  if (!response.ok) throw new Error('GOOGLE_MAPS_PROVIDER_UNAVAILABLE');

  const payload = await response.json() as {
    routes?: Array<{ distanceMeters?: unknown; duration?: unknown }>;
  };
  const route = payload.routes?.[0];
  const distanceMeters = route?.distanceMeters;
  const duration = route?.duration;
  const durationMatch = typeof duration === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(duration) : null;
  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters) || distanceMeters < 0 || !durationMatch) {
    throw new Error('GOOGLE_MAPS_ROUTE_UNAVAILABLE');
  }

  return { distanceMeters, durationSeconds: Number(durationMatch[1]) };
}

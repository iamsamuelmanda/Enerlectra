# Google Routes integration

Enerlectra can estimate driving distance and duration between two sites that already have coordinates. The authenticated `POST /api/resources/sites/route` endpoint requires `site.read`, resolves both site IDs inside the active organisation, and sends only their latitude and longitude to Google's Routes API. It does not send site names or addresses and does not write to the database.

The backend reads `GOOGLE_MAPS_API_KEY` at runtime. Keep this key server-side and restrict it in Google Cloud to the Routes API and the Enerlectra server's allowed use. The API returns only distance and duration. If the key is absent or restricted incorrectly, the route planner reports a safe setup error; no credentials are returned to the browser.

Users can add decimal-degree coordinates when creating a site. The route planner appears once an organisation has two located sites and provides an optional Google Maps directions link. No geocoding or location lookup is performed.

Local adapter coverage is in `test/google-routes-api.test.mjs`. A production acceptance gate still needs a configured, restricted server key and a real route request; this implementation does not change Render secrets or production data.

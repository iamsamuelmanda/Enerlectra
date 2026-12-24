# Enerlectra deployment

The application and website are hosted on Vercel. The API runs on Render; identity and persistent data use Supabase. The GitLab main branch remains the production release source until the verified GitHub transition is explicitly approved.

- Keep production credentials in the respective hosting providers, not in source control.
- Run all tests, build checks, security scans and the protected signed-in acceptance checks in Peekaboo on the exact candidate before release.
- Apply reviewed database migrations in order to the appropriate environment, with a verified rollback copy.
- Confirm Render and Vercel deploy the same approved change and verify live user journeys after release.

This migration candidate does not deploy or change production.

# Enerlectra public website

Standalone static marketing website, isolated from the authenticated application in `client/`.

Vercel project settings: project `client` (`prj_DyDwlVWbcjDDMnyyy1gXWh5IK8eh`), framework Other, root directory `website`, no build command, no install command. Production aliases are `enerlectra.com` and `www.enerlectra.com`. Preserve existing `app` and `api` DNS records at Namecheap.

> The project is named `client` in Vercel, not `enerlectra-public`. An earlier version of this README recorded the wrong name; the public site is still served from the `website` root of this repository.

## Search registration (as of 2026-12-04)

- **Google Search Console:** a domain-level DNS TXT record `google-site-verification=...` exists for `enerlectra.com`, which is consistent with a verified Domain property. Account access and sitemap submission cannot be verified from the repository; the founder must confirm both in Search Console.
- **Bing Webmaster Tools:** no `msvalidate.01` DNS record or `BingSiteAuth.xml` file is present, so Bing verification is not evidenced. Verify via import from a verified Search Console property, or add the Bing verification record with founder approval. Do not modify DNS as part of a website change.
- **Sitemap:** `https://enerlectra.com/sitemap.xml` lists the seven canonical, indexable HTML pages only. `llms.txt` and `enerlectra-overview.md` remain publicly accessible for machine retrieval but are intentionally excluded from the sitemap because they are not indexable landing pages.
- **Canonical host:** `http://` and `www` redirect to `https://enerlectra.com/`; HSTS is served on HTTPS.

## Crawler policy

`robots.txt` allows `OAI-SearchBot`, `ClaudeBot`, `PerplexityBot`, `Googlebot`, `Bingbot` and all other user agents, and disallows private application paths. Those disallow rules are crawl hygiene, not access control; authentication is enforced by the separate application at `app.enerlectra.com`.

`GPTBot` is also allowed. It is a model-training crawler, not a search-retrieval crawler, and this allowance predates the current acceptance work. It must not be changed without explicit founder confirmation.


## Public privacy notice

- Canonical public URL: https://enerlectra.com/privacy-policy/
- Source: `website/privacy-policy/index.html`
- The notice is an interim, transparent description of the service and current business-name status. It must be reconciled with actual production data flows, subprocessors, retention, transfers and any applicable Zambian registration/appointment requirements as the service and legal entity evolve.
- Keep the Namecheap DNS records for `enerlectra.com`, `app` and `api` unchanged. The static public site is deployed separately from the authenticated application.

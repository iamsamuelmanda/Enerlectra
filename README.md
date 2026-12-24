# Enerlectra

**The intelligent operating platform for energy businesses.**

Enerlectra helps renewable energy businesses manage their customers, sites, equipment, service operations and commercial records in one workspace. It is designed around the daily work of solar installers, energy service companies, equipment suppliers and other energy operators.

## Enerlectra Platform

The Platform connects the operational work behind an energy business:

- Customer and site management
- Installation, commissioning, equipment and warranty records
- Field service, maintenance and customer support
- Collections, payment reconciliation and stock visibility
- Contract management and portfolio reporting

Ellie is Enerlectra's organisational intelligence layer. Ellie uses operational evidence and business context to identify what needs attention, recommend actions and coordinate authorised work. Decisions and outcomes remain traceable to the relevant customer, site, equipment or work record.

## Enerlectra Market

Market is a separate product for energy industry participants. Its purpose is to help businesses discover commercial opportunities, find suitable suppliers or service partners and establish useful connections. It does not require a Platform subscription or access to a business's private workspace.

## Engineering

The current Platform uses React, TypeScript and Vite for the web application; Node.js and Express for the API; and Supabase Auth and PostgreSQL for identity and data. The public website and application are hosted on Vercel, with the API hosted on Render.

The current production source is maintained in [Enerlectra on GitLab](https://gitlab.com/iamsamuelmanda/Enerlectra). The GitHub default branch still contains an older source snapshot. The [current GitHub migration candidate](https://github.com/iamsamuelmanda/Enerlectra/tree/prepare/current-platform-clean-history-24dec) has its own release checks. Do not deploy the older checkout.

## Product and engineering principles

- One operating workspace, with organisation-scoped data and role-based access.
- Evidence before inference; no invented facts or unverified outcomes.
- Connected services support the business's own operations, with permission and accountability.
- Mobile-first workflows and plain language.
- Automated tests, security checks, and signed-in acceptance in an isolated test environment before production release.

## Visit Enerlectra

- [Website](https://enerlectra.com)
- [Platform](https://app.enerlectra.com)
- [Market](https://market.enerlectra.com)
- Enquiries: [hello@enerlectra.com](mailto:hello@enerlectra.com)

Built in Zambia for energy businesses.

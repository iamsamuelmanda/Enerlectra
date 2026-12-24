# Connections, Navigation and Accessibility Remediation

**Baseline:** `main` at `4d29ee2af781a05fd6d51f6a6fbb0d1124fae6e9`  
**Production tenant inspected:** EIGHT DIGITS ENTERPRISES  
**Purpose:** Record root causes before broader UI and data remediation.

## Verified production findings

- The organisation has one active operating profile named `Default operating profile` with empty JSON configuration.
- There are no organization capability rows and no active organization policies for this tenant. Ellie’s statement that the operating profile is unconfigured is consistent with the canonical database.
- The tenant has nine integration connection rows: six Google Workspace rows, one WhatsApp Business row, one Lenco Mobile Money row and one signed webhook row.
- All six Google rows are distinct records with random connector keys, no provider identity, no credential ciphertext and `PENDING` sync state. They are incomplete setup attempts, not six verified Google accounts.
- The Home experience currently surfaces connection rows as individual service rows. This exposes duplicates and makes setup appear more complete than it is.
- WhatsApp Business Embedded Signup is a separate provider integration from the WhatsApp `wa.me` chat-link utility. The current Settings component presents both on the same long page and separates provider selection, connection creation and account management.
- Google OAuth start checks six exact environment variables: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `FRONTEND_URL`, `BYOC_OAUTH_STATE_SECRET` (minimum 32 characters), and `BYOC_CREDENTIAL_ENCRYPTION_KEY`. The current error response does not identify which check failed.
- Render’s connected service tools expose environment-variable updates but not a read operation for configured variable names/values. Therefore the exact missing production key cannot yet be established through that integration.

## Root causes in code

1. `ConnectionsCenter.tsx` creates a new Google connection with a random connector key on every Connect action, with no reuse of an unfinished setup.
2. The component renders the provider catalogue, a separate connection-creation form, the WhatsApp chat-link utility, and a separate global connected-connections list on one page.
3. The global list repeats account-level controls for every connection row, even when multiple rows are incomplete attempts for the same provider.
4. WhatsApp setup is not a single guided flow: the provider catalogue selection sets form state, then users must locate and submit a separate form to invoke Meta Embedded Signup.
5. Settings routes are addressable through React Router, but the section content did not provide a clear return-to-settings control.
6. The Home screen counts connection records rather than distinct provider services.
7. Ellie’s answer is accurate for the current tenant state. The UX gap is that the dashboard does not sufficiently distinguish configured operational capabilities from provider connections and setup attempts.

## Target experience

- A persistent, keyboard-accessible return path from every Settings subsection to the Settings overview, plus normal browser history support.
- A compact provider directory grouped by service family: Google Workspace, WhatsApp Business, Mobile Money, Files & imports, and Business systems.
- Selecting a provider opens its own focused configuration workspace. All provider-specific actions, permissions, records, sync history, diagnostics, pause and disconnect controls remain inside that workspace.
- One Google Workspace provider destination, with actual accounts shown within it only when identity is verified. Unfinished authorisation attempts are reused or clearly grouped; no automatic deletion of historical rows.
- WhatsApp Business Embedded Signup presented as one guided, named flow. The standalone WhatsApp chat-link utility is moved to the communication workspace, not mixed into provider integration administration.
- Home displays distinct services, with readiness derived from verified connection state. It must not label pending setup as connected.
- Ellie and Home use the same organisation context source and clearly distinguish an empty operating profile, unselected capabilities, provider setup and verified operational records.

## Accessibility and visual language

- WCAG 2.2 AA target: text and component contrast, visible focus, semantic landmarks, labels and error association, keyboard-only operation, screen-reader names, zoom/reflow, reduced motion, and touch targets of at least 44 CSS pixels where practical.
- Use plain language and action-first labels. Avoid internal provider terminology unless explained.
- Keep one primary action per screen, progressive disclosure for advanced diagnostics, consistent spacing and restrained card density.
- Do not rely on colour alone for readiness; pair status text with icons/labels.
- Support narrow mobile layouts without horizontal scrolling; avoid side-by-side provider forms on phone screens.

## Safe implementation sequence

1. Add names-only Google OAuth missing-configuration diagnostics. Never return environment values.
2. Stop Google setup retries from creating new records when an unfinished setup can be reused. Preserve existing records pending a separate, evidence-based reconciliation decision.
3. Group Home connection entries by provider and derive readiness from actual connection state.
4. Introduce explicit Settings return navigation and accessible focus/touch defaults.
5. Refactor Connections into provider family → provider workspace → account details. Move all lifecycle actions into the provider workspace and remove the global bottom list.
6. Separate WhatsApp Business Embedded Signup from the chat-link utility; add a guided, step-based connection flow and actionable failure states.
7. Reconcile Render environment configuration against the exact runtime contract, then verify OAuth end-to-end with a controlled account.
8. Add cross-screen tests, keyboard and screen-reader checks, responsive checks, and production acceptance.

## Safety constraints

- No production connection rows are deleted or merged by display name.
- No secrets are printed, returned, or copied into diagnostics.
- No external provider writes or payment execution are enabled by this work.
- No schema change is introduced until a unique provider-account identity and idempotency contract are demonstrated to be necessary.

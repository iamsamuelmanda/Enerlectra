# Equipment connections

One layer reads any manufacturer's system. Each manufacturer is a small adapter. All of them write to the same equipment record (`monitoring_alerts`), so warranty, parts, visits and repair follow-up never depend on the brand.

## Where things are

| Part | File |
|---|---|
| What an adapter must provide | `server/src/services/equipment/contract.ts` |
| Read-only, rate-limited requests | `server/src/services/equipment/http.ts` |
| Background checks | `server/src/services/equipment/checker.ts` |
| Victron VRM, DeyeCloud, Growatt | `server/src/services/equipment/victron.ts`, `deye.ts`, `growatt.ts` |
| One fault seen by two systems | `server/src/services/equipment/sameFault.ts` |
| Sign in, devices, matching | `server/src/routes/equipmentConnections.ts` |
| Tables and functions | `supabase/v2/migrations/291_equipment_connections.sql` |
| The one sign-in screen | `client/src/components/EquipmentConnectionSetup.tsx` |

## Rules

- Official APIs only, and only the requests an adapter lists. Anything else is refused before it leaves the server. No equipment control.
- Sign-in details are encrypted. For Deye, neither the password nor the app secret is kept, only the sign-in Deye returns.
- Each business connects its own account. There is no shared or central account, and one business never sees another's.
- An account with nothing in it still connects. It shows no equipment, and systems added later appear by themselves.
- When a maker is down or asks us to slow down, the equipment and sign-in stay and checks are spaced out until it recovers.
- Disconnecting deletes the saved sign-in. Connecting the same account again keeps the matches already made.
- A fault that stops in the maker's system is evidence. A person confirms the repair.
- A fault that comes back stays on the same open record and is counted again.
- No reading, an old reading or a silent unit is never a fault, and never proof of a repair. It is shown as not reporting.
- One unit seen through two systems (such as an inverter in its maker's cloud and in a logger's cloud) keeps one fault with both sources on it. Reports are joined only for the same unit, the same time and plainly the same meaning, inside one business. When in doubt both are kept.
- The utility being off is recorded as information. It is not something to repair, so nobody is sent.
- Suggested parts come only from the business's own past visits and stock.

## Turning it on

Off by default. Apply migration 291 first, then set `EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID` for one workspace, or `EQUIPMENT_CONNECTIONS_ENABLED=true` for all.

## Growatt

Growatt's own cloud (ShineServer, and OSS for installers) is a separate system from SOLARMAN. One cannot read the other's systems, so each has its own connection.

| Question | Answer | Source |
|---|---|---|
| Where | `openapi.growatt.com` for Europe and other countries (so Zambia), `openapi-us` for North America, `openapi-cn` for China. Australia is published without a secure address, so it is not offered | Official API pages, showdoc.com.cn/262556420217021 |
| Sign-in | An API token the account holder creates in OSS or ShineServer. No password is asked for | Official |
| Token life | Until the owner cancels it. "Tentative" in Growatt's words | Official |
| What the token may do | Also change settings. Enerlectra's list of allowed requests contains none of those | Official; enforced in `growatt.ts` |
| Limits | The same request once in 5 minutes. A refusal waits and tries later | Official |
| Plant list about 10 times a day | Respected: read every 6 hours | Community library, not confirmed by Growatt |
| Price and commercial terms | None published for the API. Confirm in writing with Growatt before selling this | Not confirmed |

How a fault is read: the unit's own latest reading says whether something is wrong. Only then is its alarm list opened for the name. In every official example an alarm ends at the second it began, so that end time is not used. A fault stops when the unit itself reports that it is working.

Growatt's pages disagree about some status numbers for MAX, MIN and SPH units. Where they do, only a fault code makes it a fault, and only power output with no code makes it working. Anything else stays unknown.

To confirm with a real account: whether an installer's token shows all its customers' plants, the time zone of the readings, whether the limit is per unit or per request, and the status numbers above. PCS, HPS and PBD units are listed, but their faults are not read. A replaced token connects as a new connection: units match again by serial number, but matches made by hand must be made again.

The check that two systems agree runs inside one server. Running several servers would need a database rule first.

## Evidence, 31 December 2026

| | Victron | Deye | Growatt |
|---|---|---|---|
| Implemented and integrated | Yes | Yes | Yes |
| Controlled-tested (made-up data, through the same journey) | Yes | Yes | Yes, and against Growatt's own published examples |
| Read from the maker's real API | Public demo account; one real account with no systems in it | Refusals only; no real data yet | No |
| Real account accepted (sign-in only) | Yes, an empty one | No | No |
| Real equipment and faults read from an authorised account | No | No | No |
| Deployed or customer-validated | No | No | No |

None may be described as working until a real, authorised account has been read and one real fault has been followed through.

## Adding a maker

Write an adapter, add it to `equipment/index.ts`, the catalogue and the tool list, and add its official answer formats to `test/equipment-adapters.test.mjs` and `test/equipment-connections-peekaboo.live.test.mjs`. It must pass the same tests as the others.

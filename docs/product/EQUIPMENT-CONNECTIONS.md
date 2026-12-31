# Equipment connections

One layer reads any manufacturer's system. Each manufacturer is a small adapter. All of them write to the same equipment record (`monitoring_alerts`), so warranty, parts, visits and repair follow-up never depend on the brand.

## Where things are

| Part | File |
|---|---|
| What an adapter must provide | `server/src/services/equipment/contract.ts` |
| Read-only, rate-limited requests | `server/src/services/equipment/http.ts` |
| Background checks | `server/src/services/equipment/checker.ts` |
| Victron VRM, DeyeCloud, SOLARMAN | `server/src/services/equipment/victron.ts`, `deye.ts`, `solarman.ts` |
| Sign in, devices, matching | `server/src/routes/equipmentConnections.ts` |
| Tables and functions | `supabase/v2/migrations/291_equipment_connections.sql` |
| The one sign-in screen | `client/src/components/EquipmentConnectionSetup.tsx` |

## Rules

- Official APIs only, and only the requests an adapter lists. Anything else is refused before it leaves the server. No equipment control.
- Sign-in details are encrypted. For Deye and SOLARMAN, neither the password nor the app secret is kept, only the sign-in Deye returns.
- Each business connects its own account. There is no shared or central account, and one business never sees another's.
- An account with nothing in it still connects. It shows no equipment, and systems added later appear by themselves.
- When a maker is down or asks us to slow down, the equipment and sign-in stay and checks are spaced out until it recovers.
- Disconnecting deletes the saved sign-in. Connecting the same account again keeps the matches already made.
- A fault that stops in the maker's system is evidence. A person confirms the repair.
- A fault that comes back stays on the same open record and is counted again.
- Suggested parts come only from the business's own past visits and stock.

## Turning it on

Off by default. Apply migration 291 first, then set `EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID` for one workspace, or `EQUIPMENT_CONNECTIONS_ENABLED=true` for all.

## Evidence, 31 December 2026

| | Victron | Deye | SOLARMAN |
|---|---|---|---|
| Implemented and integrated | Yes | Yes | Yes |
| Controlled-tested (made-up data, all through the same tests) | Yes | Yes | Yes |
| Read from the maker's real API | Public demo account; one real account with no systems in it | Refusals only; no real data yet | Never contacted |
| Real account accepted (sign-in only) | Yes, an empty one | No | No |
| Real equipment and faults read from an authorised account | No | No | No |
| Deployed or customer-validated | No | No | No |

None may be described as working until a real, authorised account has been read and one real fault has been followed through.

## SOLARMAN

Built from its OpenAPI manual (V1.1.3) and never tried against the real service. To try it, a business asks SOLARMAN for an app ID and secret, and this server must be able to reach `globalapi.solarmanpv.com`.

- **It never says when a fault ended.** A fault is recorded as over only when the unit itself reports online with nothing wrong. The time kept is when Enerlectra first saw that. An offline unit is never called fixed.
- **Its alarm number is the kind of alarm, not one occurrence,** so the time is part of the id.
- **It does not say who made a unit.** Units match by serial number; otherwise a person says which one it is.
- **It lists faults for 30 days.** One that has been on for longer stays open until a person closes it.
- **Whether a unit is online is not shown,** because the manual numbers that field two different ways. Confirm it with a real account.
- Accounts are checked less often as they grow, to stay inside the free 200,000 requests a year. Confirm the allowance of a paid plan before raising it.

## Adding a maker

Write an adapter, add it to `equipment/index.ts`, the catalogue and the tool list, and add its official answer formats to `test/equipment-adapters.test.mjs` and `test/equipment-connections-peekaboo.live.test.mjs`. It must pass the same tests as the others.

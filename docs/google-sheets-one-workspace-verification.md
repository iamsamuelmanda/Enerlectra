# Isolated Google Sheets verification

This release makes the existing, read-only Sheets connection available for a live verification exercise in one selected workspace only. It does not automatically enable it, add a Google OAuth scope, publish the Google app, submit a review, change the DB, or write to Google.

## Review and enable

1. Release this code after the required checks. On Render, leave `PLATFORM_GOOGLE_SHEETS_ENABLED=false`. Set `PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID` to the exact ID of the verified Claude Test Workspace, not its name. Environment configuration takes effect after a healthy deployment. No wildcard or ID list is accepted.
2. Confirm a different authorized test workspace cannot see Sheets as available or authorize it. The scoped catalogue is private/no-store. Gmail and Drive availability remain independent.
3. In Claude Test Workspace, go to **Settings → Connections → Google Workspace → Allow read-only Google Sheets access** from the existing Google account. If already connected, select the same Google account. The app refuses an account switch and preserves the prior Gmail grant. Google may show an existing grant again. This flow never requests Drive or reads any provider records before a sheet range is selected.
4. Choose a spreadsheet you own, with a synthetic tab named **Demo** and cells **A1:C3**:

   | ID | Asset | Quantity |
   | --- | --- | --- |
   | DEMO-001 | Controller | 3 |
   | DEMO-002 | Meter | 8 |

   Paste its normal edit link, tab, and the range. Save, open the spreadsheet in Enerlectra, then sync the selected range. No public sharing is required. Do not choose a production register with customer information for a review recording.
5. Verify both known rows and exact values in the signed-in reader, then reopen from Home and compare once more. Check the persisted successful snapshot for the same selected range and run. Confirm no Drive or Gmail import was triggered by this Sheets selection. Record the outcome, not access tokens, provider callback URLs or private inbox screens. Keep verification submission separate from this capability check.

To end the exercise, remove the preview organization setting and redeploy with the global flag still off. That stops future consent completion, sync and reader access through this path. It does not delete imported history or revoke Google credentials automatically. Use the usual authorized disconnect procedure if revocation is wanted.

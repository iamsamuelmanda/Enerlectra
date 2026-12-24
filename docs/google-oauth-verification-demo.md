# Google OAuth verification: Enerlectra reviewer walkthrough

**Status:** preparation only. Use a dedicated test mailbox and a synthetic Enerlectra workspace. The Google app stays in Testing. Do not use a production mailbox or connect the owner’s real inbox as a shortcut.

## Submission scope

- Gmail `https://www.googleapis.com/auth/gmail.readonly` (restricted): read connected customer-support correspondence in Enerlectra and let authorised staff use it as case evidence. The message text is necessary to understand a customer’s report; headers alone do not serve that function. Enerlectra does not send, edit or delete Google messages.
- Sheets `https://www.googleapis.com/auth/spreadsheets.readonly` (sensitive): read an administrator-configured spreadsheet, tab and range for an existing business register. The application reads through the Sheets API, does not write back and does not request a Drive scope. The product limits its request to one configured range; OAuth grants read-only access to spreadsheets at account scope.
- The app requests `openid` and `email` for the connected account's identity. Review declared identity scopes and actual consent together. Do not add profile, Drive, Gmail send or any modification scope to make the demo work.
- [Google verification requirements](https://support.google.com/cloud/answer/13464321), [demo requirements](https://support.google.com/cloud/answer/13804565), [Gmail scope and assessment requirement](https://developers.google.com/workspace/gmail/api/auth/scopes).

## Prepare synthetic data

1. Use a clean mailbox listed under the project’s test users. Seed only a sample email before connecting. A Gmail sync may retrieve more than one message from the authorised mailbox. Sample subject: **Test: Charge controller service appointment**. Sample body: “Please confirm Wednesday’s inspection for Test Site A. This is synthetic data for the Enerlectra verification demo.”
2. Use a spreadsheet named **Enerlectra OAuth test register**, tab **Demo**, range **A1:C3**. The first row contains headers; the first column has unique, stable row IDs.

   | Record ID | Site | Status |
   | --- | --- | --- |
   | DEMO-001 | Test Site A | Inspection due |
   | DEMO-002 | Test Site B | Service complete |

3. Sign in to the isolated Enerlectra workspace as an administrator. Confirm Sheets is offered by the workspace. The deployed backend must explicitly enable `PLATFORM_GOOGLE_SHEETS_ENABLED`, and the Google Sheets API must be available to the OAuth project. A saved entry in Google Data Access does not prove either. Do not enable it for all production customers to make this recording.

## Record only after the live test passes

1. Start on Enerlectra and open its privacy notice. Show the same app name, logo and public URLs as in Google Auth Platform.
2. Open **Settings → Connections → Google Workspace**. Start from a clean connection. Show the Google consent screen and read-only Gmail and Sheets permissions. Show which test account authorises the connection; hide other accounts, secrets and unrelated data.
3. In Enerlectra’s Messages view, open the sample mail and show the message text. If linking it to a support case, use a fictional case only.
4. In the Sheets connection choose the spreadsheet, `Demo` tab and `A1:C3` range. Sync only that range. Reopen it and show the two expected IDs and statuses. Confirm values in Google are unchanged. Do not show invented fixtures as a real Google result.
5. Demonstrate where an admin can disconnect. Explain that disconnecting is not deletion. A separate data removal request can identify previously synced copies or linked evidence.
6. Check the resulting video does not expose customer data, credentials, or private URLs. Submit only a reviewer-accessible recording of the working flow.

## Gates before external review

- Confirm public privacy and deletion pages describe real data categories, server storage, permitted transfers, retention/deletion and distinctions between Gmail and Sheets. This working version does not by itself attest compliance.
- Identify hosting, database and any model providers that can process Google data. Confirm and document Google Limited Use handling and that any model-processing arrangement does not use Google data to train a general-purpose model. The current Ellie code can include authorised email content as evidence and has a separately guarded Sheets reader; do not state that Google data never reaches model processing without disabling and verifying those paths. Confirm approved retention settings and deletion of stored copies (including prior versions and linked evidence) with a synthetic test. Do not promise instant or automatic deletion.
- Check domain ownership and server-side restricted Gmail review/security assessment in Google’s verification process. Do not start a paid assessment or submit unverified attestations.

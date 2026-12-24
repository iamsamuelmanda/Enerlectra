# Website-origin Google sign-in
This changes application authentication only. The Gmail and Sheets connection and its scopes, callback and verification stay separate. Email/password and recovery are unaffected.

## Stage it
1. Use a web OAuth client for basic Google identity (`openid`, `email`, `profile` only). Give it the exact isolated app JavaScript origin in Google Cloud. Review Google Auth Platform branding: Enerlectra name, current official mark, home/privacy/terms and verified domain. Saving a logo does not publish it, and Google controls its own chooser and which surfaces can display the logo.
2. Configure the same client ID as an accepted Google audience in the isolated Supabase Auth project. Keep the nonce verification enabled. Never replace an existing working client or secret just to test this.
3. Set the public build-time `VITE_GOOGLE_WEB_SIGN_IN_CLIENT_ID` in the isolated app only. No Google client secret belongs in the browser. No change is active when this variable is absent.
4. Try a returning Google user on Chrome Android and desktop with an existing test-workspace membership; verify exact identity, organization and role. Repeat in a new browser with an invited account and verify that selecting the wrong account grants no access. Confirm a mobile browser that cannot complete the Google prompt can still use existing email sign-in/recovery. Capture the Google screen without account identifiers: look for the Enerlectra origin instead of the Supabase callback host. Verify consent and account chooser separately rather than promising a logo in every prompt.
5. Only after confirming the above, apply matching production configuration and verify the deployed screen. Rollback: remove the public flag and redeploy; the old redirect is not removed. Do not combine this rollout with Gmail-consent or CAPTCHA changes.

Primary references:
- https://supabase.com/docs/guides/auth/social-sign-in/auth-google
- https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
- https://developers.google.com/identity/verification/authentication-verification

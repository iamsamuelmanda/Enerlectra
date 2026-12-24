# Connected-tool readiness

A stored ACTIVE row represents a lifecycle state, not completed provider authorization. Google Workspace and WhatsApp Business setup rows start with PENDING_AUTH. Existing OAuth rows without stored credentials or without credential-presence data are not a usable workspace capability even if a historical sync status says otherwise. The admin response returns an authorization-required flag, never the credential used to derive it.

The Home count measures available tools; incomplete setups remain visible with a next step. The Gmail reader offers a route back to Connected tools rather than attempting an unauthorized sync. Already authorized WhatsApp users can still open received history during a pending or degraded import. Existing permissions, connector scopes, Lenco setup restrictions, and provider write boundaries are unchanged. No database migration is required.

Release check: in the sample-only workspace, verify incomplete Google displays Finish sign-in, the Gmail reader has no Sync action, and incomplete WhatsApp is not Ready. Use a separately authorized test account to verify the healthy path; this change does not prove external intake or Ellie approvals end to end.

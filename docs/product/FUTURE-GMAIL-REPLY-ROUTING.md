# Route future replies without guessing a case

1. An authorised person first links an exact Gmail message to a Support case, using the canonical evidence receipt introduced to Messages in !377.
2. The current owner explicitly chooses **Route future replies to this case**. This is separate consent; earlier attachments do not enrol a thread.
3. A later, recent inbound event from the same Gmail account, provider thread and verified contact creates one routing cue for the consenting case owner. A replay, backfill, mismatched or unverified source, paused connection, closure, access revocation or owner change cannot produce an actionable cue. Only the current authorised original owner can read delivered cues.
4. **Stop routing future replies** revokes that binding. An authorised admin can revoke through the existing scoped surface when needed. There is no automatic case transfer or attachment after reassignment.

The cue is a link for the owner to review, not an approval, customer notification, case update, payment confirmation or a new Evidence receipt. WhatsApp conversations do not establish case scope merely because they share a number. SMS, spreadsheets and unrecognised sources do not enter this Gmail rule.

Release order: !377 and migration 230 first. Verify migration 231 in isolated Peekaboo before Canonical. The SQL proof uses disposable PostgreSQL, not provider credentials. A full acceptance test still needs an authorised sample mailbox producing a new, correctly scoped inbound event through the actual sync worker and owner-only inbox readback.

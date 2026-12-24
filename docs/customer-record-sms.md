# Customer record SMS (Africa’s Talking)

Staff open Customers → find a customer → Text messages. The destination comes
from the customer record, not the compose request. A business uses its own
Africa’s Talking account and reply-capable dedicated shortcode, not an
Enerlectra-wide sender. Sandbox and live threads are separate.

## Sandbox acceptance

1. Use an isolated Enerlectra workspace and provider Sandbox App, with synthetic
   customer records only. Create a sandbox SMS shortcode in Africa’s Talking.
2. In Enerlectra Settings → Connections → Africa’s Talking SMS, save the sandbox
   key and shortcode. Generate the incoming SMS address and add it to the
   shortcode’s incoming SMS callback at Africa’s Talking. This private HTTPS
   address contains a credential. Do not copy it into tickets, chat or logs.
   Regenerating it revokes the old address.
3. Open the simulator on the same Zambian test number recorded in Enerlectra.
   From the customer record send one test SMS and confirm receipt in the
   simulator. Reply from the simulator. The reply should appear in the same
   customer record on the next poll, within about 15 seconds in a visible tab.
   Confirm that a second authorized staff account sees it and a different
   workspace does not. Check receipt status separately from API acceptance.
4. Deliberately repeat the inbound delivery and reload the browser. There should
   still be one reply and one outbound attempt. Do not send to a live handset.

Incoming SMS is attached only to an established SMS conversation whose
business connection, dedicated shortcode and unique current customer number
agree. Unknown, stale or ambiguous senders are not silently assigned to a
record. Shared shortcode keyword routing is not supported. Staff must
investigate an unconfirmed send before trying again. There is no automatic
resend. Live STOP applies to SMS for that customer in that organisation; a
sandbox STOP does not change real communication preferences.

## Release controls

This work depends on MR !421 (including migration 244); apply migration 245
after it in an isolated test environment first. Live direct sends require the
separate server switch `CUSTOMER_DIRECT_SMS_LIVE_ENABLED=true` plus explicit
recipient allow-listing; neither is needed for sandbox verification. Do not
turn live on until the provider round trip is proven, operator provisioning is
confirmed, and callback URL secrets are masked at every proxy/logging layer.
No shortcode registration, billing, marketing, calls or bulk sends are handled
here. Phone calls from the customer record use the device’s dialler.

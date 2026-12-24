# Customer messaging: SMS and WhatsApp notices

Collections and warranty screens can now send three notices to a customer:

| Notice | Where staff send it | Permission needed |
| --- | --- | --- |
| Payment reminder | Collections, on an open or part-paid obligation | `communication.send` plus `organization.manage` |
| Warranty claim update | Warranty claims, after a decision | `communication.send` plus `customer.read` |
| Warranty cover ending | Warranty coverage, on records that need review | `communication.send`, `customer.read` and `asset.read` |

The server always writes the text from the record. Staff choose the channel and press Send; they cannot type free text into these notices.

## Safety checks on every send

1. The organisation has the COLLECTIONS or WARRANTY capability and the user has the permissions above.
2. The customer has not opted out of that channel (`customer_message_opt_outs`, migration 244).
3. It is between 07:00 and 20:00 in Lusaka.
4. If `CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS` is set on the server (comma-separated E.164 numbers), only those numbers can receive messages. Set it while testing.
5. An idempotency key stops double sends when someone presses Send twice.

Every attempt is recorded in the communication history as QUEUED, then SENT, FAILED or UNKNOWN. When the provider's answer is lost, the send is marked UNKNOWN and not retried automatically.

## SMS through Africa's Talking

Each organisation brings its own Africa's Talking account (MTN, Airtel and Zamtel in Zambia are all reached through it).

1. Open an account at africastalking.com and create an app for Zambia.
2. Request a sender ID (for example the company name). Zambia asks for a request letter on company letterhead; approval through the networks and ZICTA takes about one to two weeks. Until it is approved, messages go out from a shared short code.
3. In Enerlectra, open Settings › Connections › Africa's Talking SMS and press Connect. Copy the delivery report URL shown once, and paste it into Africa's Talking under SMS › Callback URLs › Delivery reports.
4. Enter the username, API key and sender ID in the credentials form. Choose "Sandbox" first: sandbox messages appear only in the Africa's Talking simulator and never reach a real phone.
5. Live SMS defaults off. A separately approved live test needs the live account, approved sender ID, an explicit server flag and a nonempty number allow-list. Keep production off until the isolated sandbox and delivery report are verified.

The API key is stored encrypted (AES-256-GCM). Never paste it into chat or email.

## WhatsApp through Meta (outbound disabled pending consent verification)

Inside the 24-hour customer service window (the customer messaged first), the notice goes as normal text. Outside it, Meta only allows approved templates. Without an approved template mapped in Settings, the WhatsApp option shows "Template needed" and SMS is offered instead.

### Steps that only the account owner can do

1. Business verification of the Meta business portfolio.
2. Complete the Meta app's basic settings: icon, privacy policy URL and category.
3. Record two screencasts: one sending and receiving a message in Enerlectra, one creating a template.
4. Submit App Review for Advanced access to `whatsapp_business_messaging` and `whatsapp_business_management`.
5. Each client adds a payment method on their WhatsApp Business account, because Meta charges per template message.

### Templates to submit (category: Utility, language: English)

`enerlectra_payment_reminder`

> Hello {{1}}, this is {{2}}. Your payment of {{3}} for {{4}} is due on {{5}}. If you have already paid, thank you and please ignore this message.

Sample values: Mwila, Sunrise Solar, ZMW 450.00, Solar home system instalment, 20 Dec 2026.

`enerlectra_warranty_claim_update`

> Hello {{1}}, this is {{2}}. Your warranty claim "{{3}}" {{4}}. We will contact you if we need anything else.

Sample values: Mwila, Sunrise Solar, Inverter not charging, has been approved.

`enerlectra_warranty_end_date`

> Hello {{1}}, this is {{2}}. The {{3}} warranty on your {{4}} ends on {{5}}. If you think this date is wrong or have a question about your warranty, reply to this message.

Sample values: Mwila, Sunrise Solar, manufacturer, 5 kW inverter, 31 Jan 2027.

After approval, enter the template names and language in Settings › Connections › WhatsApp Business › Notice templates, if they differ from the names above.

## Not built yet

- Replies by SMS, including a STOP keyword. Opt-outs are recorded by staff from the customer screen for now.
- Automatic or scheduled reminders. Every notice is sent by a person.

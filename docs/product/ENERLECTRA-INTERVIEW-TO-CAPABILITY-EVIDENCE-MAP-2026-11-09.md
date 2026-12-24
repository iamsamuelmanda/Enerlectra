# Enerlectra Interview-to-Capability Evidence Map

**Date:** 9 November 2026. **Source:** IGNITE Design Lab Progress Workbook, B2B log p.3, WTP p.6, iteration log p.7 and phase checklist p.9.

## Evidence boundary

The workbook records six energy-business interviews and two private boarding-house interviews. The boarding-house conversations concern student electricity contributions, fairness, collections and trust; they are not evidence for the energy-business ICP. The phase checklist says two further B2B interviews were still needed against a target of ten. These are founder-recorded interview syntheses, not independently verified operational telemetry. Pain strength is the founder's assessment. Quantities, costs and frequency require further validation.

## 1. Business-by-business evidence

| Business | Context and recorded evidence | Existing tools/workarounds | Capability implications | Gaps / confidence |
|---|---|---|---|---|
| Goodlife Group Zambia | Diversified group with a power plant and planned hostel development. Oil production had not resumed due to a power constraint during load shedding. The contact was expected to connect the founder to the power-plant operations contact. | Not sufficiently recorded. | Possible energy-asset operations and continuity context. | Incomplete discovery; do not infer a validated IPP workflow. Confirm current operations, impact, costs, decision-maker and relevance. |
| DS Solar Zambia, Kabwe | Recurring post-installation battery failures, overloads and system faults. Diagnosis involves WhatsApp, video calls and physical site visits. One-year warranty support is manual. Interviewee wanted less manual fault-finding and better installer/customer automation. | WhatsApp, video calls, site visits, direct installer-customer communication; cash and mobile money for transactions. | Customer/service history; installation/equipment and warranty context; interaction capture; service work assignment; technician evidence; remote triage and verified resolution. | Strong founder-rated pain. Quantify support volume, resolution time/cost, repeat faults, site-visit cost and warranty economics. Validate access to monitoring data. |
| Renwasol, Kabwe | PAYGo chain: customer payment → Primenet → PayGo token generation → delivery → electricity access. Shutdowns, invalid tokens, synchronisation and vendor communication failures can leave customers without electricity after payment. Workbook records roughly monthly Primenet shutdowns, a severe March event, some customers waiting weeks or a month for codes, no dedicated call centre, support overload, weekend gaps, poor balance/history visibility and manual payment verification. | Primenet, PayGo, USSD, office/walk-in support, phone, manual code generation/customer communication and email vendor escalation. | Customer/account identity; payment and reconciliation visibility; meter/token events; provider hand-offs; investigation/service work; customer visibility; support assignment; outage context and verified restoration. | Very strong founder-rated pain. Quantify affected customers, failure rate, time-to-token, backlog, churn, revenue leakage and provider/API access. Integrate existing systems rather than presume replacement. |
| Solar Move Africa, Kitwe | Technical monitoring exists, but inventory, instalment tracking, payment reminders and collections are manual or spreadsheet-based. Seasonal revenue makes monthly subscriptions less attractive. Co-founder indicated K200–K300 willingness-to-pay range conditional on automating inventory and instalment tracking, preferring quarterly billing. | Existing monitoring, Excel inventory/payment tracking and manual follow-ups. | Inventory; customer balances/payment facts; collection follow-up work; reminders; reconciliation; links between customer, installed assets and payments. | Very strong founder-rated pain. WTP is conditional and stated, not revealed: no payment or pilot commitment recorded. Validate quarterly pricing, workflow, buyer authority and pilot interest. |
| MK Energy Solutions, Lusaka | WhatsApp, email, phone, bank transfers, cash, Excel and separate monitoring. Monitoring covers battery/energy performance, not customer/payment/inventory/maintenance/support/exchanges. Inventory is reconciled monthly in Excel and by physical counts. Returns/exchanges lack structured product history. Respondent did not own pricing; WTP questions were difficult and deferred to owner/boss. | WhatsApp, email, calls, bank transfer, cash, Excel, physical counts and monitoring system. | Customer/product history; stock movements/reconciliation; returns/exchanges; service history; payment records; configurable work and approvals. | Very strong founder-rated pain. Pricing evidence inconclusive. Speak with economic buyer; validate return volumes, stock variance, workflow ownership and pilot interest. |
| Switch ACDC, Lusaka | Enquiries, installations and after-sales support rely on calls, WhatsApp and manual records. Follow-ups take time because customer, job, payment and system status are scattered. | Phone, WhatsApp, basic spreadsheets and monitoring tools. | Enquiry/customer relationship; quotation and installation follow-through; job/customer context; payment links; after-sales work; interaction history. | Strong founder-rated pain. Deeper validation needed with operations lead/buyer; quantify missed follow-ups, job delays and support volumes. |

## 2. Cross-interview patterns

**Existing tools solve local problems, not the whole operating picture.** Renwasol has Primenet/PayGo/USSD but fragmented payment-to-token support. Solar Move has technical monitoring but manual inventory/collections. MK Energy has monitoring but not customer, payment, stock, support or returns workflows. DS Solar and Switch ACDC rely on messaging, calls, spreadsheets and site visits.

**Communication is operational data.** WhatsApp, calls, email, video calls, walk-ins and vendor escalations carry requests, troubleshooting, promises, evidence and hand-offs.

**Money, service and resources intersect.** Payment is connected to token delivery at Renwasol; instalments to collection follow-up at Solar Move; stock and returns to customer/product history at MK Energy.

**After-sales work continues beyond installation.** DS Solar and Switch ACDC describe ongoing customer support and follow-up after delivery.

## 3. Capability evidence matrix

| Capability | Evidence status | Supported by workbook | Not yet established |
|---|---|---|---|
| Customer relationships / interactions | Repeated | Communication and support span WhatsApp, calls, email, walk-ins and manual records. | Full CRM pipeline, segmentation and marketing automation. |
| Money / collections | Strong, segment-specific | Renwasol manual payment verification and payment-to-token failure; Solar Move instalments/reminders/collections; MK cash/bank records. | Full accounting, invoicing, payroll or general-ledger replacement. |
| Inventory / resources | Strong in selected businesses | Solar Move inventory in Excel; MK monthly reconciliation, physical counts and returns/exchanges gap. | Universal warehouse/procurement suite. |
| Maintenance / service | Strong | DS Solar faults/warranty support; Switch after-sales; Renwasol token/service resolution. | Predictive maintenance without accessible telemetry and validated economics. |
| Projects / delivery | Partial | Installation and customer follow-through at DS Solar and Switch. | Full EPC project/contractor/procurement suite. |
| People / accountability | Indirect but recurring | Support overload, manual hand-offs, vendor escalation and installer/customer coordination. | HR, rostering, payroll or performance-management suite. |
| Organisational intelligence | Product hypothesis grounded in patterns | Repeated faults, token failures, manual follow-ups and searching across tools. | Predictive insight/autonomous decision quality as a proven customer request. |

## 4. Discovery gaps

1. Quantify operational baseline: volume, time, delays, backlog, rework, failed transactions, support cost and churn.
2. Confirm economic buyer and purchasing authority, particularly at MK Energy.
3. Validate integration access, APIs, exports, webhooks, credentials, data ownership and provider restrictions.
4. Map who receives, assigns, performs, approves and verifies work.
5. Validate identity matching across phone numbers, meter IDs, serial numbers and transaction references.
6. Validate channel preference by role and connectivity; do not assume chat is universal.
7. Separate stated interest from revealed demand. No workbook entry establishes a paid pilot or signed commitment for these businesses.
8. Select the first design partner based on urgency, data access, economic value and willingness to pilot.

## 5. Pilot workflow candidates (proposals, not commitments)

- Renwasol: trace a customer payment through token generation/delivery, expose exceptions and accountable escalation, verify restored access.
- Solar Move Africa: connect customer instalment balance, payment evidence and scheduled collection follow-up; close on reconciled evidence.
- DS Solar: capture a fault interaction, link equipment/warranty context, assign diagnosis work, attach technician evidence and verify resolution.
- MK Energy: track product return/exchange from customer interaction through stock movement and resolution, subject to owner validation.
- Switch ACDC: track enquiry or installation follow-up across communication, job status and after-sales support.

**Decision:** discovery supports a connective operating layer, not a replacement suite or a single prescribed solar workflow. Prove one end-to-end workflow with a design partner before expanding capability breadth.

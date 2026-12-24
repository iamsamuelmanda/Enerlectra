# Workspace record discovery
Search finds accessible records, Home shows what needs attention, and the record owns its history. Ellie uses the same lookup as Search rather than constructing a link from conversational text.

| Try this | Expected |
| --- | --- |
| Find a customer by name, email, phone, or external reference | The exact customer record opens. |
| Find an older site by address or equipment by full serial | Search is filtered server-side before the result limit. The exact Site or Equipment view opens. |
| Find a payment check by transaction or settlement reference | The authorised reconciliation record opens. Its recorded case status is not newly verified settlement or device activation. |
| Open Search without typing, or ask Ellie for recent activity | Recent native record changes, with exact links and no raw audit payloads. This is not an exhaustive audit log. |
| Switch workspaces or revoke the required read access | Search and Ellie should not return the now-inaccessible record. |
| An authorised source is temporarily unavailable | Show incomplete coverage and allow recovery; do not claim no record exists. |

Recent activity is drawn from native capability operation events and excludes inaccessible and deleted records. Search does not read provider messages, call payment networks, write operational records, or change permissions. An exact link must still enforce the same signed-in read rules at its destination.

Before production, verify these scenarios against a sample-only signed-in workspace, on narrow and wide viewports, and compare Search and Ellie for the same payment or serial. Include older records and identical references in a second workspace. No production test writes or real payments.

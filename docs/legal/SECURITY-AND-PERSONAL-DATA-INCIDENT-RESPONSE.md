# Security and Personal-Data Incident Response Standard

**Status:** Internal implementation standard. Owner: [assign security lead]. Review at least annually and after a material incident.

## 1. Objective and scope

This procedure covers suspected or confirmed compromise of Enerlectra systems, accounts, infrastructure, source code, secrets, customer workspaces or personal data. It applies to staff, contractors and service providers with access to Enerlectra environments.

## 2. Severity and escalation

Classify an event immediately:
- **SEV-1:** confirmed cross-tenant exposure, privileged credential compromise, material personal-data exfiltration, destructive production compromise or sustained critical service compromise.
- **SEV-2:** suspected personal-data breach, unauthorised access to a customer workspace, exploit affecting a sensitive endpoint or material integrity loss.
- **SEV-3:** contained security weakness or limited account compromise without evidence of data exposure.
- **SEV-4:** low-risk policy violation or security observation.

Any credible indication of personal-data compromise must be escalated to the incident lead and privacy/DPO function immediately. Do not wait for certainty before escalation.

## 3. First response

1. Open an incident record with a unique identifier, timestamps in UTC, reporter, affected systems and initial severity.
2. Preserve logs, alerts, relevant requests, deployment metadata and evidence. Record chain of custody.
3. Contain the threat: revoke compromised sessions/tokens, rotate affected credentials, isolate workloads, disable vulnerable integrations or block malicious traffic as appropriate.
4. Avoid destructive cleanup before evidence is preserved.
5. Identify affected tenants, data categories, individuals, time window, access method and whether confidentiality, integrity or availability was affected.
6. Notify the incident lead, privacy/DPO lead, engineering owner and executive decision-maker.

## 4. Statutory notification clock

Under section 49 of Zambia’s Data Protection Act, 2021, a data controller must notify the Data Protection Commissioner within 24 hours of a security breach affecting personal data. A processor must notify the controller as soon as practicable. The controller/processor must also notify affected data subjects as soon as practicable where required by the Act.

Therefore:
- Start the 24-hour clock at the earliest reasonable point at which the controller becomes aware of a personal-data security breach.
- Enerlectra acting as processor must alert the affected Customer/controller as soon as practicable, with an initial notification even if the investigation is incomplete.
- Enerlectra acting as controller must own its own statutory notification.
- The privacy/DPO lead and Zambian counsel determine the required regulator and data-subject notices; engineering must not delay notification while waiting for a complete root-cause report.
- Maintain a timeline of awareness, assessment, decisions, notices and updates.

## 5. Communication

Use approved incident channels. Do not disclose affected customer identities or personal data in public status pages, ordinary chat channels or unapproved ticketing systems. Customer notices should describe known facts, affected services/data, containment, recommended customer actions, contact point and update cadence. Clearly distinguish confirmed facts from estimates.

## 6. Recovery and verification

Before restoring service:
- remove the root cause or apply a verified mitigation;
- rotate credentials and invalidate compromised sessions;
- confirm tenant boundaries and permissions;
- run regression/security tests relevant to the incident;
- validate backup integrity and recovery point;
- monitor for recurrence;
- obtain incident-lead approval and record evidence.

## 7. Post-incident review

Within a reasonable period after containment, produce a blameless report covering timeline, root cause, blast radius, detection gaps, control failures, notifications, remediation owners and due dates. Track corrective actions to verified closure.

## 8. Minimum readiness requirements

Before production launch, Enerlectra must assign named incident and privacy owners, maintain a 24/7 escalation route appropriate to its service commitments, test the process, maintain a current asset/subprocessor register, and confirm that logging can identify tenant, actor, action, timestamp and affected record without exposing secrets.

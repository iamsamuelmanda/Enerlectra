# Enerlectra Legal, Privacy and Security Readiness Register

**Purpose:** Release-gate register. A document being drafted is not proof of compliance. Every item requires an owner, evidence and review date.

| Control | Required evidence | Status |
|---|---|---|
| Identify contracting provider | PACRA/legal entity name, registration number, registered address, tax details and authorised signatory | BLOCKED — details to confirm |
| DPC controller/processor registration | DPC certificates and scope for each role under sections 19–21 | BLOCKED — verify entity and processing roles |
| Data Protection Officer | Appointment, role, contact route, independence/resources and DPC-guideline alignment | BLOCKED — appoint/confirm |
| Processing inventory | Data map by feature, purpose, data category, subject, system, role, retention and lawful basis | IN PROGRESS — technical inventory required |
| Controller/processor role map | Document Enerlectra's controller activities and processor activities for each Customer | IN PROGRESS |
| Privacy notice | Approved Privacy Policy aligned to actual flows and DPC requirements | DRAFT — counsel review required |
| Terms of Use | Approved provider identity, commercial terms, liability, suspension, termination and dispute terms | DRAFT — counsel review required |
| Terms acceptance evidence | Versioned acceptance event, actor, organisation, timestamp and IP/device metadata minimised to what is necessary | NOT IMPLEMENTED — do not activate until terms are approved |
| Customer DPA | Signed DPA and processing schedule for each Customer deployment | DRAFT — not yet executed |
| Subprocessor register | Verified provider, service, data, location, contractual terms and last-review date | BLOCKED — inventory production integrations |
| Cross-border transfer assessment | Transfer map and any required DPC authorisation/safeguards before transfer | BLOCKED — hosting and AI locations to verify |
| Retention schedule | Defined retention per data class, deletion workflow, backup expiry and legal holds | BLOCKED — technical implementation to verify |
| Data-subject rights workflow | Identity verification, intake, routing, response tracking and controller assistance | NOT IMPLEMENTED / NOT VERIFIED |
| Breach response | Named owners, 24-hour controller notification workflow, processor-to-controller escalation, tabletop test | DRAFT — assign owners and test |
| Tenant isolation | RLS, API tenant context, authorization tests, cross-tenant negative tests | VERIFY on production release |
| Access management | MFA availability, privileged account controls, offboarding, session revocation and least privilege | VERIFY |
| Password policy | New password and reset flows enforce 12+ characters with lowercase, uppercase, digit and symbol; provider-wide policy staged separately to avoid locking out existing weak-password accounts | IMPLEMENT IN APPLICATION — provider baseline unchanged |
| Leaked-password screening | Supabase Auth HaveIBeenPwned/Pwned Passwords check | BLOCKED — Free plan; requires Pro or above |
| Encryption and secrets | TLS, encryption-at-rest provider evidence, managed secrets, rotation and no secrets in logs | VERIFY |
| Secure development | Code review, dependency scanning, SAST/DAST as appropriate, SBOM, vulnerability triage and patch SLAs | PARTIAL — dependency audit exists; expand |
| Backups and resilience | Backup policy, restore tests, RPO/RTO and evidence | VERIFY |
| Cookies and analytics | Actual cookie/local-storage inventory, purpose, retention and consent behaviour | BLOCKED — inspect runtime |
| AI/automated processing | Model provider, data sent, location, retention/training settings, safeguards and human review | BLOCKED — provider configuration audit |
| Customer-facing claims | Verify all claims about security, uptime, certifications, AI, data location and features | REQUIRED before public launch |
| Independent legal/security review | Zambian counsel review and proportionate independent application-security assessment | NOT STARTED |

## Standards baseline

Use the following as engineering references, not as claims of certification:
- Zambia Data Protection Act, 2021 and Data Protection (General) Regulations, 2024.
- OWASP Application Security Verification Standard (ASVS) 5.0.0 for application-security requirements and verification.
- NIST Cybersecurity Framework 2.0 for Govern, Identify, Protect, Detect, Respond and Recover outcomes.
- NIST SP 800-61 Rev. 3 for integrating incident response into cybersecurity risk management.
- ISO/IEC 27001:2022 as the reference for an information security management system where Enerlectra chooses to pursue formal certification.

## Release rule

Do not represent Enerlectra as legally compliant, DPC-registered, ISO-certified, SOC 2-certified, penetration-tested or Zambia-hosted unless the relevant evidence exists and is current. A production launch involving personal data must be gated on legal-entity confirmation, applicable DPC registration/authorisation, a named privacy owner, signed customer processing terms, verified data locations and tested incident escalation.

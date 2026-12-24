# Repository Agent Guidance

## Enerlectra product design

For any task that creates, reviews, redesigns, modifies or implements an Enerlectra user interface, user journey, interaction, responsive layout or product workflow, first read and apply:

- [Enerlectra Design Skill — Apple WWDC26 Principles of Great Design](docs/product/ENERLECTRA-DESIGN-SKILL-APPLE-WWDC26.md)

This is the repository's normative product-design reference. Apply all eight principles—Purpose, Agency, Responsibility, Familiarity, Flexibility, Simplicity, Craft and Delight—to design decisions.

Minimum expectations:
- Start from the user's task and intended outcome.
- Consider phone, tablet/iPad and desktop before implementation.
- Preserve existing working behaviour unless a deliberate change is justified.
- Make every visible control perform its advertised action.
- Design applicable empty, loading, success, error, disabled and recovery states.
- Respect accessibility, privacy, organisation boundaries and authorization.
- Inspect rendered screens and test real workflows; source-level responsive checks are not device QA.
- Report implementation, automated verification, deployment and real-device verification as separate states. Never claim readiness without evidence.

When a design task is substantial, record the relevant principle decisions and acceptance evidence in the implementation plan or merge request. If this guidance conflicts with a more specific security or engineering requirement, satisfy the stricter requirement and document the trade-off.

## Engineering evidence

Report each capability against the exact state it has reached: identified, designed, implemented, integrated, controlled-tested (synthetic fixtures), authenticated (real provider/API), deployed, production-verified or customer-validated. A passing test, a registry entry, a merge request or a live deployment proves only its own state; do not promote one state into another without the corresponding evidence.

Before deleting a module, service or test, establish that its behaviour is genuinely absent elsewhere or superseded by a canonical implementation. The absence of importers is not proof: record the canonical replacement and the behaviour it now owns. When delegating review, supply the reviewer with the concrete diff or commit range, because review-only agents deliberately have no shell access and cannot run `git` themselves.

# Enerlectra Design Skill
## Apple WWDC26 — Principles of Great Design

**Document type:** Product design standard and reusable design skill  
**Applies to:** Every Enerlectra product surface, workflow, component and device form factor  
**Status:** Normative design guidance for new work and material redesigns  
**Primary source:** Apple WWDC26, Session 250, *Principles of great design*  
**Companion source:** Apple Human Interface Guidelines — Design principles

> **Purpose of this document:** Give every designer, engineer and AI agent working on Enerlectra a durable, actionable reference for making design decisions. This document translates Apple's design principles into Enerlectra-specific rules, implementation expectations and acceptance criteria. It is not a claim that Enerlectra should copy Apple's visual identity.

## 1. Source, scope and interpretation

Apple's WWDC26 session presents **eight** foundational design principles:

1. Purpose — Make something meaningful.
2. Agency — Let people do things their own way.
3. Responsibility — Act in people's best interest.
4. Familiarity — Build on what people know.
5. Flexibility — Adapt to diverse contexts and needs.
6. Simplicity — Be clear and direct.
7. Craft — Care about every detail.
8. Delight — Make it human.

These are eight principles, not fourteen. The session discusses them as a connected way of thinking, not a mechanical formula. Principles can create tensions; the designer must make a considered trade-off in the context of the user, task and consequences.

**Source-derived material** in this document is the eight-principle framework and the design reasoning described by Apple. **Enerlectra-specific requirements** are the operational translation: device matrices, workflow rules, security implications, quality gates and examples. Those are our product standards, not verbatim Apple requirements.

Primary references:

- [WWDC26 Session 250 — Principles of great design](https://developer.apple.com/videos/play/wwdc2026/250/)
- [Apple Human Interface Guidelines — Design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles)

Session chapter markers:

| Time | Principle |
|---|---|
| 01:08 | Purpose |
| 01:52 | Agency |
| 03:38 | Responsibility |
| 06:04 | Familiarity |
| 08:52 | Flexibility |
| 11:13 | Simplicity |
| 13:42 | Craft |
| 15:47 | Delight |

---

# Part I — The principles

## 2. Purpose — Make something meaningful

### Meaning

Purpose is the reason an experience exists. Design begins with people and the work they need to accomplish, not with screens, features or visual decoration. A product should address a meaningful problem and make the intended outcome easier to achieve.

The designer must understand:
- Who is the experience for?
- What are they trying to accomplish?
- What problem or friction prevents them?
- Why is this solution valuable?
- Which information and actions deserve priority?
- What should be omitted because it does not help?

Designing what not to build is part of designing the product. Features consume users' time, attention and trust.

### Enerlectra interpretation

Enerlectra is an operating platform for renewable-energy businesses. It must help organisations understand, coordinate and execute their work. It must not become a collection of attractive but disconnected dashboards, menus and integrations.

Examples:
- **Home:** communicate the organisation's operational position, exceptions, upcoming work and actions requiring attention. Metrics must have meaning and context.
- **Work:** help a person understand the task, responsibility, status, dependencies, evidence and next action.
- **Customers:** support the customer relationship and its connected work, interactions, assets and evidence, subject to access permissions.
- **Intake:** help capture, classify, review and route incoming information into useful operational records.
- **Settings:** let an authorised person configure and control real capabilities. A visible setting that cannot actually perform its promised function is not complete.
- **Ellie:** help users understand demonstrated organisational conditions and take appropriate action; do not generate activity for its own sake.

### Rules

1. Define the user and task before designing the screen.
2. State the intended outcome in plain language.
3. Make the primary task and its context easy to identify.
4. Give metrics a clear operational meaning, source and time context where relevant.
5. Remove redundant features and duplicated routes.
6. Do not add controls merely to make a screen look complete.
7. Treat a feature as incomplete until it delivers its promised outcome.

### Review questions

- What real user problem does this solve?
- What outcome should the user achieve?
- Does this reduce operational fragmentation?
- Is the most important information prominent?
- Is any element unnecessary?
- How will we prove that the feature works?

**Acceptance evidence:** A representative user can explain the feature's purpose, complete the intended task and understand the result.

## 3. Agency — Let people do things their own way

### Meaning

Agency means users retain appropriate control over their work. The product should enable rather than unnecessarily dictate. People should understand where they are, what they can do, what an action will cause and whether it succeeded.

Good design is forgiving. It anticipates mistakes and provides sensible recovery, undo or cancellation where possible. Confirmations are appropriate for consequential actions, not every minor interaction.

### Enerlectra interpretation

- A Work item should let an authorised user inspect details, update permitted fields, complete, defer or escalate without losing context.
- Users should be able to navigate directly to relevant work rather than being forced through redundant steps.
- Ellie should assist and explain. Recommendations must not silently become irreversible actions.
- Destructive actions must communicate their consequences and use proportionate confirmation or recovery.
- Forms must preserve entered data when a recoverable failure occurs.
- Users must receive honest feedback: never show success before the server confirms success.

### Rules

1. Preserve the user's context when navigating between related screens.
2. Avoid unnecessary forced sequences.
3. Make available actions and their consequences understandable.
4. Provide undo, restore or cancellation where feasible and appropriate.
5. Confirm consequential or destructive actions; do not over-confirm trivial ones.
6. Show honest loading, saving, success and failure states.
7. Prevent accidental duplicate submissions where relevant.
8. Do not silently discard user input.
9. Respect permissions while explaining unavailable actions safely.

### Review questions

- Is the user in control of the decision?
- Can they understand what will happen?
- Can they recover from an error?
- Are we interrupting them unnecessarily?
- Is context preserved?
- Is the system reporting the actual result?

**Acceptance evidence:** Users can complete ordinary tasks without being trapped, and foreseeable mistakes have proportionate recovery paths.

## 4. Responsibility — Act in people's best interest

### Meaning

Responsibility concerns the effects a product has on people. Privacy, transparency, safety and trust are design responsibilities from the beginning, not finishing touches.

The designer should minimise unnecessary data collection, explain permissions, anticipate misuse and consider people affected by the feature. AI adds specific risks: generated output can be inaccurate, overconfident or mistaken for verified fact. A feature should be constrained or omitted when its risks outweigh its value.

### Enerlectra interpretation

Enerlectra is multi-tenant and handles organisational, customer and operational information. Trust boundaries must be clear in both interface and implementation.

- **Organisation security:** users must only access organisations and records they are authorised to access. Hiding a button is not security; server-side authorization and data-layer isolation must enforce access.
- **Connections/BYOT:** explain which data a provider connection accesses, why it is needed, what functionality it enables and how to revoke it.
- **Evidence and documents:** protect private files; do not expose sensitive material through public buckets or uncontrolled URLs.
- **Ellie:** distinguish verified facts, observed events, user statements, inferences, recommendations and executed actions.
- **Automation:** require appropriate authorization, preview, confirmation and auditability for consequential actions.
- **Auditability:** important actions should have attributable records appropriate to their risk.

### Rules

1. Collect only data necessary for the stated purpose.
2. Explain permission requests before asking for approval.
3. Enforce authorization on the server and data layer, not only in the UI.
4. Make the active organisation and account context clear.
5. Protect sensitive customer and organisational evidence.
6. Prevent cross-tenant data exposure.
7. Label AI-generated inferences and recommendations accurately.
8. Never present an inference as a verified fact.
9. Apply safeguards to consequential automated actions.
10. Make connection revocation and access management understandable.
11. Consider misuse, failure and unintended consequences before release.
12. Do not expose sensitive details in permission-denied messages.

### Review questions

- What could go wrong, and who could be affected?
- Is the data necessary?
- Does the user understand what they are approving?
- Can another organisation access this information?
- Could an AI output be mistaken for fact?
- What happens when the system is wrong or unavailable?

**Acceptance evidence:** Privacy and authorization are enforced, data practices are understandable, AI claims are appropriately qualified and foreseeable risks have controls.

## 5. Familiarity — Build on what people know

### Meaning

People bring existing knowledge from the physical world and other software. Familiar metaphors, terminology and interaction conventions reduce learning effort. Consistency is central: things that look the same should generally work the same, and common actions should appear in predictable places.

Familiarity does not mean copying another product blindly. Use conventions that make sense for the task and avoid metaphors that mislead.

### Enerlectra interpretation

- Keep primary navigation stable and understandable.
- Use recognisable icons for common actions such as search, edit, delete, close and download.
- Make shared controls behave consistently across Home, Work, Customers, Intake and Settings.
- Keep status terms consistent. A status must not mean one thing in one module and something different elsewhere.
- Use familiar patterns for forms, menus, dialogs, document previews and notifications.
- Preserve recognisable interaction while adapting layout for mobile, tablet and desktop.

### Rules

1. Prefer established interaction patterns unless there is a clear reason not to.
2. Keep navigation and terminology consistent.
3. Similar controls should have similar behaviour.
4. Use familiar icons accurately; do not repurpose them ambiguously.
5. Keep common actions in predictable locations.
6. Give clear feedback after state changes.
7. Avoid unnecessary novelty and learning burden.
8. Maintain a shared component and interaction language.

### Review questions

- Can a new user predict what this control does?
- Does it behave like the same control elsewhere?
- Are labels and statuses consistent?
- Is the icon meaningful?
- Have we created a new pattern without a user benefit?

**Acceptance evidence:** Learning an interaction in one area helps users predict the same interaction elsewhere.

## 6. Flexibility — Adapt to diverse contexts and needs

### Meaning

People differ in device, environment, ability, language, experience and preferred way of working. A product should adapt to these circumstances. Flexibility is more than shrinking or stretching a layout: it includes suitable interaction models, accessibility and meaningful personalisation.

A phone, tablet and desktop have different strengths. They should offer a coherent product experience without being forced into identical layouts.

### Enerlectra interpretation

Enerlectra must deliberately support phone, tablet/iPad and desktop.

| Context | Typical strengths and tasks | Design implications |
|---|---|---|
| Phone | Field updates, customer lookup, notifications, approvals, photos, document capture, quick task completion | Touch-first controls, concise prioritised views, camera/file access, safe-area handling, mobile-friendly forms and navigation |
| Tablet/iPad | Reviewing records, managing work, inspecting evidence, approvals, working in the field or office | Adaptive navigation, comfortable touch targets, useful split views where appropriate, layouts that use the available space |
| Desktop | Detailed operations, administration, configuration, large tables, reports and multi-panel review | Full workspace navigation, keyboard and pointer efficiency, dense information with clear hierarchy, deliberate use of wide space |

Essential workflows must remain usable across supported devices. Device-specific presentation may differ when that improves the task, but the product must not arbitrarily hide essential capabilities on smaller screens.

Accessibility is part of flexibility:
- Keyboard navigation and visible focus.
- Screen-reader semantics and labels.
- Sufficient contrast.
- Text resizing and readable type.
- Touch target size and spacing.
- Reduced-motion support.
- Avoiding hover-only essential interactions.
- Clear focus order and error identification.
- Language and content that users can understand.

### Rules

1. Design and test phone, tablet and desktop deliberately.
2. Do not merely shrink desktop or stretch mobile.
3. Adapt navigation and interaction to the device and input method.
4. Keep essential tasks available across supported device classes.
5. Avoid horizontal overflow, clipped controls and overlapping content.
6. Support keyboard, touch and pointer input where relevant.
7. Support accessibility needs and platform preferences.
8. Handle orientation and viewport changes without losing work.
9. Preserve context when a user changes device or screen size where the application architecture supports it.
10. Test on real devices; responsive CSS tests alone are insufficient.

### Review questions

- How does the workflow work on a phone?
- How does it work on a tablet?
- How does it work on desktop?
- Can users complete the essential task on each?
- Are controls usable with touch, keyboard and pointer?
- Is content accessible and readable?
- Is any functionality hidden or lost without a sound reason?

**Acceptance evidence:** The intended workflow is completed successfully on each supported device class, with visual and accessibility checks recorded.

## 7. Simplicity — Be clear and direct

### Meaning

Simplicity is not the same as minimalism. Hiding every action can make an interface look clean while making it harder to use. Simplicity means removing friction and making purpose, hierarchy, information and actions clear.

Use concise language, strong visual hierarchy, understandable affordances and the right amount of information. Sometimes adding context makes an interface simpler because it enables an informed decision.

### Enerlectra interpretation

- Home should prioritise operationally important information instead of displaying every metric at once.
- Settings should be grouped by the user's mental model and task, not merely by backend subsystem.
- Ellie should state the finding, supporting evidence, uncertainty and next action clearly.
- Tables should emphasise the columns relevant to the current task while preserving access to detail.
- Important functions must remain discoverable; do not hide essential actions solely to reduce visual density.

### Rules

1. Use concise, ordinary language.
2. Establish hierarchy through order, spacing, contrast and placement.
3. Make important actions discoverable.
4. Remove redundant information and unnecessary steps.
5. Keep enough context for sound decisions.
6. Use progressive disclosure when it genuinely reduces cognitive load.
7. Make empty, loading, error and success states clear.
8. Avoid unexplained jargon and ambiguous labels.
9. Ensure each element earns its place.
10. Do not equate fewer visible controls with better usability.

### Review questions

- What matters most on this screen?
- Can the user understand it quickly?
- Have we hidden something essential?
- Is enough context present to make a decision?
- Can unnecessary steps or information be removed?

**Acceptance evidence:** Users can identify the important information and the next appropriate action without avoidable confusion.

## 8. Craft — Care about every detail

### Meaning

Craft is the quality and care evident in the finished experience. Visual alignment, typography, colour, iconography, animation, responsiveness, reliability, security and maintainability all contribute. A fragile or inconsistent interface undermines trust even if its core idea is valuable.

Craft is not only polish. A beautiful control that does not work is poor craft; a technically functional workflow that is confusing or visually broken is also poor craft.

### Enerlectra interpretation

Review quality across four dimensions:

**Visual**
- Typography, spacing, alignment, colour, contrast, iconography and responsive composition.

**Interaction**
- Buttons, forms, menus, dialogs, search, filters, tables, navigation, uploads, notifications and keyboard behaviour.

**Technical**
- Performance, API behaviour, state consistency, error recovery, security, reliability and offline/poor-network behaviour where applicable.

**Maintainability**
- Shared components, design tokens, reusable patterns, documented behaviour and regression tests.

### Interaction lifecycle

For each interactive control, define relevant states:
1. Default.
2. Hover (where applicable).
3. Focus.
4. Pressed/active.
5. Loading.
6. Success.
7. Error.
8. Disabled.
9. Recovery.

Not every control needs every state, but each applicable state must be designed and tested.

### Rules

1. Maintain consistent typography, spacing and component geometry.
2. Use colour intentionally and preserve contrast.
3. Align components and icons carefully.
4. Use motion only when it communicates state or improves continuity.
5. Prevent layout shifts and broken states during loading.
6. Make every visible control perform its advertised action.
7. Handle backend failures honestly and preserve recoverable input.
8. Test realistic devices, networks and data volumes.
9. Prefer shared components and tokens over inconsistent one-off implementations.
10. Regress existing workflows when shared components change.
11. Maintain the design as the product evolves.

### Review questions

- Does the interface feel reliable?
- Are details aligned and consistent?
- Does every control work?
- Are loading and error states robust?
- Does it perform on realistic devices and networks?
- Is it maintainable and testable?

**Acceptance evidence:** The feature is visually coherent, functionally reliable, performant enough for its context and maintainable.

## 9. Delight — Make it human

### Meaning

Delight is the emotional quality of an experience. It is not synonymous with decoration, confetti or animation. It begins by understanding how a user should feel: confident, calm, reassured, satisfied or excited.

Delight often emerges from the other principles being applied well. A product that respects time, gives control, communicates clearly and works reliably creates a positive emotional experience.

### Enerlectra interpretation

Enerlectra should create confidence that the organisation's work is visible and under control.

Examples:
- Home makes the operational situation understandable without overwhelming the owner.
- Completing work produces clear, satisfying confirmation.
- Connecting a provider explains what is now available.
- Ellie identifies an issue, shows the evidence and helps the user decide what to do.
- Returning to a record preserves context.
- An error explains how to recover rather than blaming the user.

### Rules

1. Decide what emotion the workflow should create.
2. Make successful interactions satisfying and clear.
3. Explain problems respectfully and constructively.
4. Use animation and visual effects only when they support the task.
5. Avoid decorative effects that delay or distract.
6. Make recovery understandable.
7. Reinforce confidence through consistency and reliability.
8. Treat the whole workflow, not a single flourish, as the experience.

### Review questions

- How should the user feel after this task?
- Does the experience create confidence?
- Is feedback satisfying and clear?
- Does the product feel considerate?
- Are effects helping or distracting?

**Acceptance evidence:** The workflow leaves users informed, supported and appropriately confident.

---

# Part II — Applying the principles as a design method

## 10. Required design sequence

Use this sequence for every new feature, material redesign or significant workflow change.

| Stage | Principle | Required decision |
|---|---|---|
| 1 | Purpose | Define user, task, problem, intended outcome and what is out of scope |
| 2 | Agency | Define user choices, control boundaries, undo and recovery |
| 3 | Responsibility | Identify data, permissions, risks, AI boundaries and safeguards |
| 4 | Familiarity | Reuse established terminology, navigation and interaction patterns |
| 5 | Flexibility | Specify phone, tablet, desktop, accessibility and input-method behaviour |
| 6 | Simplicity | Remove friction while preserving essential context and discoverability |
| 7 | Craft | Define visual system, component states, performance and maintainability |
| 8 | Delight | Define the desired emotional result and evaluate the complete experience |

This is an Enerlectra workflow derived from Apple's principles, not an official Apple sequence.

## 11. Feature design brief

Before implementation, write down:

- **User:** Who is performing the task?
- **Context:** Where, on what device and under what conditions?
- **Trigger:** What causes the user to enter this workflow?
- **Goal:** What are they trying to accomplish?
- **Current friction:** What makes it difficult today?
- **Desired outcome:** What does successful completion mean?
- **Information:** What must be visible and what is its source?
- **Actions:** What can the user do?
- **Permissions:** Who may view, change, approve or execute?
- **Failure modes:** What can go wrong and how does recovery work?
- **Device behaviour:** How does the workflow adapt to phone, tablet and desktop?
- **Accessibility:** What assistive technologies and input methods must work?
- **Evidence:** What tests and observations will demonstrate completion?

## 12. Cross-device design contract

Every major Enerlectra capability must be evaluated across these contexts.

| Capability | Phone | Tablet/iPad | Desktop |
|---|---|---|---|
| Navigation | Compact, touch-oriented | Adaptive, touch-friendly | Full workspace navigation |
| Home | Prioritised operational summary | Expanded overview | Detailed operational workspace |
| Ellie | Contextual assistance and quick actions | Evidence and recommendation review | Deep operational analysis and oversight |
| Work | Quick updates and task completion | Review and manage work | Detailed workflow management |
| Customers | Lookup and essential actions | Customer and relationship review | Full customer management |
| Intake | Capture, scan and upload | Review and organise | Detailed processing and management |
| Settings | Focused configuration | Adaptive settings | Full configuration workspace |
| Connections | Connect, inspect status, revoke | Manage and review | Detailed provider and sync management |
| Automation | Monitor and approve | Configure and review | Detailed automation design and oversight |

This table defines design intent, not implementation status. It must not be used to claim that every capability is already fully supported on every device.

### Cross-device minimum checks

- No unintended horizontal overflow.
- No clipped or overlapping content.
- No controls outside the usable viewport.
- No inaccessible menus or dialogs.
- No unusable tables or forms.
- Mobile keyboards must not obscure critical form actions.
- Safe areas and orientation changes must be handled.
- Essential actions must not depend on hover.
- Touch targets and spacing must be practical.
- Text must remain readable at supported sizes.
- User input must not be lost during responsive changes.
- Essential workflows must not be arbitrarily removed on smaller screens.

## 13. Standard state model

For each screen and interaction, consider the applicable states:

| State | Required behaviour |
|---|---|
| Empty | Explain why there is no content and what the user can do |
| Loading | Show that work is progressing without presenting false completion |
| Success | Confirm the operation only after authoritative success |
| Error | Explain what failed, what was preserved and how to recover |
| Disabled | Explain or make clear why an action is unavailable |
| Permission denied | Explain the access limitation without leaking protected information |
| Offline/degraded | Explain what remains possible, what is queued and what is not saved |
| Pending/synchronising | Distinguish queued work from completed work |

A state must reflect the actual backend and workflow condition. Do not simulate success to make an interface feel responsive.

## 14. Data and AI presentation standard

Operational information must not appear without sufficient context.

For important data, consider displaying:
- Meaning and unit.
- Source or origin.
- Last-updated time.
- Verification or confidence status where meaningful.
- Relevant limitations.
- Available action.
- Access restrictions.

Ellie must distinguish:

1. **Verified fact:** supported by an authoritative source or validated record.
2. **Observed event:** a recorded occurrence or system observation.
3. **User statement:** information supplied by a person, not independently verified.
4. **Inference:** a conclusion derived from available information.
5. **Recommendation:** a proposed next step.
6. **Executed action:** an operation confirmed as completed.

Never describe a recommendation as an executed action. Never promote an inference to a verified fact without evidence.

---

# Part III — Quality gates and evidence

## 15. Eight-principle review matrix

Every screen, workflow or feature must be reviewed against all eight principles.

| Principle | Pass condition | Evidence to collect |
|---|---|---|
| Purpose | Solves a defined user problem | User task and successful outcome |
| Agency | User retains appropriate control and recovery | Interaction tests, cancellation/undo and context preservation |
| Responsibility | Privacy, security and safety are addressed | Authorization tests, data handling and AI safeguards |
| Familiarity | Patterns and behaviour are understandable and consistent | Cross-screen consistency review |
| Flexibility | Adapts to supported devices and abilities | Real device and accessibility checks |
| Simplicity | Clear hierarchy and low unnecessary friction | Usability walkthrough and task completion |
| Craft | Visual, interaction and technical quality are reliable | Rendered inspection, functional and regression tests |
| Delight | Experience creates the intended positive feeling | End-to-end review and user feedback |

A serious failure in one principle cannot be concealed by a high score in another. Record exceptions and their rationale.

## 16. Functional verification checklist

For each workflow, verify:

- [ ] User can reach the workflow.
- [ ] Purpose and next action are understandable.
- [ ] User can complete the intended action.
- [ ] Correct backend operation occurs.
- [ ] UI reflects the authoritative result.
- [ ] Permissions are enforced server-side.
- [ ] Error and recovery paths work.
- [ ] User context and recoverable input are preserved.
- [ ] Loading and success states are truthful.
- [ ] Mobile workflow is verified.
- [ ] Tablet workflow is verified.
- [ ] Desktop workflow is verified.
- [ ] Keyboard and assistive-technology behaviour is checked where applicable.
- [ ] Existing related workflows have no regression.

## 17. Visual verification checklist

Inspect actual rendered screens, not only source code, CSS or snapshots of isolated components.

- [ ] Layout and responsive breakpoints.
- [ ] Spacing and alignment.
- [ ] Typography and readability.
- [ ] Colour and contrast.
- [ ] Icon consistency.
- [ ] Navigation and active states.
- [ ] Menus, dialogs and overlays.
- [ ] Tables, lists and forms.
- [ ] Empty, loading, error and success states.
- [ ] Focus and touch behaviour.
- [ ] Orientation and viewport changes.
- [ ] Real phone, tablet and desktop rendering.

A source-level responsive test proves only what it asserts. It does not prove real-device usability.

## 18. Completion and release evidence

Do not call a feature complete solely because code exists, a merge request is open, a pipeline passes, a deployment is live or a screenshot looks attractive.

Track these stages separately:

1. Designed.
2. Implemented.
3. Automated tests passed.
4. Authorization and security verified.
5. Integrated with the real backend.
6. Deployed to the intended environment.
7. Rendered appearance inspected.
8. Tested on relevant devices.
9. End-to-end user workflow verified.

Do not promote a feature to the next stage without evidence. Clearly report what is verified, what is not verified and what remains blocked.

---

# Part IV — How this skill must be used

## 19. Mandatory behaviour for design work

Whenever an AI agent, designer or engineer designs, reviews, modifies or implements an Enerlectra interface, they must:

1. Read and apply this document before making material design decisions.
2. Start with the user task and intended outcome.
3. Evaluate all eight principles, not just visual appearance.
4. Consider phone, tablet and desktop before implementation.
5. Preserve existing working functionality unless a deliberate change is justified.
6. Reuse the established design system and interaction patterns.
7. Make every visible control perform its advertised action.
8. Define applicable loading, empty, error, success, disabled and recovery states.
9. Consider privacy, tenant isolation, permissions and AI safety.
10. Inspect the actual rendered interface.
11. Test real workflows and relevant device classes.
12. Record evidence and unresolved gaps.
13. Never claim device readiness based only on responsive CSS or automated source checks.
14. Never claim production completion based only on a successful build or deployment.
15. Revisit the design when user needs, platform conventions or product capabilities change.

## 20. The short decision test

Before implementation:
- Why does this exist?
- Who is it helping?
- What are they trying to accomplish?

During design:
- Are users in control?
- Is the experience safe and trustworthy?
- Is it familiar?
- Does it adapt to their circumstances?
- Is it clear?

During implementation:
- Does every control work?
- Does the backend do the correct thing?
- Does it work across devices?
- Is the information accurate?
- Are errors recoverable?

During review:
- Does it feel finished?
- Can users recover from mistakes?
- Have we inspected the rendered experience?
- Have we tested the real workflow?
- Does it make the user's work easier?

## 21. Governing principle

The objective is not to make Enerlectra look like an Apple product. The objective is to apply Apple's design reasoning to Enerlectra's own users, operating environment, product identity and technical constraints.

Enerlectra must be purposeful, give people control, protect them, feel familiar, adapt to their circumstances, remain clear, demonstrate craftsmanship and create confidence.

**Final test: Does this experience make the user's real work easier, safer, clearer and more effective? If not, the design is not finished.**

---

## Source and attribution

This document is an operational design standard derived from Apple's public WWDC26 session and Human Interface Guidelines. The eight principle names and their core intent are attributed to Apple. The Enerlectra examples, implementation rules, device matrix, checklists and release gates are product-specific interpretations created for this repository.

- Apple Developer, [WWDC26 Session 250 — Principles of great design](https://developer.apple.com/videos/play/wwdc2026/250/)
- Apple Developer, [Human Interface Guidelines — Design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles)

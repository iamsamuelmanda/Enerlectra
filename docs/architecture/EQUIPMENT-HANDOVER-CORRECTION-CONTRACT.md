# Equipment acceptance links and corrections

Commissioning owns the association between an existing equipment identity and an independently accepted commissioning run. The run retains any installation-order handover relationship. Equipment owns its identity, current site and operating status. An acceptance link does not infer a device operation, change equipment status or invent an installation date.

## Records and authority

`asset_commissioning_records` preserves the original association, acceptance identifier, recording actor and time. `asset_commissioning_corrections` appends WITHDRAW and RESTORE decisions, reasons, actors, times and increasing per-record revisions. Neither history is overwritten or deleted through the application.

Recording a correction requires active organisation membership and the existing `organization.manage`, `asset.write` and `work.execute` permissions, plus enabled Commissioning. The server derives organisation and actor from verified context. The service-only database operation rechecks that actor's current authority. Browser roles cannot directly write either table or call the privileged operation.

Viewing the association and correction history requires Commissioning/site and equipment read access. Another organisation cannot read or correct the record. Shared equipment service history marks a withdrawn link as `LINK_WITHDRAWN`; it must not imply that the equipment remains covered by that acceptance. The underlying commissioning run and its acceptance are preserved.

## Transaction and retry contract

The caller supplies the intended action, a 10–2000 character reason, the last observed revision and a new request UUID. The transaction locks the run, equipment and original association in that order, consistent with initial association creation.

The initial link is active at revision zero. Each correction advances the revision by one. WITHDRAW requires an active link; RESTORE requires a withdrawn link. Restoration also verifies the independently accepted run, the same current equipment site and that the equipment is not retired. Historical links can be withdrawn after equipment retirement, but cannot then be restored.

A stale expected revision fails without adding history. Two concurrent reviews of the same revision cannot both succeed. A repeated request UUID with the same record, action, trimmed reason and expected revision returns the original correction. Reusing the UUID for a different request fails. A late replay of an older correction does not undo subsequent decisions; callers reload the current record after a replay.

Initial equipment-link creation cannot silently reactivate a withdrawn association. Restoration must use the explicit correction workflow and retain its reason.

## User recovery and presentation

Managers select Correct equipment link or Restore equipment link within accepted-run details. The form explains that the original record and acceptance evidence are retained. The explanation and request identity survive a failed save. Editing the explanation creates a new request identity.

A concurrent edit requires reloading and reviewing the current status/reason. The draft explanation remains available. If the intended action still applies, Use latest record rebases the draft explicitly; no correction is automatically resubmitted. If the current status already reflects the requested change, users review history before closing the form. An unknown save outcome must not be described as definitely unsaved.

Correction history is paginated and includes reason, actor display name and time. Lists fetch only the latest correction per association. Current state is derived from that history, avoiding a separately maintained status field that could drift.

The existing profile/detail design and shared styles remain in use. Purpose is correcting a real recording error; agency is explicit correction and recovery; responsibility is preserved evidence and permissions; familiarity is the existing detail/form pattern; flexibility is the same working form across browser widths; simplicity is a reason and one action; craft includes honest save/conflict states; clarity of the recorded result supplies the intended reassurance. Isolated browser checks do not establish physical-device or provider acceptance.

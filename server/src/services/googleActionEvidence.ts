import { createHash } from 'node:crypto';

// Stable proof of the same Google identity across consent additions, without
// storing a raw Google subject or any email/event content in the audit log.
export function googleSubjectEvidence(configuration: any): string | null {
  const subject = configuration?.provider_identity?.subject;
  return typeof subject === 'string' && subject.length
    ? createHash('sha256').update('google-action-evidence:v1:' + subject).digest('hex')
    : null;
}

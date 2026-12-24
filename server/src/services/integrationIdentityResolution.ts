export type CanonicalEntityType = 'CUSTOMER' | 'SITE' | 'ASSET' | 'INSTALLATION' | 'TRANSACTION' | 'ACTIVITY';

export type CustomerIdentityInput = { email?: string | null; phoneE164?: string | null };
export type CustomerIdentityCandidate = { id: string; email?: string | null; phone?: string | null };
export type CustomerIdentityMatch = {
  candidate: CustomerIdentityCandidate;
  confidence: number;
  method: 'VERIFIED_EMAIL' | 'VERIFIED_PHONE' | 'COMPOSITE';
  evidence: { emailExact: boolean; phoneExact: boolean };
};

export function normalizeIdentityEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null;
  return normalized;
}

/** Only compare globally qualified E.164 numbers; never guess a country code. */
export function normalizeIdentityPhone(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const compact = value.trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

/** Candidate scoring only. It never merges records or confirms a link. */
export function scoreCustomerIdentityCandidates(input: CustomerIdentityInput, candidates: CustomerIdentityCandidate[]): CustomerIdentityMatch[] {
  const email = normalizeIdentityEmail(input.email);
  const phone = normalizeIdentityPhone(input.phoneE164);
  if (!email && !phone) return [];
  const byId = new Map<string, CustomerIdentityMatch>();
  for (const candidate of candidates) {
    const emailExact = !!email && normalizeIdentityEmail(candidate.email) === email;
    const phoneExact = !!phone && normalizeIdentityPhone(candidate.phone) === phone;
    if (!emailExact && !phoneExact) continue;
    const method = emailExact && phoneExact ? 'COMPOSITE' : emailExact ? 'VERIFIED_EMAIL' : 'VERIFIED_PHONE';
    const confidence = emailExact && phoneExact ? 0.995 : emailExact ? 0.99 : 0.985;
    byId.set(candidate.id, { candidate, confidence, method, evidence: { emailExact, phoneExact } });
  }
  return [...byId.values()].sort((a, b) => b.confidence - a.confidence || a.candidate.id.localeCompare(b.candidate.id));
}

export function classifyCustomerIdentityMatches(matches: CustomerIdentityMatch[]) {
  if (matches.length === 0) return { outcome: 'UNMATCHED' as const, match: null };
  if (matches.length > 1) return { outcome: 'AMBIGUOUS' as const, match: null };
  return { outcome: 'PROPOSED' as const, match: matches[0] };
}

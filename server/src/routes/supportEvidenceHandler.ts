import type { Request, Response } from 'express';
import type { TenantContext } from '../platform/tenant/context.js';
import { TenantContextError } from '../platform/tenant/resolver.js';

type Result = { caseId: string; evidenceLinkId: string; duplicate: boolean };

export function createSupportEvidenceRequestHandler(deps: {
  enabled: () => boolean;
  resolve: (req: Request) => Promise<TenantContext>;
  attach: (req: Request, context: TenantContext, caseId: string, evidence: unknown) => Promise<Result>;
}) {
  return async (req: Request, res: Response) => {
    if (!deps.enabled()) return res.status(404).json({ code: 'SUPPORT_EVIDENCE_UNAVAILABLE' });
    try {
      const tenant = await deps.resolve(req);
      const body: unknown = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).length !== 1 || !Object.hasOwn(body, 'evidence')) {
        return res.status(400).json({ code: 'EVIDENCE_REFERENCE_INVALID' });
      }
      const result = await deps.attach(req, tenant, req.params.id, (body as { evidence: unknown }).evidence);
      return res.status(result.duplicate ? 200 : 201).json(result);
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ code: error.code });
      const code = error instanceof Error ? error.message : '';
      switch (code) {
        case 'EVIDENCE_REFERENCE_INVALID': return res.status(400).json({ code });
        case 'SUPPORT_EVIDENCE_FORBIDDEN':
        case 'EVIDENCE_SOURCE_FORBIDDEN': return res.status(403).json({ code });
        case 'SUPPORT_CASE_UNAVAILABLE':
        case 'EVIDENCE_SOURCE_UNAVAILABLE': return res.status(404).json({ code });
        case 'EVIDENCE_IDENTITY_UNVERIFIED':
        case 'SUPPORT_CASE_CUSTOMER_MISMATCH':
        case 'SUPPORT_CASE_NOT_OPEN':
        case 'SUPPORT_EVIDENCE_BINDING_CHANGED': return res.status(409).json({ code });
        case 'SUPPORT_EVIDENCE_WRITE_UNCONFIRMED':
          return res.status(503).json({ code, error: 'The result could not be confirmed. Retry with the same evidence reference.' });
        default: return res.status(500).json({ code: 'SUPPORT_EVIDENCE_FAILED' });
      }
    }
  };
}

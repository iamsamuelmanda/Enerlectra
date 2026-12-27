import { BUSINESS_MODELS, type BusinessModelKey } from './business-models';
import {
  rolesForBusinessModels,
  type TeamStructure,
} from './operating-model-blueprints';
type PreviewRole = 'OWNER' | 'OPERATOR' | 'TECHNICIAN' | 'FINANCE' | 'VIEWER';

export type PreviewRoleOption = {
  role: PreviewRole;
  label: string;
  shortLabel: string;
  summary: string;
};

export const PREVIEW_ROLE_OPTIONS: readonly PreviewRoleOption[] = [
  {
    role: 'OWNER',
    label: 'Owner',
    shortLabel: 'Owner',
    summary: 'Full access across business settings, team, billing and daily work.',
  },
  {
    role: 'OPERATOR',
    label: 'Operator',
    shortLabel: 'Operator',
    summary: 'Runs customer enquiries, dispatch, sales, stock and support.',
  },
  {
    role: 'TECHNICIAN',
    label: 'Field technician',
    shortLabel: 'Technician',
    summary: 'Handles site visits, installations, commissioning and repair reports.',
  },
  {
    role: 'FINANCE',
    label: 'Finance & collections',
    shortLabel: 'Finance',
    summary: 'Manages quotes, invoices, payment reconciliation and PayGo accounts.',
  },
  {
    role: 'VIEWER',
    label: 'Viewer (read-only)',
    shortLabel: 'Viewer',
    summary: 'Inspects records across the workspace without making changes.',
  },
];

export const ALL_PREVIEW_BUSINESS_MODELS: readonly BusinessModelKey[] = BUSINESS_MODELS.map(m => m.key);

export function previewRoleOptionsForModels(
  models: readonly string[] = [],
  teamStructure: TeamStructure = 'TEAM',
): readonly PreviewRoleOption[] {
  if (!models.length) return PREVIEW_ROLE_OPTIONS;
  return rolesForBusinessModels(models, teamStructure).map(item => ({
    role: item.role,
    label: item.label,
    shortLabel: item.shortLabel,
    summary: item.summary,
  }));
}

export function previewRoleLabel(
  role: PreviewRole,
  short = false,
  models: readonly string[] = [],
  teamStructure: TeamStructure = 'TEAM',
): string {
  const list = models.length ? previewRoleOptionsForModels(models, teamStructure) : PREVIEW_ROLE_OPTIONS;
  const found = list.find(item => item.role === role);
  if (!found) return role;
  return short ? found.shortLabel : found.label;
}

export function previewBusinessModelSummary(models: readonly string[]): string {
  const valid = BUSINESS_MODELS.filter(model => models.includes(model.key));
  if (valid.length === 0) return 'Custom setup';
  if (valid.length === 1) return valid[0].label;
  if (valid.length === BUSINESS_MODELS.length) return 'All solar models';
  return `${valid.length} business models`;
}

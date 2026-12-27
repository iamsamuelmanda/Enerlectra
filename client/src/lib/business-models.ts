import {
  OPERATING_MODEL_BLUEPRINTS,
  defaultCapabilitiesForModels,
  normalizeBusinessModelKeys,
  type BusinessModelKey,
} from './operating-model-blueprints';

export type { BusinessModelKey };

export type BusinessModel = {
  key: BusinessModelKey;
  label: string;
  description: string;
  workAreas: readonly string[];
};

export const BUSINESS_MODELS: readonly BusinessModel[] = OPERATING_MODEL_BLUEPRINTS.map(bp => ({
  key: bp.key,
  label: bp.label,
  description: bp.description,
  workAreas: bp.workAreas,
}));

export function savedBusinessModels(value: unknown): BusinessModelKey[] {
  return normalizeBusinessModelKeys(value);
}

/** Work areas for the chosen models, in a stable order, limited to areas the workspace offers. */
export function recommendedWorkAreas(models: readonly string[], offered: readonly string[]): string[] {
  return defaultCapabilitiesForModels(models, offered);
}

/** What to enable when adding a model incrementally in settings without turning off existing work areas. */
export function workAreasAfterTurningOn(enabled: readonly string[], recommended: readonly string[]): string[] {
  return [...new Set([...enabled, ...recommended])];
}

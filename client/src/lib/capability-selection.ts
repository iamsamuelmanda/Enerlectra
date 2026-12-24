type CapabilityContext = {
  capabilities: readonly string[];
  capabilityStatuses?: Record<string, string>;
};

/** Saved setup is not activation. Green selection represents enabled work. */
export function selectedEnabledCapabilities(context: CapabilityContext): string[] {
  return context.capabilityStatuses
    ? Object.entries(context.capabilityStatuses).filter(([, status]) => status === 'ENABLED').map(([key]) => key)
    : [...context.capabilities];
}

/** Serializes the existing Settings controls; it defines no capability catalogue. */
export function capabilitySelectionPayload(keys: readonly string[], selected: readonly string[], configuration: Record<string, Record<string, unknown>>) {
  return keys.map(key => ({
    key,
    status: selected.includes(key) ? 'ENABLED' : 'DISABLED',
    configuration: configuration[key] || {},
  }));
}

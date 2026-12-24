/** Admission is opt-in until the target database has passed the governed native operation migrations. */
export function reviewedNativeOperationsEnabled(): boolean {
  return process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED === 'true';
}

// A single-statement write the database confirms it cancelled (statement or lock
// timeout, deadlock) kept nothing, so one retry is safe. A lost connection is
// not on this list: that write may have gone through.
export function cancelledByDatabase(error: { code?: string; message?: string } | null): boolean {
  if (error?.code === '57014') return /^cancel(?:l)?ing statement due to statement timeout$/i.test(error.message ?? '');
  return error?.code === '55P03' || error?.code === '40P01' || error?.code === '40001';
}

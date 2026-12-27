import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

// A HEAD response drops PostgREST's error body. Fetch at most one ID, preserving
// the exact count and the error code. Only a confirmed statement timeout on
// this read-only query can be retried; never retry an import or an assertion.
export async function countImportRows(admin, organizationId, table, wait = delay) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await admin.from(table).select('id', {count:'exact'}).eq('organization_id', organizationId).limit(1);
    if (result.error?.code === '57014' && /statement timeout/i.test(result.error.message ?? '') && attempt === 1) {
      console.info(`[customer-import-count] ${table}: statement timeout; retrying read once`);
      await wait(1500);
      continue;
    }
    assert.ok(!result.error, `Count ${table} failed (HTTP ${result.status}, code ${result.error?.code ?? 'unknown'}): ${result.error?.message ?? 'no error detail'}`);
    assert.ok(Number.isSafeInteger(result.count) && result.count >= 0, `Count ${table} did not return an exact nonnegative integer`);
    return result.count;
  }
}

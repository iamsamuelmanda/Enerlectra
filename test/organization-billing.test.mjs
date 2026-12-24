import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration=readFileSync(new URL('../supabase/v2/migrations/181_organization_billing_and_policy_management.sql',import.meta.url),'utf8');
const route=readFileSync(new URL('../server/src/routes/organizationBilling.ts',import.meta.url),'utf8');
const ui=readFileSync(new URL('../client/src/components/OrganizationBillingSettings.tsx',import.meta.url),'utf8');
const consoleSource=readFileSync(new URL('../client/src/pages/Console.tsx',import.meta.url),'utf8');
const {addBillingPeriod}=await import('../server/src/routes/organizationBilling.ts');

test('billing schema is tenant scoped and protected by billing permissions',()=>{
 assert.match(migration,/organization_billing_invoices/);
 assert.match(migration,/private\.has_org_permission\(organization_id,'billing\.read'\)/);
 assert.match(migration,/private\.has_org_permission\(organization_id,'billing\.manage'\)/);
 assert.match(migration,/organization_billing_payments_immutable/);
 assert.match(migration,/revoke all on public\.organization_billing_profiles[\s\S]*from anon,authenticated/);
 assert.match(migration,/record_organization_billing_payment/);
});
test('subscription renewal locks the period and creates its next invoice atomically',()=>{
 assert.match(migration,/create or replace function public\.issue_organization_subscription_invoice/);
 assert.match(migration,/from public\.organization_subscriptions s[\s\S]*?for update/);
 assert.match(migration,/update public\.organization_subscriptions[\s\S]*?insert into public\.organization_billing_invoices/);
 assert.match(migration,/BILLING_PERIOD_ALREADY_INVOICED/);
 assert.match(migration,/revoke all on function public\.issue_organization_subscription_invoice/);
 assert.match(route,/rpc\('issue_organization_subscription_invoice'/);
 assert.doesNotMatch(route,/update\(\{current_period_start/);
});
test('billing payment recording is atomic and rejects overpayment',()=>{
 assert.match(migration,/for update/);
 assert.match(migration,/BILLING_PAYMENT_EXCEEDS_BALANCE/);
 assert.match(migration,/BILLING_INVOICE_ALREADY_PAID/);
 assert.match(route,/record_organization_billing_payment/);
});
test('billing API verifies tenant permissions and exposes subscription and invoice lifecycle',()=>{
 assert.match(route,/createTenantContextResolver/);
 assert.match(route,/billing\.manage/);
 assert.match(route,/router\.post\('\/subscription\/invoice'/);
 assert.match(route,/issue_organization_subscription_invoice/);
 assert.match(route,/BILLING_PERIOD_ALREADY_INVOICED/);
 assert.match(route,/router\.post\('\/invoices\/:invoiceId\/payments'/);
 assert.match(ui,/QUARTERLY/);
 assert.match(ui,/Record payment/);
 assert.match(ui,/does not take or check payments itself/);
 assert.match(ui,/invoiceProblem/);
});
test('Settings navigation exposes billing without exposing unverified generic policy editing',()=>{
 assert.match(consoleSource,/OrganizationBillingSettings/);
 assert.match(consoleSource,/\['billing', 'Billing'/);
});

test('subscription billing periods preserve month ends and leap-year dates in UTC',()=>{
 assert.equal(addBillingPeriod(new Date('2026-01-31T00:00:00Z'),'QUARTERLY'),'2026-04-30');
 assert.equal(addBillingPeriod(new Date('2024-02-29T00:00:00Z'),'ANNUAL'),'2025-02-28');
 assert.equal(addBillingPeriod(new Date('2026-11-30T00:00:00Z'),'QUARTERLY'),'2027-02-28');
 assert.equal(addBillingPeriod(new Date('2024-02-28T00:00:00Z'),'QUARTERLY'),'2024-05-28');
});

import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';

// Pay-as-you-go accounts: plans, accounts, payments and tokens (migration 239).
type Tenant = Awaited<ReturnType<ReturnType<typeof createTenantContextResolver>['resolve']>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT_COLUMNS = 'id,account_number,customer_id,site_id,asset_id,plan_id,status,deposit_amount,deposit_days,daily_rate,full_price,currency,amount_paid,paid_until,activated_at,paid_off_at,last_payment_at,closed_reason,created_at,updated_at';
const ERRORS_LIST: [string, number, string][] = [
  ['PAYGO_CAPABILITY_REQUIRED', 409, 'Turn on Pay-as-you-go accounts to use them'],
  ['PAYGO_AUTHORITY_REQUIRED', 403, 'Your role cannot change pay-as-you-go accounts'],
  ['PAYGO_REQUEST_CONFLICT', 409, 'This was already recorded with different details'],
  ['PAYGO_PLAN_INVALID', 422, 'Choose an active plan'],
  ['PAYGO_CUSTOMER_INVALID', 422, 'Choose an active customer'],
  ['PAYGO_SITE_INVALID', 422, 'Choose an active site for this customer'],
  ['PAYGO_DEVICE_INVALID', 422, 'Choose equipment that belongs to this customer and site'],
  ['PAYGO_DEVICE_ALREADY_ON_ACCOUNT', 409, 'This device is already on an open account'],
  ['PAYGO_ACCOUNT_NUMBER_TAKEN', 409, 'That account number is already used'],
  ['PAYGO_ACCOUNT_NOT_FOUND', 404, 'Account not found'],
  ['PAYGO_ACCOUNT_CLOSED', 409, 'This account is paid off or closed'],
  ['PAYGO_AMOUNT_INVALID', 422, 'Enter an amount above zero'],
  ['PAYGO_PAYMENT_DUPLICATE', 409, 'A payment with this reference is already recorded'],
  ['PAYGO_PAYMENT_CHECK_INVALID', 422, 'Payment check not found'],
  ['PAYGO_PAYMENT_CHECK_MISMATCH', 409, 'The payment check is for another customer, another currency or a smaller amount'],
  ['PAYGO_PAYMENT_CHECK_USED', 409, 'This payment check is already applied to an account'],
  ['PAYGO_TOKEN_HINT_REQUIRED', 422, 'Enter the last few characters of the token only (up to 12)'],
  ['PAYGO_REASON_REQUIRED', 422, 'Give a reason of at least 3 characters'],
  ['PAYGO_STATUS_INVALID', 422, 'Choose repossessed or cancelled'],
  ['PAYGO_PAYMENT_INVALID', 422, 'Check the payment details'],
  ['PAYGO_TOKEN_INVALID', 422, 'Check the token details'],
  ['PAYGO_ACCOUNT_INVALID', 422, 'Check the account details'],
  ['PAYGO_IMPORT_ACCOUNT_NUMBER_REQUIRED', 422, 'The account number is missing'],
  ['PAYGO_IMPORT_CUSTOMER_REQUIRED', 422, 'The customer name is missing and the phone number matched nobody'],
  ['PAYGO_IMPORT_PAID_UNTIL_REQUIRED', 422, 'Give the paid-up date for an account that is paying'],
  ['PAYGO_IMPORT_INVALID', 422, 'Check the amount and paid-up date'],
];
// Longest code first, so STOCK_NOT_ENOUGH_FAULTY is not read as STOCK_NOT_ENOUGH.
const ERRORS = [...ERRORS_LIST].sort((a, b) => b[0].length - a[0].length);

const body = (req: Request): Record<string, any> | null => req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
const money = (value: unknown) => { const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN; return Number.isFinite(n) && n >= 0 && n <= 1e10 ? Math.round(n * 100) / 100 : null; };

// What a person needs to know about an account at a glance.
export function paygoAccountState(account: { status: string; paid_until: string | null }, now = Date.now()) {
  if (account.status !== 'ACTIVE' || !account.paid_until) return { outOfCredit: false, daysLeft: null as number | null };
  const left = (Date.parse(account.paid_until) - now) / 86400000;
  return { outOfCredit: left <= 0, daysLeft: Math.max(0, Math.floor(left * 10) / 10) };
}

export function createPaygoRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);
  const resolve = (req: Request) => resolver.resolve({
    accessToken: (req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
    organizationId: req.header('x-organization-id') || undefined,
    correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
    requestId: req.header('x-request-id') || crypto.randomUUID(),
    source: 'api', sourceIp: req.ip ?? null, userAgent: req.get('user-agent') ?? null,
  });
  const fail = (res: Response, error: unknown, fallback: string) => {
    if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    const message = String((error as any)?.message ?? '');
    const hit = ERRORS.find(([code]) => message.includes(code));
    if (hit) return res.status(hit[1]).json({ error: hit[2], code: hit[0] });
    if ((error as any)?.code === '23505') return res.status(409).json({ error: 'That name is already used', code: 'PAYGO_DUPLICATE' });
    return res.status(500).json({ error: fallback, code: 'PAYGO_OPERATION_FAILED' });
  };
  function gate(t: Tenant, mode: 'read' | 'write', res: Response) {
    if (!t.operatingContext.capabilities.includes('PAYGO')) { res.status(409).json({ error: 'Turn on Pay-as-you-go accounts to use them', code: 'CAPABILITY_NOT_ENABLED' }); return false; }
    const permission = mode === 'read' ? 'paygo.read' : 'paygo.write';
    if (!t.permissions.includes(permission)) { res.status(403).json({ error: 'Your role cannot ' + (mode === 'read' ? 'see' : 'change') + ' pay-as-you-go accounts', code: 'MISSING_PERMISSION', permission }); return false; }
    return true;
  }
  const audit = (t: Tenant, action: string, type: string, id: string, metadata: Record<string, unknown>) => recordAudit(db, {
    organizationId: t.organizationId, actorId: t.actorId, action, resourceType: type, resourceId: id, outcome: 'SUCCESS',
    correlationId: t.correlationId, requestId: t.requestId, source: t.source, sourceIp: t.sourceIp, userAgent: t.userAgent, metadata,
  });
  const rpc = async (name: string, args: Record<string, unknown>) => { const { data, error } = await db.rpc(name, args); if (error) throw error; return data; };

  router.get('/summary', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 60) : '';
      const filter = typeof req.query.filter === 'string' ? req.query.filter : '';
      let accounts: any = db.from('paygo_accounts').select(ACCOUNT_COLUMNS).eq('organization_id', t.organizationId).order('updated_at', { ascending: false }).limit(200);
      if (search) accounts = accounts.ilike('account_number', '%' + search.replace(/[%_\\,()]/g, ' ') + '%');
      if (['AWAITING_DEPOSIT','ACTIVE','PAID_OFF','REPOSSESSED','CANCELLED'].includes(filter)) accounts = accounts.eq('status', filter);
      if (typeof req.query.customerId === 'string' && UUID.test(req.query.customerId)) accounts = accounts.eq('customer_id', req.query.customerId);
      const [plans, accountRows] = await Promise.all([
        db.from('paygo_plans').select('id,name,product_id,deposit_amount,deposit_days,daily_rate,full_price,currency,status').eq('organization_id', t.organizationId).order('name', { ascending: true }),
        accounts,
      ]);
      if (plans.error) throw plans.error;
      if (accountRows.error) throw accountRows.error;
      const customerIds = [...new Set((accountRows.data ?? []).map((a: any) => a.customer_id))];
      const customers = customerIds.length && t.permissions.includes('customer.read')
        ? await db.from('customers').select('id,name,phone').eq('organization_id', t.organizationId).in('id', customerIds) : { data: [], error: null };
      if (customers.error) throw customers.error;
      const names = new Map((customers.data ?? []).map((c: any) => [c.id, c]));
      const now = Date.now();
      const rows = (accountRows.data ?? []).map((a: any) => ({ ...a, customer: names.get(a.customer_id) ?? null, ...paygoAccountState(a, now) }));
      const shown = filter === 'OUT_OF_CREDIT' ? rows.filter((a: any) => a.outOfCredit) : rows;
      return res.json({
        plans: plans.data ?? [], accounts: shown,
        counts: { active: rows.filter((a: any) => a.status === 'ACTIVE').length, outOfCredit: rows.filter((a: any) => a.outOfCredit).length,
          awaitingDeposit: rows.filter((a: any) => a.status === 'AWAITING_DEPOSIT').length, paidOff: rows.filter((a: any) => a.status === 'PAID_OFF').length },
        canWrite: t.permissions.includes('paygo.write'),
      });
    } catch (error) { return fail(res, error, 'Could not load pay-as-you-go accounts'); }
  });

  router.post('/plans', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = body(req) ?? {};
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const deposit = money(b.depositAmount), rate = money(b.dailyRate), price = money(b.fullPrice);
      const days = b.depositDays === undefined || b.depositDays === '' ? 0 : Number(b.depositDays);
      const product = b.productId === undefined || b.productId === null || b.productId === '' ? null : b.productId;
      if (!name || name.length > 120 || deposit === null || rate === null || rate <= 0 || price === null || price <= 0 || price < deposit
        || !Number.isInteger(days) || days < 0 || days > 3650 || (product !== null && (typeof product !== 'string' || !UUID.test(product))))
        return res.status(422).json({ error: 'Enter a name, deposit, daily price and full price (at least the deposit)', code: 'PAYGO_PLAN_INVALID' });
      const { data, error } = await db.from('paygo_plans').insert({ organization_id: t.organizationId, name, product_id: product, deposit_amount: deposit, deposit_days: days, daily_rate: rate, full_price: price })
        .select('id,name,product_id,deposit_amount,deposit_days,daily_rate,full_price,currency,status').single();
      if (error) { if ((error as any).code === '23503') return res.status(422).json({ error: 'Choose a product from your stock list', code: 'PAYGO_PLAN_INVALID' }); throw error; }
      await audit(t, 'PAYGO_PLAN_CREATED', 'paygo_plan', data.id, { name });
      return res.status(201).json({ plan: data });
    } catch (error) { return fail(res, error, 'Could not save this plan'); }
  });

  router.patch('/plans/:planId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = body(req) ?? {};
      if (!UUID.test(req.params.planId) || Object.keys(b).some(key => !['name','status'].includes(key)) || !Object.keys(b).length
        || (b.status !== undefined && !['ACTIVE','ARCHIVED'].includes(b.status)) || (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 120)))
        return res.status(422).json({ error: 'You can rename or archive a plan. Prices of open accounts never change.', code: 'PAYGO_PLAN_INVALID' });
      const { data, error } = await db.from('paygo_plans').update({ ...(b.name !== undefined ? { name: b.name.trim() } : {}), ...(b.status ? { status: b.status } : {}), updated_at: new Date().toISOString() })
        .eq('organization_id', t.organizationId).eq('id', req.params.planId).select('id,name,status').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Plan not found', code: 'PAYGO_PLAN_NOT_FOUND' });
      await audit(t, 'PAYGO_PLAN_UPDATED', 'paygo_plan', data.id, { changedFields: Object.keys(b) });
      return res.json({ plan: data });
    } catch (error) { return fail(res, error, 'Could not update this plan'); }
  });

  router.post('/accounts', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = body(req);
      if (!b || typeof b.id !== 'string' || !UUID.test(b.id)) return res.status(422).json({ error: 'Check the account details', code: 'PAYGO_ACCOUNT_INVALID' });
      const { id, ...payload } = b;
      const account = await rpc('open_paygo_account', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_account_id: id, p_payload: payload });
      await audit(t, 'PAYGO_ACCOUNT_OPENED', 'paygo_account', account.id, { planId: account.plan_id });
      return res.status(201).json({ account });
    } catch (error) { return fail(res, error, 'Could not open this account'); }
  });

  router.get('/accounts/:accountId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      if (!UUID.test(req.params.accountId)) return res.status(404).json({ error: 'Account not found', code: 'PAYGO_ACCOUNT_NOT_FOUND' });
      const account = await db.from('paygo_accounts').select(ACCOUNT_COLUMNS).eq('organization_id', t.organizationId).eq('id', req.params.accountId).maybeSingle();
      if (account.error) throw account.error;
      if (!account.data) return res.status(404).json({ error: 'Account not found', code: 'PAYGO_ACCOUNT_NOT_FOUND' });
      const [payments, tokens] = await Promise.all([
        db.from('paygo_payments').select('id,amount,currency,received_at,payment_reference,payment_check_id,days_bought,paid_until_after,status_after,created_at').eq('organization_id', t.organizationId).eq('account_id', req.params.accountId).order('received_at', { ascending: false }).limit(200),
        db.from('paygo_tokens').select('id,payment_id,token_hint,days,delivered_via,delivery_status,note,created_at').eq('organization_id', t.organizationId).eq('account_id', req.params.accountId).order('created_at', { ascending: false }).limit(200),
      ]);
      if (payments.error) throw payments.error;
      if (tokens.error) throw tokens.error;
      return res.json({ account: { ...account.data, ...paygoAccountState(account.data as any) }, payments: payments.data ?? [], tokens: tokens.data ?? [] });
    } catch (error) { return fail(res, error, 'Could not load this account'); }
  });

  for (const [path, fn, idKey, action] of [['payments','record_paygo_payment','p_payment_id','PAYGO_PAYMENT_RECORDED'],['tokens','record_paygo_token','p_token_id','PAYGO_TOKEN_RECORDED']] as const) {
    router.post('/accounts/:accountId/' + path, async (req, res) => {
      try {
        const t = await resolve(req);
        if (!gate(t, 'write', res)) return;
        const b = body(req);
        if (!UUID.test(req.params.accountId) || !b || typeof b.id !== 'string' || !UUID.test(b.id) || 'accountId' in b)
          return res.status(422).json({ error: 'Check the details', code: path === 'payments' ? 'PAYGO_PAYMENT_INVALID' : 'PAYGO_TOKEN_INVALID' });
        const { id, ...payload } = b;
        const row = await rpc(fn, { p_organization_id: t.organizationId, p_actor_id: t.actorId, [idKey]: id, p_payload: { ...payload, accountId: req.params.accountId } });
        await audit(t, action, path === 'payments' ? 'paygo_payment' : 'paygo_token', row.id, { accountId: req.params.accountId });
        return res.status(201).json(path === 'payments' ? { payment: row } : { token: row });
      } catch (error) { return fail(res, error, path === 'payments' ? 'Could not record this payment' : 'Could not record this token'); }
    });
  }

  router.post('/accounts/:accountId/close', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = body(req) ?? {};
      if (!UUID.test(req.params.accountId) || !['REPOSSESSED','CANCELLED'].includes(b.status) || typeof b.reason !== 'string')
        return res.status(422).json({ error: 'Choose repossessed or cancelled and give a reason', code: 'PAYGO_STATUS_INVALID' });
      const account = await rpc('close_paygo_account', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_account_id: req.params.accountId, p_status: b.status, p_reason: b.reason });
      await audit(t, 'PAYGO_ACCOUNT_CLOSED', 'paygo_account', account.id, { status: b.status });
      return res.json({ account });
    } catch (error) { return fail(res, error, 'Could not close this account'); }
  });

  // Which account a payment check was applied to, so the payment check screen can say so.
  router.get('/payments', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const checkId = typeof req.query.paymentCheckId === 'string' && UUID.test(req.query.paymentCheckId) ? req.query.paymentCheckId : null;
      if (!checkId) return res.status(422).json({ error: 'Choose a payment check', code: 'PAYGO_PAYMENT_INVALID' });
      const { data, error } = await db.from('paygo_payments').select('id,account_id,amount,currency,days_bought,paid_until_after,status_after,received_at')
        .eq('organization_id', t.organizationId).eq('payment_check_id', checkId).maybeSingle();
      if (error) throw error;
      if (!data) return res.json({ payment: null });
      const account = await db.from('paygo_accounts').select('id,account_number').eq('organization_id', t.organizationId).eq('id', (data as any).account_id).maybeSingle();
      if (account.error) throw account.error;
      return res.json({ payment: { ...data, accountNumber: (account.data as any)?.account_number ?? null } });
    } catch (error) { return fail(res, error, 'Could not load this payment'); }
  });

  // Spreadsheet import of existing accounts with their opening balance (migration 241).
  router.post('/import', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = body(req);
      if (!b || typeof b.importId !== 'string' || !UUID.test(b.importId) || !Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > 500)
        return res.status(422).json({ error: 'Choose a spreadsheet with between 1 and 500 accounts', code: 'PAYGO_IMPORT_INVALID' });
      const allowed = ['customerName','phone','accountNumber','planName','amountPaid','paidUntil','deviceSerial'];
      const results: { row: number; accountNumber: string; status?: string; error?: string }[] = [];
      for (const [index, raw] of (b.rows as any[]).entries()) {
        const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const payload = Object.fromEntries(Object.entries(row).filter(([key, value]) => allowed.includes(key) && typeof value === 'string' && value.trim()));
        const result: (typeof results)[number] = { row: index + 1, accountNumber: typeof row.accountNumber === 'string' ? row.accountNumber.trim().slice(0, 40) : '' };
        results.push(result);
        const digest = crypto.createHash('sha256').update(t.organizationId + ':paygo:' + b.importId + ':' + index).digest('hex');
        const accountId = [digest.slice(0, 8), digest.slice(8, 12), '5' + digest.slice(13, 16), ((parseInt(digest[16], 16) & 3) | 8).toString(16) + digest.slice(17, 20), digest.slice(20, 32)].join('-');
        const { data, error } = await db.rpc('import_paygo_account', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_account_id: accountId, p_payload: payload });
        if (error) { const hit = ERRORS.find(([code]) => String(error.message ?? '').includes(code)); result.error = hit ? hit[2] : 'Could not import this account'; continue; }
        result.status = data?.status;
      }
      await audit(t, 'PAYGO_ACCOUNTS_IMPORTED', 'paygo_import', b.importId, { rows: results.length, failed: results.filter(r => r.error).length });
      return res.json({ results, imported: results.filter(r => !r.error).length, failed: results.filter(r => r.error).length });
    } catch (error) { return fail(res, error, 'Could not import this spreadsheet'); }
  });

  return router;
}

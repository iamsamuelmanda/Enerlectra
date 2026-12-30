import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, CreditCard, Plus, Wrench } from 'lucide-react';
import {
  closePaygoAccount,
  createPaygoPlan,
  getPaygoAccount,
  getPaygoSummary,
  getStockSummary,
  importPaygoAccounts,
  openPaygoAccount,
  recordPaygoPayment,
  recordPaygoToken,
  type Asset,
  type PaygoAccount,
  type PaygoAccountDetail,
  type PaygoImportResult,
  type PaygoPlan,
  type Site,
  type StockProduct,
} from '@/lib/operational-api';
import { parsePaygoCsv, paygoHeadings, paygoImportId, type PaygoImportRow } from '@/lib/paygo-import-csv';
import { openSpreadsheet } from '@/lib/open-spreadsheet';
import {
  parseMobileMoneyMessage,
  projectPaygoPayment,
  providerLabel,
  suggestPaygoPresets,
} from '@/lib/mobile-money-parser';
import CustomerConversation from './CustomerConversation';
import QuickPaymentSheet from './QuickPaymentSheet';
import './home-facelift.css';

// Pay-as-you-go accounts (migration 239): plans, accounts, payments, paid-up dates and tokens.
const statusLabels: Record<string, string> = {
  AWAITING_DEPOSIT: 'Waiting for deposit',
  ACTIVE: 'Paying',
  PAID_OFF: 'Paid off',
  REPOSSESSED: 'Repossessed',
  CANCELLED: 'Cancelled',
};
const filters: [string, string][] = [
  ['', 'All accounts'],
  ['OUT_OF_CREDIT', 'Out of credit'],
  ['AWAITING_DEPOSIT', 'Waiting for deposit'],
  ['ACTIVE', 'Paying'],
  ['PAID_OFF', 'Paid off'],
  ['REPOSSESSED', 'Repossessed'],
  ['CANCELLED', 'Cancelled'],
];
const money = (value: number | string, currency = 'ZMW') =>
  currency + ' ' + Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Field({
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="field-wrap">
      <span className="field-label">{label}{required ? ' *' : ''}</span>
      <input
        className="field"
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        step={type === 'number' ? 'any' : undefined}
        min={type === 'number' ? 0 : undefined}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

export function paygoStanding(account: Pick<PaygoAccount, 'status' | 'outOfCredit' | 'daysLeft' | 'paid_until'>) {
  if (account.status === 'ACTIVE' && account.outOfCredit) {
    return 'Out of credit since ' + new Date(account.paid_until || '').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  if (account.status === 'ACTIVE') {
    return (account.daysLeft ?? 0) + ' days left · paid up to ' + new Date(account.paid_until || '').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  return statusLabels[account.status] || account.status;
}

function paidPercent(account: Pick<PaygoAccount, 'amount_paid' | 'full_price'>): number {
  const full = Number(account.full_price || 0);
  if (full <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((Number(account.amount_paid || 0) / full) * 100)));
}

function kitLabel(asset: Asset | undefined): string {
  if (!asset) return '';
  const parts = [asset.asset_type, asset.model, asset.serial_number ? 'SN ' + asset.serial_number : ''].filter(Boolean);
  return parts.join(' · ');
}

export default function PaygoWorkspace({
  permissions,
  organizationName = 'Enerlectra',
  customers,
  sites,
  assets,
}: {
  permissions: string[];
  organizationName?: string;
  customers: { id: string; name: string }[];
  sites: Site[];
  assets: Asset[];
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFilter = searchParams.get('filter') || '';

  const [plans, setPlans] = useState<PaygoPlan[]>([]);
  const [accounts, setAccounts] = useState<PaygoAccount[]>([]);
  const [allAccounts, setAllAccounts] = useState<PaygoAccount[]>([]);
  const [counts, setCounts] = useState({ active: 0, outOfCredit: 0, awaitingDeposit: 0, paidOff: 0 });
  const [canWrite, setCanWrite] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState(initialFilter);
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<PaygoAccountDetail | null>(null);
  const [stockProducts, setStockProducts] = useState<StockProduct[]>([]);

  // Quick payment sheet
  const [quickPayOpen, setQuickPayOpen] = useState(false);
  const [quickPayAccountId, setQuickPayAccountId] = useState<string | undefined>(undefined);

  // Plan form
  const [planName, setPlanName] = useState('');
  const [deposit, setDeposit] = useState('');
  const [depositDays, setDepositDays] = useState('');
  const [dailyRate, setDailyRate] = useState('');
  const [fullPrice, setFullPrice] = useState('');

  // Account form
  const [customerId, setCustomerId] = useState('');
  const [planId, setPlanId] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [siteId, setSiteId] = useState('');
  const [assetId, setAssetId] = useState('');
  const [accountRequest, setAccountRequest] = useState(() => crypto.randomUUID());

  // Payment and token forms inside account detail
  const [pasteText, setPasteText] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [paymentRequest, setPaymentRequest] = useState(() => crypto.randomUUID());
  const [tokenHint, setTokenHint] = useState('');
  const [tokenDays, setTokenDays] = useState('');
  const [deliveredVia, setDeliveredVia] = useState('SMS');
  const [tokenRequest, setTokenRequest] = useState(() => crypto.randomUUID());
  const [closeStatus, setCloseStatus] = useState('REPOSSESSED');
  const [closeReason, setCloseReason] = useState('');
  const [sheet, setSheet] = useState<{ fileName: string; source: string; rows: PaygoImportRow[]; problems: string[] } | null>(null);
  const [importResults, setImportResults] = useState<PaygoImportResult[] | null>(null);

  const canReadStock = permissions.includes('stock.read');
  const canExecuteWork = permissions.includes('work.execute');

  // A late response must never replace a more recent search or reset.
  const request = useRef(0);
  const delayedSearch = useRef<number | undefined>(undefined);
  const load = useCallback(async (nextFilter = filter, nextSearch = search) => {
    window.clearTimeout(delayedSearch.current);
    const current = ++request.current;
    setBusy(true);
    setError('');
    try {
      const [summary, fullSummary] = await Promise.all([
        getPaygoSummary({ filter: nextFilter, search: nextSearch }),
        nextFilter || nextSearch.trim() ? getPaygoSummary({}) : Promise.resolve(null),
      ]);
      if (request.current !== current) return;
      setPlans(summary.plans);
      setAccounts(summary.accounts);
      setAllAccounts(fullSummary ? fullSummary.accounts : summary.accounts);
      setCounts(summary.counts);
      setCanWrite(summary.canWrite && permissions.includes('paygo.write'));
    } catch (loadError) {
      if (current === request.current) {
        setError(loadError instanceof Error ? loadError.message : 'We couldn’t load pay-as-you-go accounts. Try again.');
      }
    } finally {
      if (current === request.current) setBusy(false);
    }
  }, [filter, permissions, search]);

  useEffect(() => {
    void load(initialFilter, '');
    return () => {
      ++request.current;
      window.clearTimeout(delayedSearch.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const paramFilter = searchParams.get('filter') || '';
    if (paramFilter !== filter) {
      setFilter(paramFilter);
      void load(paramFilter, search);
    }
  }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!canReadStock) return;
    let active = true;
    void getStockSummary()
      .then(result => {
        if (active) setStockProducts(result.products || []);
      })
      .catch(() => {
        // Quiet fallback: stock is supplementary inside the PAYGo view.
      });
    return () => { active = false; };
  }, [canReadStock]);

  const applyFilter = (nextFilter: string, nextSearch = search) => {
    setFilter(nextFilter);
    const nextParams = new URLSearchParams(searchParams);
    if (nextFilter) nextParams.set('filter', nextFilter);
    else nextParams.delete('filter');
    setSearchParams(nextParams, { replace: true });
    void load(nextFilter, nextSearch);
  };

  const searchAccounts = (query: string) => {
    setSearch(query);
    window.clearTimeout(delayedSearch.current);
    ++request.current;
    setBusy(true);
    delayedSearch.current = window.setTimeout(() => void load(filter, query), 350);
  };

  const openDetail = async (accountId: string) => {
    try {
      setDetail(await getPaygoAccount(accountId));
      setPasteText('');
      setAmount('');
      setReference('');
      setTokenHint('');
      setTokenDays('');
      setCloseReason('');
    } catch (detailError) {
      toast.error(detailError instanceof Error ? detailError.message : 'Could not open this account');
    }
  };

  // Home and Ellie link straight to one account.
  const linkedAccount = searchParams.get('accountId');
  useEffect(() => {
    if (!linkedAccount) return;
    void openDetail(linkedAccount);
    setSearchParams(current => { const next = new URLSearchParams(current); next.delete('accountId'); return next; }, { replace: true });
  }, [linkedAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  const openQuickPay = (accountId?: string) => {
    setQuickPayAccountId(accountId);
    setQuickPayOpen(true);
  };

  const run = async (work: () => Promise<unknown>, success: string, after?: () => void) => {
    setSaving(true);
    try {
      await work();
      toast.success(success);
      after?.();
      await load();
      if (detail) await openDetail(detail.account.id);
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const customerName = (id: string) => customers.find(customer => customer.id === id)?.name;
  const planName_ = (id: string) => plans.find(plan => plan.id === id)?.name || 'Plan';
  const assetById = useMemo(() => new Map(assets.map(asset => [asset.id, asset])), [assets]);
  const siteById = useMemo(() => new Map(sites.map(site => [site.id, site])), [sites]);

  const totalCollected = useMemo(
    () => allAccounts.reduce((sum, account) => sum + Number(account.amount_paid || 0), 0),
    [allAccounts],
  );
  const primaryCurrency = allAccounts[0]?.currency || accounts[0]?.currency || 'ZMW';

  const assignedAssetIds = useMemo(
    () => new Set(allAccounts.filter(account => account.asset_id && !['REPOSSESSED', 'CANCELLED'].includes(account.status)).map(account => account.asset_id!)),
    [allAccounts],
  );
  const deployedKitsCount = useMemo(
    () => assets.filter(asset => assignedAssetIds.has(asset.id)).length,
    [assets, assignedAssetIds],
  );
  const unassignedKits = useMemo(
    () => assets.filter(asset => !assignedAssetIds.has(asset.id) && asset.status !== 'RETIRED'),
    [assets, assignedAssetIds],
  );

  const handleDetailPaste = (value: string) => {
    setPasteText(value);
    const parsed = parseMobileMoneyMessage(value);
    if (parsed.amount !== null) setAmount(String(parsed.amount));
    if (parsed.reference) setReference(parsed.reference);
  };

  const detailParsed = useMemo(() => (pasteText.trim() ? parseMobileMoneyMessage(pasteText) : null), [pasteText]);
  const detailPresets = useMemo(() => (detail ? suggestPaygoPresets(detail.account) : []), [detail]);
  const detailProjection = useMemo(
    () => (detail && Number(amount) > 0 ? projectPaygoPayment(detail.account, Number(amount)) : null),
    [detail, amount],
  );
  const detailAsset = detail?.account.asset_id ? assetById.get(detail.account.asset_id) : undefined;
  const detailSite = detail?.account.site_id ? siteById.get(detail.account.site_id) : undefined;

  const submitPlan = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => createPaygoPlan({
        name: planName,
        depositAmount: Number(deposit),
        depositDays: depositDays === '' ? 0 : Number(depositDays),
        dailyRate: Number(dailyRate),
        fullPrice: Number(fullPrice),
      }),
      planName + ' saved.',
      () => {
        setPlanName('');
        setDeposit('');
        setDepositDays('');
        setDailyRate('');
        setFullPrice('');
      },
    );
  };

  const submitAccount = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => openPaygoAccount({
        id: accountRequest,
        customerId,
        planId,
        ...(accountNumber.trim() ? { accountNumber: accountNumber.trim() } : {}),
        ...(siteId ? { siteId } : {}),
        ...(assetId ? { assetId } : {}),
      }),
      'Account opened.',
      () => {
        setAccountRequest(crypto.randomUUID());
        setCustomerId('');
        setAccountNumber('');
        setSiteId('');
        setAssetId('');
      },
    );
  };

  const submitPayment = (event: FormEvent) => {
    event.preventDefault();
    if (!detail) return;
    void run(
      () => recordPaygoPayment(detail.account.id, {
        id: paymentRequest,
        amount: Number(amount),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
      }),
      'Payment recorded.',
      () => {
        setPaymentRequest(crypto.randomUUID());
        setPasteText('');
      },
    );
  };

  const submitToken = (event: FormEvent) => {
    event.preventDefault();
    if (!detail) return;
    void run(
      () => recordPaygoToken(detail.account.id, {
        id: tokenRequest,
        tokenHint: tokenHint.trim(),
        deliveredVia,
        ...(tokenDays ? { days: Number(tokenDays) } : {}),
        ...(detail.payments[0] ? { paymentId: detail.payments[0].id } : {}),
      }),
      'Token recorded.',
      () => setTokenRequest(crypto.randomUUID()),
    );
  };

  const submitClose = (event: FormEvent) => {
    event.preventDefault();
    if (!detail) return;
    void run(
      () => closePaygoAccount(detail.account.id, {
        status: closeStatus as 'REPOSSESSED' | 'CANCELLED',
        reason: closeReason,
      }),
      'Account closed.',
    );
  };

  const chooseSheet = async (file: File | undefined) => {
    setImportResults(null);
    if (!file) { setSheet(null); return; }
    try {
      const { source, rowNumbers } = await openSpreadsheet(file, paygoHeadings);
      setSheet({ fileName: file.name, source, ...parsePaygoCsv(source, rowNumbers) });
    } catch (parseError) {
      setSheet(null);
      toast.error(parseError instanceof Error ? parseError.message : 'Could not read this file');
    }
  };

  const runImport = async () => {
    if (!sheet || sheet.problems.length) return;
    setSaving(true);
    try {
      const result = await importPaygoAccounts({ importId: await paygoImportId(sheet.source), rows: sheet.rows });
      setImportResults(result.results);
      if (result.failed) toast.error(result.failed + ' accounts need attention. The others were imported.');
      else toast.success(result.imported + ' accounts imported.');
      await load();
    } catch (importError) {
      toast.error(importError instanceof Error ? importError.message : 'Could not import this spreadsheet');
    } finally {
      setSaving(false);
    }
  };

  const deviceChoices = assets.filter(
    asset => (!customerId || !asset.customer_id || asset.customer_id === customerId) && (!siteId || !asset.site_id || asset.site_id === siteId),
  );

  return (
    <div className="form-stack" data-paygo-workspace>
      {error && (
        <div className="notice" role="alert">
          <p>{error}</p>
          <button className="button button-light" type="button" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {/* Clickable KPI summary strip */}
      <div className="paygo-kpi-strip" role="group" aria-label="Pay-as-you-go overview">
        <button
          type="button"
          className="paygo-kpi-btn"
          aria-pressed={filter === 'OUT_OF_CREDIT'}
          onClick={() => applyFilter(filter === 'OUT_OF_CREDIT' ? '' : 'OUT_OF_CREDIT')}
        >
          <strong className={counts.outOfCredit > 0 ? 'is-warning' : ''}>{counts.outOfCredit}</strong>
          <span>Out of credit</span>
        </button>
        <button
          type="button"
          className="paygo-kpi-btn"
          aria-pressed={filter === 'AWAITING_DEPOSIT'}
          onClick={() => applyFilter(filter === 'AWAITING_DEPOSIT' ? '' : 'AWAITING_DEPOSIT')}
        >
          <strong>{counts.awaitingDeposit}</strong>
          <span>Waiting deposit</span>
        </button>
        <button
          type="button"
          className="paygo-kpi-btn"
          aria-pressed={filter === 'ACTIVE'}
          onClick={() => applyFilter(filter === 'ACTIVE' ? '' : 'ACTIVE')}
        >
          <strong>{counts.active}</strong>
          <span>Paying</span>
        </button>
        <button
          type="button"
          className="paygo-kpi-btn"
          aria-pressed={filter === 'PAID_OFF'}
          onClick={() => applyFilter(filter === 'PAID_OFF' ? '' : 'PAID_OFF')}
        >
          <strong>{counts.paidOff}</strong>
          <span>Paid off</span>
        </button>
        <button
          type="button"
          className="paygo-kpi-btn"
          aria-pressed={filter === ''}
          onClick={() => applyFilter('')}
        >
          <strong>{money(totalCollected, primaryCurrency)}</strong>
          <span>Total collected</span>
        </button>
      </div>

      {counts.outOfCredit > 0 && filter !== 'OUT_OF_CREDIT' && (
        <div className="notice" role="status">
          <AlertTriangle size={16} aria-hidden="true" />{' '}
          <strong>{counts.outOfCredit} {counts.outOfCredit === 1 ? 'account is' : 'accounts are'} out of credit.</strong>{' '}
          <button className="button button-light" type="button" onClick={() => applyFilter('OUT_OF_CREDIT')}>Show them</button>
        </div>
      )}

      {canWrite && (
        <div className="button-row">
          <button type="button" className="button button-dark" onClick={() => openQuickPay()}>
            <Plus size={15} aria-hidden="true" /> Record payment
          </button>
        </div>
      )}

      <section className="native-capability-section">
        <header>
          <div>
            <div className="eyebrow">CUSTOMERS ON A PLAN</div>
            <h2>Accounts</h2>
          </div>
          <span className="muted" aria-live="polite">{busy ? 'Searching…' : accounts.length + ' shown'}</span>
        </header>
        <form
          className="native-record-filters"
          role="search"
          aria-label="Pay-as-you-go accounts"
          onSubmit={event => {
            event.preventDefault();
            void load(filter, search);
          }}
        >
          <Field label="Find by account number" value={search} onChange={searchAccounts} placeholder="e.g. PG-1042" />
          <label className="field-wrap">
            <span className="field-label">Show</span>
            <select className="field" value={filter} onChange={event => applyFilter(event.target.value)}>
              {filters.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <div className="button-row">
            <button type="submit" className="button button-light">Search</button>
            {(filter || search) && (
              <button
                type="button"
                className="button button-light"
                onClick={() => {
                  setSearch('');
                  applyFilter('', '');
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        </form>

        {busy ? (
          <p className="muted" role="status">Loading accounts…</p>
        ) : accounts.length === 0 ? (
          <p className="muted" role="status">
            {filter || search ? 'No accounts match.' : 'No accounts yet. Add a plan, then open an account for a customer.'}
          </p>
        ) : (
          <div className="native-record-list">
            {accounts.map(account => {
              const linkedAsset = account.asset_id ? assetById.get(account.asset_id) : undefined;
              const pct = paidPercent(account);
              const isUrgent = account.status === 'ACTIVE' && account.outOfCredit;
              const canCollect = canWrite && ['AWAITING_DEPOSIT', 'ACTIVE'].includes(account.status);
              return (
                <article key={account.id}>
                  <CreditCard size={18} aria-hidden="true" />
                  <div className="native-record-copy" style={{ flex: '1 1 240px', minWidth: 0 }}>
                    <b>{account.account_number} · {account.customer?.name || customerName(account.customer_id) || 'Customer'}</b>
                    <small>
                      {paygoStanding(account)} · {planName_(account.plan_id)} · paid {money(account.amount_paid, account.currency)} of {money(account.full_price, account.currency)} ({pct}%)
                    </small>
                    {linkedAsset && (
                      <small>{kitLabel(linkedAsset)}</small>
                    )}
                    <div
                      className="paygo-progress-track"
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`Repayment progress for ${account.account_number}`}
                    >
                      <span className={isUrgent ? 'is-urgent' : ''} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <div className="paygo-account-actions">
                    {canCollect && (
                      <button
                        className="button button-dark"
                        type="button"
                        onClick={() => openQuickPay(account.id)}
                      >
                        Record payment
                      </button>
                    )}
                    <button className="button button-light" type="button" onClick={() => void openDetail(account.id)}>
                      Open
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {detail && (
        <section className="native-capability-section" aria-live="polite">
          <header>
            <div>
              <div className="eyebrow">ACCOUNT {detail.account.account_number}</div>
              <h2>{detail.account.customer?.name || customerName(detail.account.customer_id) || 'Customer'}</h2>
            </div>
            <div className="button-row">
              {canWrite && ['AWAITING_DEPOSIT', 'ACTIVE'].includes(detail.account.status) && (
                <button className="button button-dark" type="button" onClick={() => openQuickPay(detail.account.id)}>
                  Quick pay / SMS
                </button>
              )}
              <button className="button button-light" type="button" onClick={() => setDetail(null)}>Close</button>
            </div>
          </header>

          <p><strong>{paygoStanding(detail.account)}</strong></p>
          <p className="muted">
            Deposit {money(detail.account.deposit_amount, detail.account.currency)} includes {detail.account.deposit_days} days ·{' '}
            {money(detail.account.daily_rate, detail.account.currency)} a day ·{' '}
            {money(detail.account.full_price, detail.account.currency)} to own ·{' '}
            paid {money(detail.account.amount_paid, detail.account.currency)},{' '}
            {money(Math.max(0, Number(detail.account.full_price) - Number(detail.account.amount_paid)), detail.account.currency)} to go ({paidPercent(detail.account)}%)
          </p>
          <div className="paygo-progress-track" aria-hidden="true">
            <span
              className={detail.account.status === 'ACTIVE' && detail.account.outOfCredit ? 'is-urgent' : ''}
              style={{ width: `${paidPercent(detail.account)}%` }}
            />
          </div>

          <CustomerConversation key={detail.account.id} customerId={detail.account.customer_id} permissions={permissions} />

          {(detailAsset || detailSite) && (
            <div className="button-row" style={{ alignItems: 'center', justifyContent: 'space-between', marginTop: '0.5rem' }}>
              <small className="muted">
                {[detailAsset ? 'Kit: ' + kitLabel(detailAsset) : '', detailSite ? 'Site: ' + detailSite.name : ''].filter(Boolean).join(' · ')}
              </small>
              {canExecuteWork && (
                <Link
                  className="button button-light"
                  to={
                    '/workspace/capabilities/FIELD_SERVICE?start=1&customerId=' +
                    encodeURIComponent(detail.account.customer_id) +
                    (detail.account.asset_id ? '&assetId=' + encodeURIComponent(detail.account.asset_id) : '') +
                    (detail.account.site_id ? '&siteId=' + encodeURIComponent(detail.account.site_id) : '')
                  }
                >
                  <Wrench size={14} aria-hidden="true" /> Book swap / repair visit
                </Link>
              )}
            </div>
          )}

          {canWrite && ['AWAITING_DEPOSIT', 'ACTIVE'].includes(detail.account.status) && (
            <div className="two-fields">
              <form className="panel form-stack" onSubmit={submitPayment}>
                <h3>Record a payment</h3>
                <label className="field-wrap">
                  <span className="field-label">Paste SMS or WhatsApp receipt (optional)</span>
                  <textarea
                    className="field"
                    rows={2}
                    value={pasteText}
                    placeholder="e.g. You have received ZMW 175.00 from 0966..."
                    onChange={event => handleDetailPaste(event.target.value)}
                  />
                </label>
                {detailParsed && (detailParsed.amount !== null || detailParsed.reference) && (
                  <small className="muted">
                    Detected: {[detailParsed.provider !== 'UNKNOWN' ? providerLabel(detailParsed.provider) : '', detailParsed.amount !== null ? money(detailParsed.amount, detailParsed.currency || detail.account.currency) : '', detailParsed.reference ? 'Ref ' + detailParsed.reference : ''].filter(Boolean).join(' · ')}
                  </small>
                )}
                {detailPresets.length > 0 && (
                  <div className="button-row" aria-label="Quick amount presets">
                    {detailPresets.map(preset => (
                      <button
                        key={preset.label}
                        type="button"
                        className="button button-light"
                        onClick={() => setAmount(String(preset.amount))}
                      >
                        {preset.label} ({money(preset.amount, detail.account.currency)})
                      </button>
                    ))}
                  </div>
                )}
                <Field label={'Amount (' + detail.account.currency + ')'} type="number" value={amount} onChange={setAmount} required />
                <Field label="Mobile money or receipt reference" value={reference} onChange={setReference} placeholder="Stops the same payment being recorded twice" />
                {detailProjection && (
                  <small className="muted">
                    {detailProjection.paysOffAccount
                      ? 'Pays off this account completely.'
                      : detailProjection.activatesKit
                        ? `Activates kit with ${detailProjection.daysAdded} days.`
                        : detailProjection.statusAfter === 'AWAITING_DEPOSIT'
                          ? `${money(Math.max(0, Number(detail.account.deposit_amount) - Number(detail.account.amount_paid) - Number(amount)), detail.account.currency)} more needed to reach the deposit.`
                          : `Adds ${detailProjection.daysAdded} ${detailProjection.daysAdded === 1 ? 'day' : 'days'}${detailProjection.newPaidUntil ? ' · paid up to ' + new Date(detailProjection.newPaidUntil).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}.`}
                  </small>
                )}
                <button className="button button-dark" disabled={saving}>Record payment</button>
              </form>
              <form className="panel form-stack" onSubmit={submitToken}>
                <h3>Record a token sent</h3>
                <p className="muted">Keep only the last few characters. The full code stays in your PAYGo provider.</p>
                <Field label="Last characters of the token" value={tokenHint} onChange={setTokenHint} required placeholder="e.g. …4821" />
                <div className="two-fields">
                  <Field label="Days" type="number" value={tokenDays} onChange={setTokenDays} />
                  <label className="field-wrap">
                    <span className="field-label">Sent by</span>
                    <select className="field" value={deliveredVia} onChange={event => setDeliveredVia(event.target.value)}>
                      <option value="SMS">SMS</option>
                      <option value="WHATSAPP">WhatsApp</option>
                      <option value="CALL">Phone call</option>
                      <option value="IN_PERSON">In person</option>
                      <option value="PROVIDER">PAYGo provider</option>
                    </select>
                  </label>
                </div>
                <button className="button button-dark" disabled={saving}>Record token</button>
              </form>
            </div>
          )}

          <h3>Payments</h3>
          {detail.payments.length === 0 ? (
            <p className="muted">No payments yet.</p>
          ) : (
            <div className="native-record-list">
              {detail.payments.map(payment => (
                <article key={payment.id}>
                  <div className="native-record-copy">
                    <b>{money(payment.amount, payment.currency)} · {new Date(payment.received_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</b>
                    <small>
                      {payment.payment_reference || 'No reference'} · {Number(payment.days_bought)} days
                      {payment.paid_until_after ? ' · paid up to ' + new Date(payment.paid_until_after).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''} ·{' '}
                      {statusLabels[payment.status_after] || payment.status_after}
                    </small>
                  </div>
                </article>
              ))}
            </div>
          )}

          <h3>Tokens</h3>
          {detail.tokens.length === 0 ? (
            <p className="muted">No tokens recorded.</p>
          ) : (
            <div className="native-record-list">
              {detail.tokens.map(token => (
                <article key={token.id}>
                  <div className="native-record-copy">
                    <b>{token.token_hint}{token.days ? ' · ' + token.days + ' days' : ''}</b>
                    <small>{token.delivered_via.replace('_', ' ').toLowerCase()} · {new Date(token.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
                  </div>
                </article>
              ))}
            </div>
          )}

          {canWrite && ['AWAITING_DEPOSIT', 'ACTIVE'].includes(detail.account.status) && (
            <details>
              <summary>Repossess or cancel</summary>
              <form className="panel form-stack" onSubmit={submitClose}>
                <label className="field-wrap">
                  <span className="field-label">What happened</span>
                  <select className="field" value={closeStatus} onChange={event => setCloseStatus(event.target.value)}>
                    <option value="REPOSSESSED">Device repossessed</option>
                    <option value="CANCELLED">Account cancelled</option>
                  </select>
                </label>
                <Field label="Reason" value={closeReason} onChange={setCloseReason} required placeholder="e.g. No payment for 90 days; device collected" />
                <button className="button button-dark" disabled={saving}>Close account</button>
              </form>
            </details>
          )}
        </section>
      )}

      {/* Kits & stock collapsible overview */}
      {(permissions.includes('asset.read') || canReadStock) && <section className="native-capability-section">
        <details>
          <summary style={{ cursor: 'pointer', fontWeight: 650 }}>
            Kits &amp; stock ({deployedKitsCount} deployed · {unassignedKits.length} unassigned)
          </summary>
          <div className="form-stack" style={{ marginTop: '0.75rem' }}>
            {assets.length === 0 ? (
              <p className="muted">No kits or devices registered yet.</p>
            ) : (
              <div className="paygo-kit-grid">
                {assets.slice(0, 12).map(asset => {
                  const account = allAccounts.find(item => item.asset_id === asset.id && !['REPOSSESSED', 'CANCELLED'].includes(item.status));
                  return (
                    <div key={asset.id} className="paygo-kit-card">
                      <b>{asset.asset_type}{asset.model ? ' · ' + asset.model : ''}</b>
                      <small>{asset.serial_number ? 'SN ' + asset.serial_number : 'No serial number'}</small>
                      <small>
                        {account
                          ? `Assigned to ${account.account_number} · ${account.customer?.name || customerName(account.customer_id) || 'Customer'}`
                          : 'Unassigned — ready for agent or customer'}
                      </small>
                    </div>
                  );
                })}
              </div>
            )}
            {stockProducts.length > 0 && (
              <>
                <h3 style={{ margin: '0.5rem 0 0' }}>In stock</h3>
                <div className="paygo-kit-grid">
                  {stockProducts.slice(0, 8).map(product => (
                    <div key={product.id} className="paygo-kit-card">
                      <b>{product.name}</b>
                      <small>{product.sku} · {product.onHand} {product.unit} on hand{product.low ? ' · Low stock' : ''}</small>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </details>
      </section>}

      {canWrite && (
        <section className="native-capability-section">
          <header>
            <div>
              <div className="eyebrow">START AN ACCOUNT</div>
              <h2>Open an account</h2>
            </div>
          </header>
          {plans.filter(plan => plan.status === 'ACTIVE').length === 0 ? (
            <p className="muted">Add a plan first.</p>
          ) : (
            <form className="panel form-stack" onSubmit={submitAccount}>
              <div className="two-fields">
                <label className="field-wrap">
                  <span className="field-label">Customer *</span>
                  <select className="field" required value={customerId} onChange={event => { setCustomerId(event.target.value); setAssetId(''); }}>
                    <option value="">Choose a customer</option>
                    {customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
                  </select>
                </label>
                <label className="field-wrap">
                  <span className="field-label">Plan *</span>
                  <select className="field" required value={planId} onChange={event => setPlanId(event.target.value)}>
                    <option value="">Choose a plan</option>
                    {plans.filter(plan => plan.status === 'ACTIVE').map(plan => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} · {money(plan.deposit_amount, plan.currency)} deposit · {money(plan.daily_rate, plan.currency)}/day
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="two-fields">
                <label className="field-wrap">
                  <span className="field-label">Site</span>
                  <select className="field" value={siteId} onChange={event => { setSiteId(event.target.value); setAssetId(''); }}>
                    <option value="">No site</option>
                    {sites.filter(site => !customerId || !site.customer_id || site.customer_id === customerId).map(site => (
                      <option key={site.id} value={site.id}>{site.name}</option>
                    ))}
                  </select>
                </label>
                <label className="field-wrap">
                  <span className="field-label">Device</span>
                  <select className="field" value={assetId} onChange={event => setAssetId(event.target.value)}>
                    <option value="">No device yet</option>
                    {deviceChoices.map(asset => (
                      <option key={asset.id} value={asset.id}>{asset.asset_type} {asset.serial_number ? '· ' + asset.serial_number : ''}</option>
                    ))}
                  </select>
                </label>
              </div>
              <Field label="Account number" value={accountNumber} onChange={setAccountNumber} placeholder="Leave blank to number it automatically" />
              <button className="button button-dark" disabled={saving}>Open account</button>
            </form>
          )}
          {plans.some(plan => plan.status === 'ACTIVE') && (
            <details>
              <summary>Import existing accounts from a spreadsheet</summary>
              <div className="panel form-stack">
                <p className="muted">
                  Moving from Excel or another system? Choose the account list you already use, with columns such as Account number, Customer, Phone, Plan, Amount paid, Paid until and Device serial. Customers are matched by phone or added; the plan must match one of your plan names. The amount paid becomes an opening balance and the paid-up date is kept as it is.
                </p>
                <label className="field-wrap">
                  <span className="field-label">Excel or CSV file</span>
                  <input className="field" type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => void chooseSheet(event.target.files?.[0])} />
                </label>
                {sheet && (
                  <>
                    <p><strong>{sheet.rows.length} accounts</strong> in {sheet.fileName}</p>
                    {sheet.problems.length > 0 ? (
                      <div className="notice" role="alert">
                        <ul>{sheet.problems.slice(0, 8).map(problem => <li key={problem}>{problem}</li>)}</ul>
                      </div>
                    ) : (
                      <div className="native-record-list">
                        {sheet.rows.slice(0, 5).map((row, index) => (
                          <article key={index}>
                            <div className="native-record-copy">
                              <b>{row.accountNumber} · {row.customerName || row.phone}</b>
                              <small>{row.planName} · paid {row.amountPaid || '0'}{row.paidUntil ? ' · paid up to ' + row.paidUntil : ''}</small>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                    <button className="button button-dark" type="button" disabled={saving || sheet.problems.length > 0} onClick={() => void runImport()}>
                      {saving ? 'Importing…' : 'Import ' + sheet.rows.length + ' accounts'}
                    </button>
                  </>
                )}
                {importResults && (
                  <div className="native-record-list" aria-live="polite">
                    {importResults.filter(item => item.error).map(item => (
                      <article key={item.row}>
                        <div className="native-record-copy">
                          <b>Row {item.row + 1}{item.accountNumber ? ' · ' + item.accountNumber : ''}</b>
                          <small>{item.error}</small>
                        </div>
                      </article>
                    ))}
                    {importResults.every(item => !item.error) && <p className="muted">Every account was imported.</p>}
                  </div>
                )}
              </div>
            </details>
          )}
        </section>
      )}

      <section className="native-capability-section">
        <header>
          <div>
            <div className="eyebrow">WHAT CUSTOMERS SIGN UP TO</div>
            <h2>Plans</h2>
          </div>
        </header>
        {plans.length === 0 ? (
          <p className="muted">No plans yet.</p>
        ) : (
          <div className="native-record-list">
            {plans.map(plan => (
              <article key={plan.id}>
                <div className="native-record-copy">
                  <b>{plan.name}{plan.status === 'ARCHIVED' ? ' · Archived' : ''}</b>
                  <small>
                    {money(plan.deposit_amount, plan.currency)} deposit with {plan.deposit_days} days ·{' '}
                    {money(plan.daily_rate, plan.currency)} a day · {money(plan.full_price, plan.currency)} to own
                  </small>
                </div>
              </article>
            ))}
          </div>
        )}
        {canWrite && (
          <details>
            <summary>Add a plan</summary>
            <form className="panel form-stack" onSubmit={submitPlan}>
              <Field label="Plan name" value={planName} onChange={setPlanName} required placeholder="e.g. Home 80 W, 12 months" />
              <div className="two-fields">
                <Field label="Deposit (ZMW)" type="number" value={deposit} onChange={setDeposit} required />
                <Field label="Days included with the deposit" type="number" value={depositDays} onChange={setDepositDays} />
              </div>
              <div className="two-fields">
                <Field label="Price per day (ZMW)" type="number" value={dailyRate} onChange={setDailyRate} required />
                <Field label="Full price to own (ZMW)" type="number" value={fullPrice} onChange={setFullPrice} required />
              </div>
              <button className="button button-dark" disabled={saving}>Save plan</button>
            </form>
          </details>
        )}
      </section>

      <QuickPaymentSheet
        open={quickPayOpen}
        organizationName={organizationName}
        accounts={allAccounts}
        initialAccountId={quickPayAccountId}
        onClose={() => setQuickPayOpen(false)}
        onSaved={({ accountId }) => {
          void load();
          if (detail && detail.account.id === accountId) {
            void openDetail(accountId);
          }
        }}
      />
    </div>
  );
}

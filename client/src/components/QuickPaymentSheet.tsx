import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { CheckCircle2, Copy, KeyRound, Mic, MicOff, X } from 'lucide-react';
import {
  getPaygoSummary,
  recordPaygoPayment,
  recordPaygoToken,
  type PaygoAccount,
  type PaygoPayment,
} from '@/lib/operational-api';
import {
  PAYMENT_METHOD_OPTIONS,
  buildCustomerPaymentReceiptText,
  matchPaygoAccountId,
  parseMobileMoneyMessage,
  projectPaygoPayment,
  providerLabel,
  suggestPaygoPresets,
  type MobileMoneyProvider,
} from '@/lib/mobile-money-parser';
import './quick-payment.css';

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

type Props = {
  open: boolean;
  organizationName: string;
  accounts?: PaygoAccount[];
  initialAccountId?: string;
  onClose: () => void;
  onSaved: (info: { accountId: string; payment: PaygoPayment }) => void;
};

const fmtMoney = (value: number | string, currency = 'ZMW') =>
  `${currency} ${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function QuickPaymentSheet({
  open,
  organizationName,
  accounts: providedAccounts,
  initialAccountId,
  onClose,
  onSaved,
}: Props) {
  const [loadedAccounts, setLoadedAccounts] = useState<PaygoAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [accountSearch, setAccountSearch] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState(initialAccountId || '');
  const [pasteText, setPasteText] = useState('');
  const [method, setMethod] = useState<Exclude<MobileMoneyProvider, 'UNKNOWN'>>('MTN_MOMO');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [paymentRequestId, setPaymentRequestId] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState('');
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  // Success + immediate unlock token step
  const [savedResult, setSavedResult] = useState<{
    account: PaygoAccount;
    payment: PaygoPayment;
    methodLabel: string;
  } | null>(null);
  const [tokenHint, setTokenHint] = useState('');
  const [deliveredVia, setDeliveredVia] = useState('WHATSAPP');
  const [tokenRequestId, setTokenRequestId] = useState(() => crypto.randomUUID());
  const [tokenSaved, setTokenSaved] = useState(false);
  const [savingToken, setSavingToken] = useState(false);

  const accounts = useMemo(() => {
    const source = providedAccounts ?? loadedAccounts;
    return source
      .filter(acc => ['AWAITING_DEPOSIT', 'ACTIVE'].includes(acc.status))
      .sort((a, b) => {
        const score = (acc: PaygoAccount) => (acc.outOfCredit ? 0 : acc.status === 'AWAITING_DEPOSIT' ? 1 : 2);
        return score(a) - score(b);
      });
  }, [providedAccounts, loadedAccounts]);

  // Reset only when the sheet opens. The accounts list refreshes after a save, and resetting then would hide the result.
  const hasProvidedAccounts = Boolean(providedAccounts);
  useEffect(() => {
    if (!open) return;
    setError('');
    setVoiceNote('');
    setSavedResult(null);
    setTokenSaved(false);
    setTokenHint('');
    setPasteText('');
    setAmount('');
    setReference('');
    setAccountSearch('');
    setPaymentRequestId(crypto.randomUUID());
    setTokenRequestId(crypto.randomUUID());
    if (initialAccountId) setSelectedAccountId(initialAccountId);
    else if (!hasProvidedAccounts) setSelectedAccountId('');

    if (!hasProvidedAccounts) {
      let active = true;
      setLoadingAccounts(true);
      setLoadError('');
      getPaygoSummary()
        .then(res => {
          if (!active) return;
          setLoadedAccounts(res.accounts || []);
        })
        .catch(err => {
          if (active) setLoadError(err instanceof Error ? err.message : 'Could not load PAYGo accounts.');
        })
        .finally(() => {
          if (active) setLoadingAccounts(false);
        });
      return () => {
        active = false;
      };
    }
  }, [open, initialAccountId, hasProvidedAccounts]);

  useEffect(() => {
    if (!open) return;
    if (initialAccountId) {
      setSelectedAccountId(initialAccountId);
    } else if (!selectedAccountId && accounts.length === 1) {
      setSelectedAccountId(accounts[0].id);
    }
  }, [open, initialAccountId, selectedAccountId, accounts]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        recognitionRef.current?.stop();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      recognitionRef.current?.stop();
    };
  }, [open, onClose]);

  const parsed = useMemo(() => parseMobileMoneyMessage(pasteText), [pasteText]);

  const applyParsedMessage = (text: string) => {
    setPasteText(text);
    const result = parseMobileMoneyMessage(text);
    if (result.amount !== null) setAmount(String(result.amount));
    if (result.reference) setReference(result.reference);
    if (result.provider !== 'UNKNOWN') setMethod(result.provider);
    if (!initialAccountId) {
      const matchedId = matchPaygoAccountId(accounts, result);
      if (matchedId) setSelectedAccountId(matchedId);
    }
  };

  const toggleVoice = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const SpeechCtor = (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (typeof SpeechCtor !== 'function') {
      setVoiceNote('Voice dictation is unavailable in this browser. Paste the SMS text or type the amount below.');
      return;
    }
    setVoiceNote('');
    const recognition = new (SpeechCtor as new () => SpeechRecognitionLike)();
    recognition.lang = 'en-GB';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = event => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        const nextText = pasteText ? `${pasteText} ${transcript}` : transcript;
        applyParsedMessage(nextText);
      }
    };
    recognition.onerror = () => {
      setVoiceNote('Could not capture voice right now. Paste the SMS or type below.');
      setListening(false);
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
      setVoiceNote('Could not start microphone.');
    }
  };

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(acc =>
      `${acc.account_number} ${acc.customer?.name || ''} ${acc.customer?.phone || ''}`.toLowerCase().includes(q),
    );
  }, [accounts, accountSearch]);

  const selectedAccount = useMemo(
    () => accounts.find(acc => acc.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  );

  const presets = useMemo(
    () => (selectedAccount ? suggestPaygoPresets(selectedAccount) : []),
    [selectedAccount],
  );

  const projection = useMemo(() => {
    const num = Number(amount);
    if (!selectedAccount || !Number.isFinite(num) || num <= 0) return null;
    return projectPaygoPayment(selectedAccount, num);
  }, [selectedAccount, amount]);

  const submitPayment = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedAccount) {
      setError('Choose a customer PAYGo account first.');
      return;
    }
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      setError('Enter a payment amount greater than zero.');
      return;
    }
    const methodLabel = providerLabel(method);
    const cleanedRef = reference.trim() || '';
    const refToSend = cleanedRef || undefined;

    setSaving(true);
    setError('');
    try {
      const response = await recordPaygoPayment(selectedAccount.id, {
        id: paymentRequestId,
        amount: num,
        ...(refToSend ? { reference: refToSend } : {}),
      });
      toast.success(`Payment saved: ${Number(response.payment.days_bought)} days added.`);
      setSavedResult({ account: selectedAccount, payment: response.payment, methodLabel });
      onSaved({ accountId: selectedAccount.id, payment: response.payment });
      setPaymentRequestId(crypto.randomUUID());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record payment. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const submitToken = async (event: FormEvent) => {
    event.preventDefault();
    if (!savedResult || !/^\d{4}$/.test(tokenHint.trim())) { setError('Enter only the last four digits of the token already delivered.'); return; }
    setSavingToken(true);
    setError('');
    try {
      await recordPaygoToken(savedResult.account.id, {
        id: tokenRequestId,
        tokenHint: `…${tokenHint.trim()}`,
        deliveredVia,
        days: Number(savedResult.payment.days_bought || 0) || undefined,
        paymentId: savedResult.payment.id,
      });
      setTokenSaved(true);
      toast.success('Unlock token recorded.');
      setTokenRequestId(crypto.randomUUID());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record token.');
    } finally {
      setSavingToken(false);
    }
  };

  if (!open) return null;

  const receiptText = savedResult
    ? buildCustomerPaymentReceiptText({
        businessName: organizationName,
        customerName: savedResult.account.customer?.name || 'Customer',
        accountNumber: savedResult.account.account_number,
        amount: Number(savedResult.payment.amount),
        currency: savedResult.payment.currency || savedResult.account.currency,
        daysAdded: Number(savedResult.payment.days_bought || 0),
        paidUntil: savedResult.payment.paid_until_after,
        tokenHint: tokenSaved ? `…${tokenHint.trim()}` : undefined,
        receivedAt: savedResult.payment.received_at,
        reference: savedResult.payment.payment_reference,
        paysOff: savedResult.payment.status_after === 'PAID_OFF',
      })
    : '';

  const copyReceipt = async () => {
    try {
      await navigator.clipboard.writeText(receiptText);
      toast.success('Acknowledgement copied. Delivery is not tracked by Enerlectra.');
    } catch {
      toast.error('Could not copy automatically. Select the text below to copy.');
    }
  };

  return (
    <div
      className="quick-pay-backdrop"
      role="presentation"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="quick-pay-sheet" role="dialog" aria-modal="true" aria-labelledby="quick-pay-title">
        <div className="quick-pay-head">
          <div>
            <h2 id="quick-pay-title">
              {savedResult ? 'Payment recorded' : 'Record mobile-money or cash payment'}
            </h2>
            <p>
              {savedResult
                ? `${savedResult.account.account_number} · ${savedResult.account.customer?.name || 'Customer'}`
                : 'Paste the SMS confirmation, speak it, or tap a quick amount.'}
            </p>
          </div>
          <button type="button" className="quick-pay-close" aria-label="Close payment recorder" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {!savedResult ? (
          <form className="form-stack" onSubmit={submitPayment}>
            <div className="quick-pay-paste-box">
              <div className="quick-pay-paste-head">
                <label htmlFor="quick-pay-sms">Paste SMS, WhatsApp text, or speak</label>
                <button
                  type="button"
                  className={`quick-pay-voice-btn${listening ? ' is-listening' : ''}`}
                  onClick={toggleVoice}
                >
                  {listening ? <MicOff size={15} /> : <Mic size={15} />}
                  {listening ? 'Stop listening' : 'Speak payment'}
                </button>
              </div>
              <textarea
                id="quick-pay-sms"
                className="field textarea"
                rows={2}
                value={pasteText}
                onChange={event => applyParsedMessage(event.target.value)}
                placeholder="e.g. You have received ZMW 175.00 from 0966500605 Mutale Logistics. Ref: AM-2026-994120"
              />
              {voiceNote && <small className="muted">{voiceNote}</small>}
              {pasteText.trim() && (parsed.amount !== null || parsed.reference || parsed.provider !== 'UNKNOWN') && (
                <p className="quick-pay-parsed-note" role="status">
                  <CheckCircle2 size={14} aria-hidden="true" />
                  Detected:{' '}
                  {[
                    parsed.amount !== null ? `${parsed.currency || 'ZMW'} ${parsed.amount}` : '',
                    parsed.provider !== 'UNKNOWN' ? providerLabel(parsed.provider) : '',
                    parsed.reference ? `Ref ${parsed.reference}` : '',
                    parsed.payerName || parsed.payerPhone || '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>

            {!initialAccountId && (
              <div className="form-stack" style={{ gap: 8 }}>
                <label className="field-wrap">
                  <span className="field-label">Customer PAYGo account</span>
                  <input
                    className="field"
                    value={accountSearch}
                    onChange={event => setAccountSearch(event.target.value)}
                    placeholder="Filter by name, phone or account number"
                  />
                </label>
                {loadingAccounts ? (
                  <p className="muted" role="status">Loading PAYGo accounts…</p>
                ) : loadError ? (
                  <p className="quick-pay-error" role="alert">{loadError}</p>
                ) : filteredAccounts.length === 0 ? (
                  <p className="muted">No open PAYGo accounts found. This form is for PAYGo payments. For an invoice, open it in <Link to="/workspace/capabilities/SALES" onClick={onClose}>Quotes and invoices</Link>.</p>
                ) : (
                  <div className="quick-pay-account-list" role="group" aria-label="Choose PAYGo account">
                    {filteredAccounts.slice(0, 6).map(acc => (
                      <button
                        key={acc.id}
                        type="button"
                        className="quick-pay-account-btn"
                        aria-pressed={selectedAccountId === acc.id}
                        onClick={() => setSelectedAccountId(acc.id)}
                      >
                        <span>
                          <strong>{acc.customer?.name || 'Customer'} · {acc.account_number}</strong>
                          <small>
                            {acc.customer?.phone || 'No phone'} · {fmtMoney(acc.daily_rate, acc.currency)}/day
                          </small>
                        </span>
                        <span className={`quick-pay-account-tag${acc.outOfCredit ? ' is-urgent' : ''}`}>
                          {acc.outOfCredit
                            ? 'Out of credit'
                            : acc.status === 'AWAITING_DEPOSIT'
                              ? 'Needs deposit'
                              : `${acc.daysLeft ?? 0}d left`}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="form-stack" style={{ gap: 8 }}>
              <span className="field-label">Payment method</span>
              <div className="quick-pay-methods" role="group" aria-label="Payment method">
                {PAYMENT_METHOD_OPTIONS.map(option => (
                  <button
                    key={option.key}
                    type="button"
                    className="quick-pay-chip"
                    aria-pressed={method === option.key}
                    onClick={() => setMethod(option.key)}
                  >
                    {option.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            {selectedAccount && presets.length > 0 && (
              <div className="form-stack" style={{ gap: 8 }}>
                <span className="field-label">Quick amount</span>
                <div className="quick-pay-presets" role="group" aria-label="Preset amounts">
                  {presets.map(preset => (
                    <button
                      key={preset.label}
                      type="button"
                      className="quick-pay-chip"
                      aria-pressed={Number(amount) === preset.amount}
                      onClick={() => setAmount(String(preset.amount))}
                    >
                      {preset.label}
                      <small>{fmtMoney(preset.amount, selectedAccount.currency)}</small>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="two-fields">
              <label className="field-wrap">
                <span className="field-label">Amount ({selectedAccount?.currency || 'ZMW'}) *</span>
                <input
                  className="field"
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  value={amount}
                  onChange={event => setAmount(event.target.value)}
                  placeholder="0.00"
                />
              </label>
              <label className="field-wrap">
                <span className="field-label">Receipt / MoMo reference</span>
                <input
                  className="field"
                  value={reference}
                  onChange={event => setReference(event.target.value)}
                  placeholder={method === 'CASH' ? 'Auto-numbered if blank' : 'Stops double entry'}
                />
              </label>
            </div>

            {projection && selectedAccount && (
              <div className="quick-pay-projection" aria-live="polite">
                <strong>
                  {projection.paysOffAccount
                    ? 'Pays off the full account!'
                    : projection.activatesKit
                      ? `Activates kit · +${projection.daysAdded} days`
                      : projection.statusAfter === 'AWAITING_DEPOSIT'
                        ? `Part deposit · ${fmtMoney(Math.max(0, Number(selectedAccount.deposit_amount) - Number(selectedAccount.amount_paid) - Number(amount)), selectedAccount.currency)} more needed to activate`
                        : `+${projection.daysAdded} day${projection.daysAdded === 1 ? '' : 's'} added`}
                </strong>
                <span>
                  {projection.newPaidUntil
                    ? `Paid up to ${new Date(projection.newPaidUntil).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · `
                    : ''}
                  {fmtMoney(projection.remainingAfter, selectedAccount.currency)} left to own
                </span>
              </div>
            )}

            {error && <p className="quick-pay-error" role="alert">{error}</p>}

            <div className="quick-pay-actions">
              <button type="submit" className="button button-dark" disabled={saving || !selectedAccount || !(Number(amount) > 0)}>
                {saving ? 'Saving payment…' : 'Save payment'}
              </button>
              <button type="button" className="button button-light" onClick={onClose}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="form-stack">
            <div className="quick-pay-success-card" role="status">
              <div className="quick-pay-success-title">
                <CheckCircle2 size={20} aria-hidden="true" />
                {fmtMoney(savedResult.payment.amount, savedResult.payment.currency)} recorded by staff
              </div>
              <p className="m-0">
                <strong>{Number(savedResult.payment.days_bought || 0)} days added.</strong>{' '}
                {savedResult.payment.status_after === 'PAID_OFF'
                  ? 'This account is now paid off.'
                  : savedResult.payment.paid_until_after
                    ? `Paid up to ${new Date(savedResult.payment.paid_until_after).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`
                    : 'Deposit progress updated.'}
              </p>
              <p className="muted">Not verified against a provider record. The selected method is a note for this screen only.</p>
              <p className="quick-pay-receipt-box">{receiptText}</p>
              <div className="quick-pay-actions">
                <button type="button" className="button button-light" onClick={() => void copyReceipt()}>
                  <Copy size={15} /> Copy acknowledgement (not tracked)
                </button>
              </div>
            </div>

            {!tokenSaved ? (
              <form className="quick-pay-token-box" onSubmit={submitToken}>
                <h3><KeyRound size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} />Log unlock token sent (optional)</h3>
                <div className="two-fields">
                  <label className="field-wrap">
                    <span className="field-label">Last digits of token</span>
                    <input
                      className="field"
                      value={tokenHint}
                      onChange={event => setTokenHint(event.target.value.replace(/\D/g, '').slice(0, 4))}
                      inputMode="numeric" maxLength={4} pattern="[0-9]{4}"
                      placeholder="e.g. 4821"
                      required
                    />
                  </label>
                  <label className="field-wrap">
                    <span className="field-label">Sent via</span>
                    <select className="field" value={deliveredVia} onChange={event => setDeliveredVia(event.target.value)}>
                      <option value="WHATSAPP">WhatsApp</option>
                      <option value="SMS">SMS</option>
                      <option value="IN_PERSON">In person</option>
                      <option value="CALL">Phone call</option>
                      <option value="PROVIDER">PAYGo provider</option>
                    </select>
                  </label>
                </div>
                {error && <p className="quick-pay-error" role="alert">{error}</p>}
                <div className="quick-pay-actions">
                  <button type="submit" className="button button-dark" disabled={savingToken || !/^\d{4}$/.test(tokenHint.trim())}>
                    {savingToken ? 'Saving token…' : 'Record token'}
                  </button>
                  <button type="button" className="button button-light" onClick={onClose}>
                    Done
                  </button>
                </div>
              </form>
            ) : (
              <div className="quick-pay-actions">
                <button type="button" className="button button-dark" onClick={onClose}>
                  Done
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

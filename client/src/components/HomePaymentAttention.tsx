import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, CreditCard } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiGet } from '@/lib/api';

type Item = { id: string; area: 'PAYMENT_RECONCILIATION' | 'CUSTOMER_SUPPORT'; label: string };

export default function HomePaymentAttention({ organizationId, heading = 'Payments and tokens to check' }: { organizationId: string; heading?: string }) {
  const [rows, setRows] = useState<Item[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt(n => n + 1), []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setFailed(false);
    setRows([]);
    apiGet<{ organizationId: string; rows: Item[] }>('/capability-operations/payment-attention', undefined, controller.signal)
      .then(result => {
        if (active && result.organizationId === organizationId && Array.isArray(result.rows)) {
          setRows(result.rows);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => { active = false; controller.abort(); };
  }, [organizationId, attempt]);

  if (failed) {
    return (
      <section className="home-facelift-lead-section" aria-labelledby="home-payments-check">
        <h2 id="home-payments-check">{heading}</h2>
        <p role="alert" className="home-facelift-note">
          Could not check pending payments right now.{' '}
          <button type="button" className="home-facelift-text-button" onClick={retry}>
            Try again
          </button>
        </p>
      </section>
    );
  }

  if (!rows.length) return null;

  return (
    <section className="home-facelift-lead-section" aria-labelledby="home-payments-check">
      <h2 id="home-payments-check">{heading}</h2>
      <ul className="home-facelift-list">
        {rows.map(item => (
          <li key={item.area + item.id}>
            <Link
              className="home-facelift-row"
              to={'/workspace/capabilities/' + item.area + '?recordId=' + encodeURIComponent(item.id)}
            >
              <CreditCard size={18} aria-hidden="true" />
              <span>
                <strong>{item.label}</strong>
                <small>{item.area === 'PAYMENT_RECONCILIATION' ? 'Compare with bank or mobile-money statement' : 'Customer payment question waiting'}</small>
              </span>
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

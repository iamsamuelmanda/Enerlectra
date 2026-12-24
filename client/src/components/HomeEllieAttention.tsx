import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { apiGet } from '@/lib/api';

type AttentionItem = { id: string; workId: string; title: string; href: string; reason: string; nextStep: string; detectedAt: string };
type AttentionResponse = { organizationId: string; items: AttentionItem[] };

export default function HomeEllieAttention({ organizationId, renderFallback }: { organizationId: string; renderFallback?: (observedWorkIds: ReadonlySet<string>) => ReactNode }) {
  const [result, setResult] = useState<AttentionResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      try {
        const next = await apiGet<AttentionResponse>('/intelligence/ellie/home-attention');
        if (!cancelled && request === revision && next.organizationId === organizationId) setResult(next);
      } catch {
        // Optional intelligence must not block or replace the normal work list.
        if (!cancelled && request === revision) setResult(null);
      }
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisibility);
    void refresh();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [organizationId]);

  const items = result?.organizationId === organizationId ? result.items : [];
  return <>
  {renderFallback?.(new Set(items.map(item => item.workId)))}
  {items.length > 0 && <section className="home-section" aria-label="Ellie follow-up">
    <div className="home-section-heading"><div><span className="home-overline">ELLIE FOLLOW-UP</span><h2>Changes worth reviewing</h2></div></div>
    <div className="home-record-list">
      {items.map(item => <Link key={item.id} to={item.href} className="home-record-row">
        <span className="home-record-indicator"/><span><strong>{item.title}</strong><small>{item.reason} · {item.nextStep}</small></span>
        <span className="home-record-status">Open record</span><ArrowUpRight aria-hidden="true" size={16}/>
      </Link>)}
    </div>
  </section>}
  </>;
}

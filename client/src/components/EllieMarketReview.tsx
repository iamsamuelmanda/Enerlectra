import { useState } from 'react';
import { apiGet } from '@/lib/api';
import './EllieMarketReview.css';

type MarketReview = {
  organizationId: string;
  checkedOn: string;
  items: Array<{
    id: string;
    title: string;
    finding: string;
    explanation: string;
    nextStep: string;
    sources: Array<{ label: string; url: string }>;
  }>;
};

export default function EllieMarketReview({ organizationId }: { organizationId: string }) {
  const [review, setReview] = useState<MarketReview | null>(null);
  const [working, setWorking] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  async function load() {
    if (working) return;
    setWorking(true);
    setUnavailable(false);
    try {
      const result = await apiGet<MarketReview>('/intelligence/ellie/market-review');
      if (result.organizationId !== organizationId) throw new Error('Organisation changed');
      setReview(result);
    } catch {
      setUnavailable(true);
    } finally {
      setWorking(false);
    }
  }

  return (
    <details className="ellie-market-review" onToggle={event => {
      if (event.currentTarget.open && !review && !working && !unavailable) void load();
    }}>
      <summary>Review Zambia market evidence</summary>
      {working && <p role="status">Opening the source review…</p>}
      {unavailable && <p role="alert">Couldn’t open the review. <button type="button" onClick={() => void load()}>Try again</button></p>}
      {review && <div>
        <p>Selected sources checked on <time dateTime={review.checkedOn}>{new Intl.DateTimeFormat('en-ZM', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(review.checkedOn))}</time>. This is not a live feed.</p>
        <ul>{review.items.map(item => <li key={item.id}>
          <strong>{item.title}</strong>
          <p>{item.finding} {item.explanation}</p>
          <p>{item.nextStep}</p>
          <ul>{item.sources.map(source => <li key={source.url}>
            <a href={source.url} target="_blank" rel="noopener noreferrer">{source.label} (opens in a new tab)</a>
          </li>)}</ul>
        </li>)}</ul>
      </div>}
    </details>
  );
}

import { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ChevronDown, ChevronUp, Copy, Sparkles } from 'lucide-react';
import EllieFlowmark from './EllieFlowmark';

export type EllieDraftAction = {
  label: string;
  onApply: () => void;
};

type Props = {
  title: string;
  summary: string;
  draftText?: string;
  draftLabel?: string;
  actions?: EllieDraftAction[];
  askPrompt?: string;
  defaultOpen?: boolean;
};

/**
 * Compact, workflow-embedded Ellie helper grounded strictly in the visible record.
 * Never claims an external AI call ran; labels every draft clearly for user review.
 */
export default function EllieInlineHelper({
  title,
  summary,
  draftText,
  draftLabel = 'Draft message',
  actions = [],
  askPrompt,
  defaultOpen = false,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);

  const copyDraft = () => {
    if (!draftText) return;
    if (!navigator.clipboard?.writeText) {
      toast.error('Copy is unavailable in this browser. Select the text to copy it.');
      return;
    }
    void navigator.clipboard.writeText(draftText)
      .then(() => toast.success('Draft copied. Review before sending.'))
      .catch(() => toast.error('Could not copy draft. Select the text manually.'));
  };

  return (
    <aside
      aria-label="Ellie workflow helper"
      className="min-w-0 max-w-full overflow-hidden rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-2.5 text-sm text-slate-900"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="flex min-h-[36px] w-full items-center justify-between gap-2 text-left"
      >
        <span className="flex min-w-0 items-center gap-2">
          <EllieFlowmark compact className="h-5 w-5 shrink-0" />
          <span className="min-w-0">
            <strong className="block truncate text-[13px] font-semibold text-emerald-950">
              Ellie · {title}
            </strong>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-800">
          {open ? 'Hide' : 'Help'}
          {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        </span>
      </button>

      {open && (
        <div className="mt-2.5 space-y-2.5 border-t border-emerald-200/80 pt-2.5">
          <p className="m-0 text-[13px] leading-snug text-slate-800">{summary}</p>
          <p className="m-0 text-[11px] text-emerald-900/80">
            Prepared from this record only. Review before saving or sending.
          </p>

          {draftText && (
            <div className="space-y-1.5 rounded border border-emerald-200 bg-white p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  {draftLabel}
                </span>
                <button
                  type="button"
                  onClick={copyDraft}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800"
                >
                  <Copy size={12} aria-hidden="true" /> Copy
                </button>
              </div>
              <p className="m-0 whitespace-pre-wrap text-[13px] leading-snug text-slate-700 select-all">
                {draftText}
              </p>
            </div>
          )}

          {(actions.length > 0 || askPrompt) && (
            <div className="flex flex-wrap gap-2">
              {actions.map(action => (
                <button
                  key={action.label}
                  type="button"
                  onClick={action.onApply}
                  className="button button-light text-xs"
                >
                  <Sparkles size={13} aria-hidden="true" /> {action.label}
                </button>
              ))}
              {askPrompt && (
                <Link
                  to={'/workspace/ellie?prompt=' + encodeURIComponent(askPrompt)}
                  className="inline-flex min-h-[36px] items-center px-2 text-xs font-medium text-emerald-900 underline underline-offset-2"
                >
                  Open full Ellie chat
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

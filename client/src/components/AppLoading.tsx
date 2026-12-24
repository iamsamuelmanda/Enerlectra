import type { ReactNode } from 'react';

/**
 * The one screen shown while Enerlectra opens: the real logo and one message, from
 * checking the sign-in to finding the workspace, so it reads as a single step.
 */
export const OPENING_MESSAGE = 'Opening Enerlectra…';

export default function AppLoading({ message = OPENING_MESSAGE, children }: { message?: string; children?: ReactNode }) {
  return <main className="loading-screen" aria-live="polite">
    {/* Logo on the left; the name and the message stacked beside it, starting at the same edge. */}
    <div className="loading-brand">
      <span className="loading-logo" aria-hidden="true"><img src="/enerlectra-mark.svg" alt="" /></span>
      <span className="loading-text">
        <span className="loading-wordmark" aria-hidden="true">ENERLECTRA</span>
        <span role="status" className="loading-message">{message}</span>
      </span>
    </div>
    {children}
  </main>;
}

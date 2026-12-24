import type { KeyboardEvent } from 'react';

// Shared for the workspace and account menus. Escape restores the trigger;
// arrow keys follow the visual order without changing the selected workspace.
export function precisionMenuKeys(event: KeyboardEvent<HTMLDivElement>, close: () => void) {
  const trigger = event.currentTarget.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
  if (!items.length) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    trigger?.focus();
    return;
  }
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? (at + 1) % items.length
    : event.key === 'ArrowUp' ? (at <= 0 ? items.length - 1 : at - 1)
    : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
  if (next < 0) return;
  event.preventDefault();
  items[next]?.focus();
}

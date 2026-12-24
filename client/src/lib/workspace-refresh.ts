type WorkspaceRefresh = {
  visibility: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  path: string;
  isCurrentOrganization: () => boolean;
  refreshSituations: () => void;
  refreshWork: () => void;
  refreshCapabilities: () => void;
};

// Only recheck data owned by the active view. In particular, settings loaders
// also populate form fields and must not be run when returning to their tab.
export function refreshWorkspaceWhenVisible({
  visibility, path, isCurrentOrganization, refreshSituations, refreshWork, refreshCapabilities,
}: WorkspaceRefresh) {
  const home = path === '/workspace';
  const work = path.startsWith('/workspace/work/');
  const situation = path.startsWith('/workspace/situation/') || path.startsWith('/workspace/verify/');
  if (!home && !work && !situation) return;

  const refresh = () => {
    if (visibility.visibilityState !== 'visible' || !isCurrentOrganization()) return;
    if (situation || work) refreshSituations();
    if (work) refreshWork();
    if (home) refreshCapabilities();
  };
  visibility.addEventListener('visibilitychange', refresh);
  return () => visibility.removeEventListener('visibilitychange', refresh);
}

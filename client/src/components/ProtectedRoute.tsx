import AppLoading from './AppLoading';
import { INVITATION_PATH, pendingInvitation } from '../lib/invitation-recovery';
import {visitResumeSignInPath} from '../lib/service-visit-recovery';
import { Navigate,useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

interface ProtectedRouteProps {
  children?: React.ReactNode;
}

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { user, isLoading, checkFailed, retry } = useAuth();
  const {pathname,search}=useLocation();

  if (checkFailed) return <main className="loading-screen"><p role="alert">We couldn’t check your sign-in. Check your connection and try again.</p><button type="button" className="button button-dark" onClick={retry}>Retry sign-in check</button></main>;
  if (isLoading) {
    return <AppLoading/>;
  }

  if (!user) return <Navigate to={visitResumeSignInPath(pathname,search)} replace />;
  // Provider callbacks use the existing allowlisted landing page. The invitation
  // token remains in the initiating tab and never appears in the provider URL.
  if (pathname === '/workspace' && pendingInvitation()?.resume) return <Navigate to={INVITATION_PATH} replace />;
  return children ? <>{children}</> : <Navigate to="/workspace" replace />;
}

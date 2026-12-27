import { Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import SignIn, { AuthGate } from '@/pages/SignIn';
import Workspace from '@/pages/Workspace';
import { lazyScreen } from '@/lib/lazy-screen';
import AppLoading from '@/components/AppLoading';

// Pages most people rarely open download only when they are opened.
const CustomerStatusCheck = lazyScreen(() => import('@/pages/CustomerStatusCheck'));
const QuoteReview = lazyScreen(() => import('@/pages/QuoteReview'));
const Onboarding = lazyScreen(() => import('@/pages/Onboarding'));
const PasswordReset = lazyScreen(() => import('@/pages/PasswordReset'));
const Legal = lazyScreen(() => import('@/pages/Legal'));
const AcceptOrganizationInvitation = lazyScreen(() => import('@/pages/AcceptOrganizationInvitation'));

export default function Router() {
  return <Suspense fallback={<AppLoading/>}><Routes>
    <Route path="/" element={<Navigate to="/workspace" replace />} />
    <Route path="/quote-review" element={<QuoteReview />} />
    <Route path="/customer-update" element={<CustomerStatusCheck />} />
    <Route path="/signin" element={<SignIn />} />
    <Route path="/legal/:kind" element={<Legal />} />
    <Route path="/reset-password" element={<PasswordReset />} />
    <Route path="/onboarding" element={<AuthGate><Onboarding /></AuthGate>} />
    <Route path="/invitations/accept" element={<AcceptOrganizationInvitation />} />
    <Route path="/workspace/*" element={<AuthGate><Workspace /></AuthGate>} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes></Suspense>;
}

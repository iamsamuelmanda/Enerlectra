import React, { useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import OrganizationApprovalsSettings from '../src/components/OrganizationApprovalsSettings';
import SupportEvidenceReview from '../src/components/SupportEvidenceReview';
import { supabase } from '../src/lib/supabase';
import { setActiveOrganizationId } from '../src/lib/api';

function Acceptance() {
  const params = new URLSearchParams(location.search);
  const [signedIn, setSignedIn] = useState(false);
  const [error, setError] = useState('');
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const result = await supabase.auth.signInWithPassword({
      email: String(fields.get('email')), password: String(fields.get('password')),
    });
    const organization = params.get('organization');
    if (result.error || !result.data.session || !organization) {
      setError('Could not sign in to the test workspace.');
      return;
    }
    setActiveOrganizationId(organization);
    setSignedIn(true);
  }
  return signedIn
    ? params.get('view') === 'approval' ? <OrganizationApprovalsSettings organizationId={params.get('organization') || ''} /> : <SupportEvidenceReview caseId={params.get('case') || ''} />
    : <form onSubmit={event => void signIn(event)}>
      <label>Email<input name="email" type="email" required /></label>
      <label>Password<input name="password" type="password" required /></label>
      <button>Sign in</button>
      {error && <p role="alert">{error}</p>}
    </form>;
}

createRoot(document.getElementById('root')!).render(<Acceptance />);

import { Link, Navigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import brandMarkUrl from '../../../website/brand-mark.svg';

const documents = {
  privacy: { title: 'Privacy Notice', label: 'Read the Enerlectra Privacy Notice', url: 'https://enerlectra.com/privacy-policy/' },
  terms: { title: 'Terms of Use', label: 'Read the Enerlectra Terms of Use', url: 'https://enerlectra.com/terms-of-use/' },
} as const;

export default function Legal() {
  const { kind } = useParams<{ kind: string }>();
  if (kind !== 'privacy' && kind !== 'terms') return <Navigate to="/" replace />;
  const document = documents[kind];
  return <div className="auth-page legal-page">
    <header className="auth-top">
      <Link to="/" className="brand" aria-label="Enerlectra home"><span className="brand-mark"><img src={brandMarkUrl} alt="" /></span><span>ENERLECTRA</span></Link>
      <Link to="/signin" className="text-link"><ArrowLeft size={14}/> Back to sign in</Link>
    </header>
    <main className="legal-content">
      <span className="eyebrow">ENERLECTRA / LEGAL</span>
      <h1>{document.title}</h1>
      <p className="legal-intro">Enerlectra's current {document.title} is published on the Enerlectra website.</p>
      <p><a href={document.url} target="_blank" rel="noopener noreferrer">{document.label}</a></p>
      <p className="legal-reference">Questions: <a href="mailto:hello@enerlectra.com">hello@enerlectra.com</a>.</p>
      <div className="legal-links"><Link to="/legal/privacy">Privacy Notice</Link><Link to="/legal/terms">Terms of Use</Link><Link to="/signin">Sign in</Link></div>
    </main>
  </div>;
}

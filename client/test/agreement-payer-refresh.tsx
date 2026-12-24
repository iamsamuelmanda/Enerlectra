import {createRoot} from 'react-dom/client';
import AgreementOperatingRelationships,{AgreementExpectedPayer} from '../src/components/AgreementOperatingRelationships';
import {setActiveOrganizationId} from '../src/lib/api';

createRoot(document.getElementById('root')!).render(<main>
  <button onClick={()=>setActiveOrganizationId('other-org')}>Switch organisation</button>
  <AgreementOperatingRelationships id="sample-agreement"/>
  <section aria-label="First agreement"><AgreementExpectedPayer id="sample-agreement"/></section>
  <section aria-label="Other agreement"><AgreementExpectedPayer id="other-agreement"/></section>
</main>);

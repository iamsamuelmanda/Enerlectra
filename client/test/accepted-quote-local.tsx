import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import NativeDomainOperations from '../src/components/NativeDomainOperations';
import { setActiveOrganizationId } from '../src/lib/api';
setActiveOrganizationId('local-org');
createRoot(document.getElementById('root')!).render(<BrowserRouter><NativeDomainOperations capabilityKey="INSTALLATION"
  permissions={['site.read','customer.read','work.execute']} customers={[]} sites={[]} assets={[]}
  onChanged={async()=>{}} onOpenWork={()=>{}}/></BrowserRouter>);

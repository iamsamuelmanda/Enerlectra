import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter,Route,Routes} from 'react-router-dom';
import HomeNeedsAttention from '../src/components/HomeNeedsAttention';
import NativeDomainOperations from '../src/components/NativeDomainOperations';
import '../src/index.css';

createRoot(document.getElementById('root')!).render(<BrowserRouter><Routes>
  <Route path="/test/focused-field-visit.html" element={<HomeNeedsAttention organizationId="fixture-org" assignmentCapabilities={['FIELD_SERVICE']} otherAttentionAreas={[]} canReadMonitoring={false} canRouteMonitoring={false} canApprove={false}/>}/>
  <Route path="/workspace/capabilities/FIELD_SERVICE" element={<NativeDomainOperations capabilityKey="FIELD_SERVICE" permissions={['site.read','work.execute']} sites={[]} customers={[]} assets={[]} onChanged={async()=>{}} onOpenWork={()=>{throw new Error('The visit must not open generic Work');}}/>}/>
</Routes></BrowserRouter>);

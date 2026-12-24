import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import CommunicationHistory from '@/components/CommunicationHistory';
import type { WorkspaceCapability } from '@/lib/operational-api';
import '@/index.css';

const unreadable = new URLSearchParams(location.search).get('access') === 'none';
const writer = new URLSearchParams(location.search).get('access') === 'writer';
const inbox = { connectionId:'fixture-connection', canReply:false } as WorkspaceCapability;
createRoot(document.getElementById('root')!).render(<BrowserRouter>
  <CommunicationHistory inbox={inbox} permissions={unreadable ? ['communication.read'] : ['communication.read','customer.read', ...(writer ? ['customer.write','recommendation.read'] : [])]}
    scope={{organizationId:'test-org',userId:'test-user'}}/>
</BrowserRouter>);

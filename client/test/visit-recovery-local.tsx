import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter, Routes, Route} from 'react-router-dom';
import SignIn from '../src/pages/SignIn';
import ServiceCaseVisits from '../src/components/ServiceCaseVisits';
import '../src/index.css';

const siteId='acc1db5d-4db9-4f97-b054-a75c7ad690f2';
const caseId='f4f0433d-3e65-4e1e-af67-9810e2f5c68b';
function Fixture(){
 return <main className="home-experience"><ServiceCaseVisits source={{id:caseId,title:'Fixture claim',customer_id:'customer1',site_id:siteId,status:'OPEN'} as any}
  sites={[{id:siteId,name:'Kabwe fixture site',status:'ACTIVE',customer_id:'customer1'} as any]} assets={[]} members={[{actorId:'823c9327-e507-4d63-92b4-2563cf2df1bd',name:'Fixture technician'} as any]} capability="WARRANTY" canAssign={true} canManage={true} onChanged={()=>{}} /></main>;
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><Routes>
 <Route path="/test/visit-recovery-local.html" element={<Fixture/>}/>
 <Route path="/signin" element={<SignIn/>}/>
 <Route path="/workspace/capabilities/WARRANTY" element={<Fixture/>}/>
 <Route path="/workspace" element={<main>Default workspace destination</main>}/>
 <Route path="/workspace/capabilities/FIELD_SERVICE" element={<main>Field Service visit destination</main>}/>
</Routes></BrowserRouter>);

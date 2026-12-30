import {useEffect,useRef} from 'react';

export const GOOGLE_DATA_USE_NOTICE = 'google-workspace-data-use-v1';
// Google shows its own "hasn't verified this app" page until its OAuth review approves Enerlectra.
// Set VITE_GOOGLE_APP_VERIFIED=true once Google approves, and this heads-up disappears.
const googleReviewPending = import.meta.env.VITE_GOOGLE_APP_VERIFIED !== 'true';

export default function GoogleDataUseConsent({capabilities,onCancel,onConfirm}:{
 capabilities:readonly string[];onCancel:()=>void;onConfirm:()=>void;
}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const node=dialog.current;
  if(node&&!node.open)node.showModal();
  return()=>{if(node?.open)node.close();};
 },[]);
 const picker=capabilities.includes('sheets_picker');
 return <dialog ref={dialog} aria-labelledby="google-data-use-title" onCancel={e=>{e.preventDefault();onCancel();}}
  className="panel" style={{width:'min(540px, calc(100% - 32px))',maxHeight:'calc(100dvh - 32px)',overflowY:'auto',margin:'auto',borderRadius:12,padding:24}}>
  <h2 id="google-data-use-title">Before connecting Google</h2>
  <p>Enerlectra connects your Google account to this business workspace. Only staff with the relevant permissions can work with the connected information.</p>
  <ul>
   {capabilities.includes('gmail_read')&&<li>Gmail: read and keep business messages and related details so staff can see correspondence and link it to customer work.</li>}
   {capabilities.includes('gmail_send')&&<li>Gmail sending: staff can compose and send email when they choose Send.</li>}
   {capabilities.includes('sheets_read')&&<li>Sheets: read the spreadsheet range you choose and retain a copy of the values; this permission does not edit the file.</li>}
   {picker&&<li>Sheets: read, create and edit only spreadsheets you select or create here. Enerlectra keeps selected file references and relevant snapshots.</li>}
   {capabilities.includes('calendar')&&<li>Calendar: show events from your primary calendar and create, update or remove eligible appointments. Private or confidential events show busy time.</li>}
  </ul>
  <p>We store connection credentials securely. Hosting and database services process connected data to provide the workspace. When you use Ellie, relevant connected information may be sent to the configured AI service to answer your work questions. We do not authorise use of Google data for advertising, lending decisions or general-purpose AI training.</p>
  {googleReviewPending&&<p className="muted">Until Google approves its review of Enerlectra, Google may first show a page saying it hasn’t verified this app. To carry on, choose Advanced, then the link to continue to Enerlectra. That page goes away once Google approves the review.</p>}
 <p>You can disconnect the account in Connections and request deletion of stored copies. <a href="https://enerlectra.com/privacy-policy/#google-workspace" target="_blank" rel="noopener noreferrer">Read how we handle Google data</a>.</p>
  <div className="connection-actions">
   <button type="button" className="button button-light" onClick={onCancel}>Cancel</button>
   <button type="button" className="button button-dark" onClick={onConfirm}>Agree and continue to Google</button>
  </div>
 </dialog>;
}

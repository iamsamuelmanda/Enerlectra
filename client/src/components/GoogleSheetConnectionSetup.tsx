import {Link} from 'react-router-dom';
import GoogleToolIcon from './GoogleToolIcon';
import type { ApiWriteScope } from '@/lib/api';

export default function GoogleSheetConnectionSetup({connection,pickerOffered=false,accountReady=true}:{
 connection:{id:string;status:string;configuration?:Record<string,unknown>|null};
 scope?:ApiWriteScope;pickerOffered?:boolean;accountReady?:boolean;
}) {
 const hasSavedRange=Boolean(connection.configuration?.google_sheets_range);
 if(connection.status!=='ACTIVE'||(!pickerOffered&&!hasSavedRange))return null;
 return <section aria-label="Google Sheets" className="google-app-row">
  <GoogleToolIcon tool="sheets"/>
  <div className="google-app-copy"><h3>Google Sheets</h3>
  <p className="muted">{!accountReady?'Account sign-in required':pickerOffered?'File-by-file access':'Saved spreadsheet · read only'}</p>
  <details className="google-app-permissions"><summary>Spreadsheet access</summary>
  <p>{pickerOffered?'Choose, create and edit spreadsheets in Enerlectra. Google asks you to approve only the individual files you select.':
   'Your previously saved spreadsheet remains available as a read-only snapshot. Spreadsheet editing is not enabled for this workspace yet.'}</p>
  </details></div>
  {accountReady && <Link className="button button-dark" to={'/workspace/tools/google.sheets?connection='+encodeURIComponent(connection.id)}>{pickerOffered?'Open Google Sheets':'Open saved spreadsheet'}</Link>}
 </section>;
}

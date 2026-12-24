import {Link} from 'react-router-dom';
import type { ApiWriteScope } from '@/lib/api';

export default function GoogleSheetConnectionSetup({connection,pickerOffered=false}:{
 connection:{id:string;status:string;configuration?:Record<string,unknown>|null};
 scope?:ApiWriteScope;pickerOffered?:boolean;
}) {
 const hasSavedRange=Boolean(connection.configuration?.google_sheets_range);
 if(connection.status!=='ACTIVE'||(!pickerOffered&&!hasSavedRange))return null;
 return <section aria-label="Google Sheets" className="connection-provider-detail">
  <h3>Google Sheets</h3>
  <p>{pickerOffered?'Choose, create and edit spreadsheets in Enerlectra. Google asks you to approve only the individual files you select.':
   'Your previously saved spreadsheet remains available as a read-only snapshot. Spreadsheet editing is not enabled for this workspace yet.'}</p>
  <Link className="button button-light" to={'/workspace/tools/google.sheets?connection='+encodeURIComponent(connection.id)}>{pickerOffered?'Open Google Sheets':'Open saved spreadsheet'}</Link>
 </section>;
}

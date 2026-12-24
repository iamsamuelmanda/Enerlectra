import { useState } from 'react';
import toast from 'react-hot-toast';
import { parseCustomerCsv } from '@/lib/customer-import-csv';
import { importExcelInventoryRows, updateIntegrationFieldMappings, type IntegrationConnection } from '@/lib/operational-api';

export default function ExcelInventoryImport({ connection, onImported }: { connection: IntegrationConnection; onImported?: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [mappingText, setMappingText] = useState(JSON.stringify(connection.field_mappings?.sku ? connection.field_mappings : { sku: 'SKU', name: 'Item Name', quantity: 'Quantity', unit_cost: 'Unit Cost' }, null, 2));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ imported: number; rejectedRows: number[] } | null>(null);
  const importFile = async () => {
    if (!file) { toast.error('Choose an Excel-exported CSV file first'); return; }
    setBusy(true); setResult(null);
    try {
      const mappings = JSON.parse(mappingText) as Record<string, string>;
      if (!mappings || Array.isArray(mappings) || typeof mappings !== 'object') throw new Error('Mappings must be a JSON object');
      await updateIntegrationFieldMappings(connection.id, mappings);
      const parsed = parseCustomerCsv(await file.text());
      if (parsed.length < 2) throw new Error('The CSV must include a header row and at least one inventory row');
      const headers = parsed[0].map(value => value.trim());
      if (headers.some(value => !value)) throw new Error('Every CSV column must have a header');
      const rows = parsed.slice(1).map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
      let imported = 0; const rejectedRows: number[] = [];
      for (let offset = 0; offset < rows.length; offset += 500) {
        const response = await importExcelInventoryRows(connection.id, rows.slice(offset, offset + 500), file.name);
        imported += response.imported; rejectedRows.push(...response.rejectedRows.map(row => row + offset));
      }
      setResult({ imported, rejectedRows }); toast.success('Inventory import completed'); onImported?.();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Inventory import failed'); }
    finally { setBusy(false); }
  };
  return <section className="panel">
    <div className="eyebrow">EXCEL FILE IMPORT</div><h2>Import an existing Excel file</h2>
    <p className="muted">This imports a file you already have; it does not connect a Microsoft 365 or OneDrive account. Export the worksheet from Excel as CSV. Map Enerlectra fields to the exact column headers in your file. Original rows and field provenance are retained.</p>
    <label className="field-wrap"><span>Excel CSV file</span><input className="field" type="file" accept=".csv,text/csv" onChange={event => setFile(event.target.files?.[0] ?? null)} /></label>
    {file && <p className="muted">{file.name} · {(file.size / 1024).toFixed(1)} KB</p>}
    <label className="field-wrap"><span>Field mappings (Enerlectra field → CSV column header)</span><textarea className="field" rows={7} value={mappingText} onChange={event => setMappingText(event.target.value)} spellCheck={false} /></label>
    <p className="muted">Map a stable identifier such as sku, item_code, product_code or id. Example: { '{ "sku": "Stock Code", "name": "Description", "quantity": "Qty Available" }' }</p>
    <button className="button button-dark" type="button" disabled={busy || !file} onClick={() => void importFile()}>{busy ? 'Importing…' : 'Import inventory'}</button>
    {result && <div className="notice"><b>{result.imported} inventory rows imported.</b>{result.rejectedRows.length > 0 && <span> Rejected source rows: {result.rejectedRows.join(', ')}.</span>}</div>}
  </section>;
}
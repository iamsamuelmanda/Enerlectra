import { useState } from 'react';
import ResourcePicker from '@/components/ResourcePicker';
import type { IntegrationIdentityLink, IntegrationReconciliationCase } from '@/lib/operational-api';

type Kind = 'customer' | 'site' | 'asset';
const KINDS: Record<string, { kind: Kind; name: string }> = {
  CUSTOMER: { kind: 'customer', name: 'Customer' },
  SITE: { kind: 'site', name: 'Site' },
  ASSET: { kind: 'asset', name: 'Equipment' },
};
const FIELDS: Record<string, string> = {
  'customer.email': 'Customer’s email', 'customer.phone': 'Customer’s phone number',
  'asset.serial_number': 'Equipment serial number', 'site.name': 'Site name', 'site.address': 'Site address',
};
const NO_RECORDS: never[] = [];
const readable = (value: Record<string, unknown> | null | undefined) => Object.values(value ?? {})
  .filter(item => (typeof item === 'string' && item.trim()) || typeof item === 'number').map(String).join(' · ') || 'Nothing recorded';

export type LinkedRecordDecision = { action: 'LINK'; canonicalEntityId: string } | { action: 'APPLY_SOURCE' | 'KEEP_CANONICAL' | 'DISMISS' };

/** Records a tool brought in that may match one already in Enerlectra. A person decides each one. */
export default function LinkedRecordsReview({ links, cases, onDecideLink, onResolveCase }: {
  links: IntegrationIdentityLink[]; cases: IntegrationReconciliationCase[];
  onDecideLink: (link: IntegrationIdentityLink, status: 'CONFIRMED' | 'REJECTED') => void;
  onResolveCase: (item: IntegrationReconciliationCase, decision: LinkedRecordDecision) => void;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  if (!links.length && !cases.length) return <div className="connection-history"><b>Linked records</b><p className="muted">Nothing needs checking.</p></div>;
  return <div className="connection-history"><b>Linked records to check</b>
    {links.map(link => {
      const record = link.canonicalRecord;
      const name = record?.name || [record?.manufacturer, record?.model].filter(Boolean).join(' ') || record?.asset_type || record?.email || record?.phone || 'Name not available';
      const details = [record?.serial_number && 'Serial number ' + record.serial_number, record?.phone, record?.email, record?.address].filter(item => item && item !== name);
      return <article className="connection-row" key={link.id}>
        <div><b>Is this the same {(KINDS[link.canonical_entity_type]?.name ?? 'record').toLowerCase()}?</b><p>{name}</p>{details.length > 0 && <p className="muted">{details.join(' · ')}</p>}</div>
        <div className="connection-actions">
          <button type="button" className="button button-light" onClick={() => onDecideLink(link, 'CONFIRMED')}>Yes, link them</button>
          <button type="button" className="button button-light" onClick={() => onDecideLink(link, 'REJECTED')}>No, keep separate</button>
        </div>
      </article>;
    })}
    {cases.map(item => {
      const target = KINDS[item.entity_type ?? item.canonical_entity_type ?? ''];
      const choosing = ['IDENTITY_AMBIGUITY', 'MAPPING_REQUIRED'].includes(item.conflict_kind);
      const differs = item.conflict_kind === 'FIELD_VALUE_MISMATCH';
      return <article className="connection-row" key={item.id}>
        <div>
          <b>{differs ? (FIELDS[item.conflict_key] ?? 'A detail') + ' is different' : choosing ? 'Which ' + (target?.name ?? 'record').toLowerCase() + ' is this?' : 'This record needs checking'}</b>
          <p className="muted">From the tool: {readable(item.source_value)}</p>
          {differs && <p className="muted">In Enerlectra: {readable(item.canonical_value)}</p>}
          {choosing && target && <ResourcePicker kind={target.kind} label={target.name} value={choices[item.id] ?? ''} initial={NO_RECORDS} canSearch onChange={id => setChoices(current => ({ ...current, [item.id]: id }))}/>}
        </div>
        <div className="connection-actions">
          {choosing && target && <button type="button" className="button button-light" disabled={!choices[item.id]} onClick={() => onResolveCase(item, { action: 'LINK', canonicalEntityId: choices[item.id] })}>Link to this {target.name.toLowerCase()}</button>}
          {differs && <><button type="button" className="button button-light" onClick={() => onResolveCase(item, { action: 'KEEP_CANONICAL' })}>Keep Enerlectra’s</button>
            <button type="button" className="button button-light" onClick={() => onResolveCase(item, { action: 'APPLY_SOURCE' })}>Use the tool’s</button></>}
          <button type="button" className="button button-light" onClick={() => onResolveCase(item, { action: 'DISMISS' })}>Ignore</button>
        </div>
      </article>;
    })}
  </div>;
}

// Conversation text is still stored and used as received. Only Ellie’s visible
// and spoken copy substitutes recognized internal citation handles. Source
// cards and their authorization remain owned by structured server references.
const nativeLabels: Record<string, string> = {
  CUSTOMER_MANAGEMENT: 'customer record',
  SITE_MANAGEMENT: 'site record',
  INSTALLATION: 'installation record',
  COMMISSIONING: 'commissioning record',
  WARRANTY: 'warranty record',
  MAINTENANCE: 'maintenance record',
  FIELD_SERVICE: 'field service record',
  PAYMENT_RECONCILIATION: 'payment check',
  COLLECTIONS: 'collection record',
  CUSTOMER_SUPPORT: 'support case',
  REMOTE_SERVICE: 'remote service record',
  MONITORING: 'monitoring alert',
  CONTRACT_MANAGEMENT: 'contract record',
  PORTFOLIO_REPORTING: 'portfolio report',
};
const visibilityLabels: Record<string, string> = {
  customer: 'customer record',
  site: 'site record',
  asset: 'asset record',
  payment: 'payment check',
  alert: 'monitoring alert',
  activity: 'activity record',
};
const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}';
const citation = new RegExp(
  '(^|[^A-Za-z0-9_:/?&=#.@%+~\\-])([\\x60]?)' +
  '(?:(native):(' + Object.keys(nativeLabels).join('|') + ')|(visibility):(' + Object.keys(visibilityLabels).join('|') + ')):' + uuid +
  '\\2(?![A-Za-z0-9_/&=#@%+~\\-]|[.:?][A-Za-z0-9_/])',
  'g',
);

export function ellieMessageDisplayText(text: string, role: string): string {
  if (role !== 'ASSISTANT') return text;
  return text.replace(citation, (_match, boundary: string, _quote, native, nativeKind, _visibility, visibilityKind) =>
    boundary + (native ? nativeLabels[nativeKind] : visibilityLabels[visibilityKind]));
}

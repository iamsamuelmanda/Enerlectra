/**
 * Where an answer from Ellie may take someone: a page of this workspace, with plain details after it. Anything else,
 * such as another site, is never shown as a link.
 */
const PAGE = /^\/workspace\/(?:tools|messages|capabilities|customers|settings|work)(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*){0,3}(?:\?[A-Za-z0-9=&%+._~!*'()-]{1,900})?$/;
export type EllieLink = { label: string; to: string };
export const ellieLinks = (value: unknown): EllieLink[] => !Array.isArray(value) ? [] : value.filter((tool): tool is EllieLink =>
  typeof tool?.label === 'string' && typeof tool?.to === 'string' && PAGE.test(tool.to)).slice(0, 3);

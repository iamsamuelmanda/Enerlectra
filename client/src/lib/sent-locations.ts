// Locations a customer sent on WhatsApp, as candidates for a site's pin.
export type Located = { id: string; latitude: number; longitude: number; name: string | null; address: string | null; at: string };
export type MessageRow = { id: string; channel: string; direction: string; message_type?: string; occurred_at: string;
  content?: { latitude?: unknown; longitude?: unknown; name?: unknown; address?: unknown } | null };

export const coordinate = (value: number) => value.toFixed(6);
/** Opens only when tapped, so nothing is sent to Google before staff choose to look. */
export const pinPreviewUrl = (latitude: number, longitude: number) =>
  'https://www.google.com/maps/search/?' + new URLSearchParams({ api: '1', query: coordinate(latitude) + ',' + coordinate(longitude) });

/** The locations a customer sent on WhatsApp, newest first, valid coordinates only. */
export function sentLocations(messages: readonly MessageRow[], limit = 3): Located[] {
  return messages
    .filter(message => message.channel === 'WHATSAPP' && message.direction === 'INBOUND' && message.message_type === 'location')
    .map(message => ({ id: message.id, at: message.occurred_at, latitude: Number(message.content?.latitude), longitude: Number(message.content?.longitude),
      name: typeof message.content?.name === 'string' && message.content.name.trim() ? message.content.name.trim() : null,
      address: typeof message.content?.address === 'string' && message.content.address.trim() ? message.content.address.trim() : null }))
    .filter(item => typeof item.latitude === 'number' && Number.isFinite(item.latitude) && Math.abs(item.latitude) <= 90 && !(item.latitude === 0 && item.longitude === 0)
      && Number.isFinite(item.longitude) && Math.abs(item.longitude) <= 180)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit);
}

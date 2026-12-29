// The name a person gives is kept on their sign-in profile. The database copies it to the name
// their team sees (migration 260), so without it their work is shown as "Team member".
export const MAX_NAME_LENGTH = 120;

export function personName(metadata: unknown): string {
  const name = metadata && typeof metadata === 'object' ? (metadata as { full_name?: unknown }).full_name : undefined;
  return typeof name === 'string' ? name.trim() : '';
}

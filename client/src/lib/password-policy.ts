export const MIN_PASSWORD_LENGTH = 12;

const REQUIRED_SYMBOLS = "!@#$%^&*()_+-=[]{};':\"\\|<>?,./`~";

export function getPasswordPolicyError(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`;
  }
  if (!/[a-z]/.test(password)) return 'Include at least one lowercase letter.';
  if (!/[A-Z]/.test(password)) return 'Include at least one uppercase letter.';
  if (!/[0-9]/.test(password)) return 'Include at least one number.';
  if (![...password].some((character) => REQUIRED_SYMBOLS.includes(character))) {
    return 'Include at least one symbol (for example !, @, or #).';
  }
  return null;
}

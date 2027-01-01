export const AIJIANZI_GEOMETRY_TITLE = '爱尖子几何';
export const AIJIANZI_GEOMETRY_URL = 'http://192.168.3.16:18765/videos';

const ALLOWED_PHONES = new Set(['13075910117', '13763895603']);

/**
 * Normalizes a phone string into canonical 11-digit mainland China mobile digits
 * (stripping spaces, punctuation, and leading +86 / 86 country prefix).
 */
export function normalizePhoneDigits(raw?: string | null): string {
  if (!raw) return '';
  const digits = raw.replace(/\D+/g, '');
  if (digits.length === 13 && digits.startsWith('86')) {
    return digits.slice(2);
  }
  return digits;
}

export function canAccessAijianziGeometry(
  user?: { phone?: string | null; email?: string | null } | null,
): boolean {
  if (!user) return false;
  const normalizedPhone = normalizePhoneDigits(user.phone);
  return ALLOWED_PHONES.has(normalizedPhone);
}

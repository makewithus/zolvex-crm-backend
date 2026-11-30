/**
 * Phone number normalization and candidate lookup utilities.
 * Keeps existing DB phone formats intact while enabling cross-format matching
 * across WhatsApp (+91...), manual CRM leads (10-digit / 91...), and webhooks.
 */

export function getPhoneLookupCandidates(rawPhone: string): string[] {
  const trimmed = (rawPhone || '').trim();
  if (!trimmed) return [];

  const candidates = new Set<string>([trimmed]);
  const digits = trimmed.replace(/\D/g, '');

  if (digits) {
    candidates.add(digits);
    candidates.add(`+${digits}`);

    // Indian 10-digit <-> +91 / 91 / 0-prefixed compatibility
    if (digits.length === 12 && digits.startsWith('91')) {
      const local10 = digits.slice(2);
      candidates.add(local10);
      candidates.add(`0${local10}`);
    } else if (digits.length === 11 && digits.startsWith('0')) {
      const local10 = digits.slice(1);
      candidates.add(local10);
      candidates.add(`91${local10}`);
      candidates.add(`+91${local10}`);
    } else if (digits.length === 10) {
      candidates.add(`91${digits}`);
      candidates.add(`+91${digits}`);
      candidates.add(`0${digits}`);
    }
  }

  return Array.from(candidates);
}

/**
 * Normalizes a phone number to E.164 format for Meta WhatsApp delivery
 * without altering upstream database values.
 */
export function normalizeToE164(rawPhone: string, defaultCountryCode = '91'): string {
  const trimmed = (rawPhone || '').trim().replace(/[\s\-()]/g, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) {
    return `+${trimmed.slice(1).replace(/\D/g, '')}`;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) {
    return `+${defaultCountryCode}${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `+${defaultCountryCode}${digits.slice(1)}`;
  }
  return `+${digits}`;
}

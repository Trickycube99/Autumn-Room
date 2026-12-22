const INDIAN_MOBILE_RE = /^[6-9]\d{9}$/;
const E164_RE = /^\+[1-9]\d{6,14}$/;

/**
 * Normalizes a phone number string to strict E.164 format.
 * Default country code is +91 (PRD 5.2 & 9.9).
 *
 * Examples:
 * - "98765 43210"     -> "+919876543210"
 * - "+91 98765 43210" -> "+919876543210"
 * - "09876543210"     -> "+919876543210"
 * - "919876543210"    -> "+919876543210"
 * - "+44 7700 900123" -> "+447700900123"
 */
export function normalizePhoneToE164(input: string, defaultCountryCode = "+91"): string {
  const raw = input.trim();
  if (!raw) {
    throw new Error("Phone number is required.");
  }

  let cleaned = raw.replace(/[\s\-().]/g, "");

  if (cleaned.startsWith("00")) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  if (cleaned.startsWith("+")) {
    if (!E164_RE.test(cleaned)) {
      throw new Error("Enter a valid phone number with country code.");
    }
    if (cleaned.startsWith("+91")) {
      const local = cleaned.slice(3);
      if (!INDIAN_MOBILE_RE.test(local)) {
        throw new Error("Enter a valid 10-digit Indian mobile number.");
      }
    }
    return cleaned;
  }

  if (!/^\d+$/.test(cleaned)) {
    throw new Error("Enter digits only or include a leading + country code.");
  }

  if (defaultCountryCode === "+91") {
    if (cleaned.length === 11 && cleaned.startsWith("0")) {
      cleaned = cleaned.slice(1);
    } else if (cleaned.length === 12 && cleaned.startsWith("91")) {
      cleaned = cleaned.slice(2);
    }
    if (!INDIAN_MOBILE_RE.test(cleaned)) {
      throw new Error("Enter a valid 10-digit Indian mobile number.");
    }
    return `+91${cleaned}`;
  }

  const candidate = `${defaultCountryCode}${cleaned}`;
  if (!E164_RE.test(candidate)) {
    throw new Error("Enter a valid phone number.");
  }
  return candidate;
}

/**
 * Masks an E.164 phone number so only the last 4 digits are visible (DEC-11).
 * e.g. "+919876543210" -> "+91 XXXXXX3210"
 */
export function maskPhone(phoneE164: string | null | undefined): string | null {
  if (!phoneE164) return null;
  const trimmed = phoneE164.trim();
  if (trimmed.length <= 4) return "XXXX";
  const last4 = trimmed.slice(-4);
  if (trimmed.startsWith("+91") && trimmed.length === 13) {
    return `+91 XXXXXX${last4}`;
  }
  return `+${"X".repeat(Math.max(4, trimmed.length - 5))}${last4}`;
}

export interface AddressFields {
  line1: string;
  line2?: string | null;
  landmark?: string | null;
  deliveryAreaName?: string | null;
}

/**
 * Masks street address lines while optionally keeping the broad delivery area label.
 */
export function maskAddress<T extends AddressFields>(
  address: T,
): Omit<T, "line1" | "line2" | "landmark"> & {
  line1: string;
  line2: null;
  landmark: null;
} {
  return {
    ...address,
    line1: "Address hidden",
    line2: null,
    landmark: null,
  };
}

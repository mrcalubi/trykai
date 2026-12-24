// Rules on message text shared by the browser (src/lib/messages.js) and the
// booking-messages function, so both agree (DECISIONS.md, 12 December 2026).

const CONTACT_PATTERNS = [
  // Singapore numbers with the digits spaced out: "91 23 45 67", "9 1 2 3...".
  // Not after a digit, dot or $, so prices and times don't count.
  /(?:^|[^\d.$])[689](?:[\s-]{0,2}\d){7}(?!\d)/,
  /(?:\+?65[\s-]?)?[689]\d{3}[\s-]?\d{4}\b/, // Singapore numbers
  /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|sg|net|org|io|me|co)\b/i, // links
  /[\w.+-]+@[\w-]+\.[\w.]+/, // email addresses
  /\b(?:whatsapp|wa\.me|telegram|t\.me|insta(?:gram)?|ig|paynow|bank transfer)\b/i,
]

/** True when text shares a number, link, email or another way to pay or talk. */
export function sharesContact(text: unknown): boolean {
  const value = String(text ?? '')
  return CONTACT_PATTERNS.some((pattern) => pattern.test(value))
}

/** Shown under a booking message that shares contact details (it still sends). */
export const CONTACT_NOTE =
  'Sharing a number to find each other on the day is fine. Please keep bookings and payments on TryKai, so you stay covered.'

/** Shown, and enforced, before there is a booking. */
export const CONTACT_BEFORE_BOOKING =
  "Phone numbers, emails, links and other apps can be shared once there's a booking. Ask away about the session itself."

/** A photo can carry a phone number the text check can't see. */
export const PHOTO_BEFORE_BOOKING = "Photos can be shared once there's a booking. Try describing it instead."

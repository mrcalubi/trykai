/**
 * Switches for features that are built but not yet live everywhere
 * (DECISIONS.md, 14 December 2026).
 *
 * Messages (booking threads, questions before booking, push notifications) are
 * on only where VITE_MESSAGES_ENABLED is "true": local work, staging
 * and, since 22 December 2026, production all set it. The database tables and
 * edge functions ship either way; this only hides every way into them.
 */

export function messagesEnabled(env = import.meta.env) {
  return String(env?.VITE_MESSAGES_ENABLED ?? '').trim().toLowerCase() === 'true'
}

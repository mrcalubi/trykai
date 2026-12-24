/**
 * The first message guests see after booking (00076). Hosts can write their
 * own per listing; empty means TryKai's short hello, which must match
 * post_welcome_message in the migration.
 */
export const WELCOME_MAX_LENGTH = 500

export function defaultWelcome(title, guestName = 'Rachel') {
  const name = String(title ?? '').trim() || 'your class'
  return `Hi ${guestName}! Thanks for booking ${name}. Got a question before the day, or something to share? Just reply here.`
}

/** available: false when the table isn't there yet, so the editor hides it. */
export async function loadWelcomeMessage(client, listingId) {
  const { data, error } = await client
    .from('listing_welcome_messages')
    .select('body')
    .eq('listing_id', listingId)
    .maybeSingle()
  if (error) return { available: false, body: '' }
  return { available: true, body: typeof data?.body === 'string' ? data.body : '' }
}

/** Empty goes back to TryKai's hello. */
export async function saveWelcomeMessage(client, listingId, value) {
  const body = String(value ?? '').trim()
  const { error } = body
    ? await client
        .from('listing_welcome_messages')
        .upsert({ listing_id: listingId, body, updated_at: new Date().toISOString() }, { onConflict: 'listing_id' })
    : await client.from('listing_welcome_messages').delete().eq('listing_id', listingId)
  return { error }
}

export function welcomeSummary(value) {
  const body = String(value ?? '').replace(/\s+/g, ' ').trim()
  return body ? `"${body}"` : 'A short hello from TryKai'
}

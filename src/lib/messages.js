/**
 * Booking messages (00064; DECISIONS.md, 12 December 2026). Reads come
 * straight from the booking_thread / my_message_threads RPCs; sending,
 * messaging a whole session and reporting go through the booking-messages
 * edge function, which also notifies people.
 */
import { supabase } from './supabase'
import { withIssuedAtRetry } from './pageLoad'
import { edgeFunctionErrorMessage } from './edgeFunctionError'
import { compressReviewPhoto } from './reviewPhotos'

export {
  CONTACT_BEFORE_BOOKING,
  CONTACT_NOTE,
  sharesContact,
} from '../../supabase/functions/_shared/messageRules.ts'

export const MESSAGE_PHOTOS_BUCKET = 'message-photos'

export const MESSAGE_MAX_LENGTH = 1000
/** Show a countdown once a draft gets this long. */
export const MESSAGE_COUNTDOWN_FROM = 900
/** How often an open thread checks for new messages, while the tab is visible. */
export const THREAD_POLL_MS = 6000
/** How often the nav checks the unread count. */
export const UNREAD_POLL_MS = 60000
/** Fired after a thread is opened (and so marked read) so the nav count refreshes. */
export const MESSAGES_READ_EVENT = 'trykai:messages-read'

const TZ = 'Asia/Singapore'

function sgDateKey(value) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(value),
  )
}

/** "3:42 pm" today, "Sat 12 Dec, 3:42 pm" otherwise (Singapore time). */
export function formatMessageTime(iso, now = new Date()) {
  const date = new Date(iso)
  const time = new Intl.DateTimeFormat('en-SG', { timeZone: TZ, hour: 'numeric', minute: '2-digit' })
    .format(date)
    .toLowerCase()
  if (sgDateKey(date) === sgDateKey(now)) return time
  const day = new Intl.DateTimeFormat('en-SG', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(
    date,
  )
  return `${day}, ${time}`
}

/** "Sat 12 Dec, 2:00 pm" for a session start. */
export function formatSessionWhen(iso) {
  const date = new Date(iso)
  const day = new Intl.DateTimeFormat('en-SG', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(
    date,
  )
  const time = new Intl.DateTimeFormat('en-SG', { timeZone: TZ, hour: 'numeric', minute: '2-digit' })
    .format(date)
    .toLowerCase()
  return `${day}, ${time}`
}

/** One-tap messages for the day of the session, until it ends. */
export function quickReplies(role, booking, now = new Date()) {
  if (!booking?.starts_at) return []
  const start = new Date(booking.starts_at)
  const end = start.getTime() + (Number(booking.duration_mins) || 120) * 60_000
  if (sgDateKey(start) !== sgDateKey(now) || now.getTime() > end) return []
  return role === 'host'
    ? ['Running a few minutes late, see you soon!', "I'm here and ready for you."]
    : ['Running about 10 minutes late, sorry!', "I'm here!"]
}

/** Where a conversation lives: bookings at /messages/:id, questions at /messages/ask/:id. */
export function threadHref(kind, id) {
  return kind === 'inquiry' ? `/messages/ask/${encodeURIComponent(id)}` : `/messages/${encodeURIComponent(id)}`
}

/** Why a thread can't take new messages, or null if it can. */
export function closedLine(thread) {
  if (!thread) return null
  if (thread.role === 'admin') return 'You are reading this as an admin. Only the host and guests can reply.'
  if (thread.kind === 'inquiry') {
    return thread.status === 'closed' ? 'This question closed after 30 days without messages.' : null
  }
  if (thread.status === 'open') return null
  if (thread.status === 'none') return 'Messages open once the booking is confirmed.'
  if (thread.booking?.status === 'cancelled') return 'This booking was cancelled, so the conversation has closed.'
  return 'This conversation closed 3 days after the session.'
}

/** Who the caller is talking to: "Hana" for a guest, "Ben + 1 friend" for a host. */
export function otherPartyLabel(thread) {
  const people = Array.isArray(thread?.people) ? thread.people : []
  const others = people.filter((person) => person.id !== thread?.me)
  if (others.length === 0) return ''
  const [first, ...rest] = others
  if (rest.length === 0) return first.name
  return `${first.name} + ${rest.length} ${rest.length === 1 ? 'other' : 'others'}`
}

export function senderName(thread, senderId) {
  if (senderId === thread?.me) return 'You'
  const person = (thread?.people ?? []).find((item) => item.id === senderId)
  return person?.name || 'Someone'
}

export function senderRole(thread, senderId) {
  return (thread?.people ?? []).find((item) => item.id === senderId)?.role ?? null
}

export function notifyMessagesRead() {
  window.dispatchEvent(new Event(MESSAGES_READ_EVENT))
}

export async function loadThread(kind, id) {
  const { data, error } = await withIssuedAtRetry(() =>
    kind === 'inquiry'
      ? supabase.rpc('inquiry_thread', { p_inquiry_id: id })
      : supabase.rpc('booking_thread', { p_booking_id: id }),
  )
  if (error) return { error: "Couldn't load messages. Check your connection and try again." }
  if (!data || data.error) {
    return { error: data?.error === 'not_signed_in' ? 'Log in to see messages.' : "This conversation isn't available.", missing: true }
  }
  return { thread: data }
}

export async function loadThreads() {
  const { data, error } = await withIssuedAtRetry(() => supabase.rpc('my_message_threads'))
  if (error) return { error: "Couldn't load your messages. Try again." }
  return { threads: Array.isArray(data) ? data : [] }
}

export async function loadUnreadCount() {
  const { data, error } = await supabase.rpc('my_unread_messages')
  if (error) return 0
  return Math.max(0, Number(data) || 0)
}

async function callMessages(body) {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  const { data, error } = await supabase.functions.invoke('booking-messages', {
    body,
    headers: { Authorization: `Bearer ${session?.access_token}` },
  })
  if (error || data?.error) return { error: await edgeFunctionErrorMessage(error, data), code: data?.code ?? null }
  return { data }
}

/** The "Ask a question" page: listing, host name, whether you can ask, any existing conversation. */
export async function loadAskInfo(listingId) {
  const { data, error } = await withIssuedAtRetry(() =>
    supabase.rpc('inquiry_start_info', { p_listing_id: listingId }),
  )
  if (error) return { error: "Couldn't load this listing. Try again." }
  if (!data || data.error) return { error: "This listing isn't available.", missing: true }
  return { info: data }
}

/** Reply in a conversation of either kind. */
export async function sendMessage({ kind, threadId, body, imagePath = null }) {
  const request =
    kind === 'inquiry'
      ? { action: 'ask', inquiry_id: threadId, body, image_path: imagePath }
      : { action: 'send', booking_id: threadId, body, image_path: imagePath }
  const { data, error, code } = await callMessages(request)
  if (error) return { error, code }
  // A question sent after the guest booked lands in the booking conversation (00073).
  return { message: data.message, bookingId: data.booking_id ?? null }
}

/** A first question to a host (reuses your conversation for that listing). */
export async function askHost({ listingId, body, imagePath = null }) {
  const { data, error, code } = await callMessages({
    action: 'ask',
    listing_id: listingId,
    body,
    image_path: imagePath,
  })
  if (error) return { error, code }
  return { inquiryId: data.inquiry_id ?? null, bookingId: data.booking_id ?? null, message: data.message }
}

/** Compresses and uploads one photo to your folder; returns its path. */
export async function uploadMessagePhoto(file) {
  let compressed
  try {
    compressed = await compressReviewPhoto(file)
  } catch (caught) {
    return { error: caught?.message || "That photo didn't work. Try a different one." }
  }
  const {
    data: { session },
  } = await supabase.auth.getSession()
  const userId = session?.user?.id
  if (!userId) return { error: 'Log in again to send a photo.' }
  const path = `${userId}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from(MESSAGE_PHOTOS_BUCKET).upload(path, compressed, {
    upsert: false,
    contentType: compressed.type || 'image/jpeg',
  })
  if (error) return { error: "That photo didn't upload. Try again." }
  return { path }
}

const photoUrls = new Map()

/** A short-lived link to a message photo (only people in the conversation can get one). */
export async function messagePhotoUrl(path) {
  const cached = photoUrls.get(path)
  if (cached && cached.expires > Date.now()) return cached.url
  const { data, error } = await supabase.storage.from(MESSAGE_PHOTOS_BUCKET).createSignedUrl(path, 3600)
  if (error || !data?.signedUrl) return ''
  photoUrls.set(path, { url: data.signedUrl, expires: Date.now() + 50 * 60_000 })
  return data.signedUrl
}

export async function messageSession(sessionId, text) {
  const { data, error, code } = await callMessages({ action: 'broadcast', session_id: sessionId, body: text })
  if (error) return { error, code }
  return { sent: Number(data.sent) || 0, skipped: Number(data.skipped) || 0 }
}

export async function reportMessage(messageId, reason) {
  const { error } = await callMessages({ action: 'report', message_id: messageId, reason })
  return error ? { error } : { ok: true }
}

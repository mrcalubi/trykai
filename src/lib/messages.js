/**
 * Booking messages (00064; DECISIONS.md, 12 December 2026). Reads come
 * straight from the booking_thread / my_message_threads RPCs; sending,
 * messaging a whole session and reporting go through the booking-messages
 * edge function, which also notifies people.
 */
import { supabase } from './supabase'
import { withIssuedAtRetry } from './pageLoad'
import { edgeFunctionErrorMessage } from './edgeFunctionError'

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

const CONTACT_PATTERNS = [
  /(?:\+?65[\s-]?)?[689]\d{3}[\s-]?\d{4}\b/, // Singapore numbers
  /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|sg|net|org|io|me|co)\b/i, // links
  /[\w.+-]+@[\w-]+\.[\w.]+/, // email addresses
  /\b(?:whatsapp|wa\.me|telegram|t\.me|insta(?:gram)?|ig|paynow|bank transfer)\b/i,
]

/** True when a draft shares a number, link or another way to pay or talk. */
export function sharesContact(text) {
  const value = String(text ?? '')
  return CONTACT_PATTERNS.some((pattern) => pattern.test(value))
}

export const CONTACT_NOTE =
  'Sharing a number to find each other on the day is fine. Please keep bookings and payments on TryKai, so you stay covered.'

/** Why a thread can't take new messages, or null if it can. */
export function closedLine(thread) {
  if (!thread) return null
  if (thread.role === 'admin') return 'You are reading this as an admin. Only the host and guests can reply.'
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

export async function loadThread(bookingId) {
  const { data, error } = await withIssuedAtRetry(() => supabase.rpc('booking_thread', { p_booking_id: bookingId }))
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

export async function sendMessage(bookingId, text) {
  const { data, error, code } = await callMessages({ action: 'send', booking_id: bookingId, body: text })
  if (error) return { error, code }
  return { message: data.message }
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

// Booking messages (00064; DECISIONS.md, 12 December 2026). Shared by the
// booking-messages edge function: error copy, previews and notifications.
// The rules on who may send and when live in SQL (send_booking_message).

import { bookingMessageHtml, bookingMessageSubject, sendResendEmail } from './email.ts'
import { notifyUserTelegram, telegramNewMessage } from './telegram.ts'
import { sendTelegramToAdmins } from './adminTelegram.ts'
import { CONTACT_BEFORE_BOOKING, PHOTO_BEFORE_BOOKING, sharesContact } from './messageRules.ts'
import { type PushSender, sendPushToUser } from './webPush.ts'

export const MESSAGE_MAX_LENGTH = 1000
export const REPORT_REASON_MAX_LENGTH = 300

export const SEND_ERROR_MESSAGES: Record<string, string> = {
  not_allowed: "You can't message on this booking.",
  not_open: 'Messages open once the booking is confirmed.',
  closed: 'This conversation has closed.',
  empty: 'Write a message first.',
  too_long: `Messages can be up to ${MESSAGE_MAX_LENGTH} characters.`,
  rate_limited: "You've sent a lot of messages in the last hour. Try again a little later.",
  bad_photo: "That photo didn't upload. Try adding it again.",
  not_found: "This listing isn't available any more.",
  own_listing: "You can't ask yourself a question.",
  not_bookable: "This listing isn't taking questions right now.",
  too_many_new: "You've asked a lot of hosts today. Try again tomorrow, or reply in a conversation you've started.",
  booked: "You've booked this, so the conversation carries on in your booking.",
  contact_before_booking: CONTACT_BEFORE_BOOKING,
}

export function sendErrorMessage(code: string | null | undefined): string {
  return (code && SEND_ERROR_MESSAGES[code]) || "Couldn't send that. Try again."
}

/** One line, trimmed to `max` characters with an ellipsis. */
export function messagePreview(body: string, max = 140): string {
  const line = String(body ?? '').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

// Loose on purpose: the real client is the esm.sh SupabaseClient, tests pass a fake.
// deno-lint-ignore no-explicit-any
type AdminLike = { from: (table: string) => any; rpc: (fn: string, args?: Record<string, unknown>) => any }

export type ThreadKind = 'booking' | 'inquiry'

export type ThreadContext = {
  kind: ThreadKind
  threadId: string
  listingTitle: string
  startsAt: string | null
}

/** Where a conversation lives on the site. */
export function threadPath(kind: ThreadKind, threadId: string): string {
  return kind === 'inquiry'
    ? `/messages/ask/${encodeURIComponent(threadId)}`
    : `/messages/${encodeURIComponent(threadId)}`
}

/** Listing title and session time for a booking's notifications. */
export async function loadThreadContext(admin: AdminLike, bookingId: string): Promise<ThreadContext | null> {
  const { data } = await admin
    .from('bookings')
    .select('id, sessions ( starts_at, listings ( title ) )')
    .eq('id', bookingId)
    .maybeSingle()
  const row = data as {
    id?: string
    sessions?: { starts_at?: string; listings?: { title?: string } | { title?: string }[] } | null
  } | null
  const session = row?.sessions ?? null
  const listing = Array.isArray(session?.listings) ? session?.listings[0] : session?.listings
  if (!row?.id || !session?.starts_at) return null
  return {
    kind: 'booking',
    threadId: row.id,
    listingTitle: listing?.title?.trim() || 'your session',
    startsAt: session.starts_at,
  }
}

/** Listing title for a question-before-booking conversation's notifications. */
export async function loadInquiryContext(admin: AdminLike, inquiryId: string): Promise<ThreadContext | null> {
  const { data } = await admin
    .from('listing_inquiries')
    .select('id, listings ( title )')
    .eq('id', inquiryId)
    .maybeSingle()
  const row = data as { id?: string; listings?: { title?: string } | { title?: string }[] | null } | null
  if (!row?.id) return null
  const listing = Array.isArray(row.listings) ? row.listings[0] : row.listings
  return { kind: 'inquiry', threadId: row.id, listingTitle: listing?.title?.trim() || 'a session', startsAt: null }
}

export async function loadDisplayName(admin: AdminLike, userId: string): Promise<string> {
  const { data } = await admin.from('users').select('display_name').eq('id', userId).maybeSingle()
  return (data as { display_name?: string | null } | null)?.display_name?.trim() || ''
}

type Recipient = { user_id: string; role: string; email: string | null; display_name: string | null }

/**
 * Tells everyone else in the thread about a new message: email to all, plus
 * Telegram for anyone who connected it. claim_message_recipients skips people
 * notified in the last 15 minutes who haven't opened the thread since. Never
 * throws; returns how many people were notified.
 */
export async function notifyThread(options: {
  admin: AdminLike
  context: ThreadContext
  senderId: string
  senderName: string
  body: string
  siteUrl: string
  resendKey: string | undefined
  telegramToken?: string
  fetchImpl?: FetchLike
  pushSender?: PushSender
  /** Set (MESSAGE_REPLY_DOMAIN) to let people reply to the email itself. */
  replyDomain?: string
}): Promise<number> {
  try {
    const { data, error } =
      options.context.kind === 'inquiry'
        ? await options.admin.rpc('claim_inquiry_recipients', {
            p_inquiry_id: options.context.threadId,
            p_sender_id: options.senderId,
          })
        : await options.admin.rpc('claim_message_recipients', {
            p_booking_id: options.context.threadId,
            p_sender_id: options.senderId,
          })
    if (error || !Array.isArray(data)) return 0
    const senderName = options.senderName || 'Someone'
    const text = options.body.trim() || 'Sent a photo'
    const preview = messagePreview(text)
    const path = threadPath(options.context.kind, options.context.threadId)
    for (const person of data as Recipient[]) {
      let replyTo: string | undefined
      if (options.replyDomain) {
        const { data: token } = await options.admin.rpc('message_reply_token', {
          p_kind: options.context.kind,
          p_thread_id: options.context.threadId,
          p_user_id: person.user_id,
        })
        if (typeof token === 'string' && token) replyTo = `r-${token}@${options.replyDomain}`
      }
      await sendResendEmail({
        apiKey: options.resendKey,
        to: person.email,
        replyTo,
        subject: bookingMessageSubject(senderName),
        html: bookingMessageHtml({
          siteUrl: options.siteUrl,
          recipientName: person.display_name,
          senderName,
          listingTitle: options.context.listingTitle,
          startsAt: options.context.startsAt,
          threadPath: path,
          body: text,
          beforeBooking: options.context.kind === 'inquiry',
          canReplyByEmail: Boolean(replyTo),
        }),
      })
      await notifyUserTelegram(
        options.admin,
        person.user_id,
        telegramNewMessage({
          senderName,
          listingTitle: options.context.listingTitle,
          preview,
          threadPath: path,
          siteUrl: options.siteUrl,
        }),
        { token: options.telegramToken, fetchImpl: options.fetchImpl },
      )
      if (options.pushSender) {
        await sendPushToUser({
          admin: options.admin,
          userId: person.user_id,
          message: {
            title: `${senderName} · ${options.context.listingTitle}`,
            body: preview,
            url: path,
          },
          sender: options.pushSender,
        })
      }
    }
    return data.length
  } catch (err) {
    console.error('message notify failed', err instanceof Error ? err.message : err)
    return 0
  }
}

/** Admin alert for a reported message, with a link to read the thread. */
export async function alertReportedMessage(options: {
  admin: AdminLike
  threadPath: string
  reporterName: string
  reason: string | null
  siteUrl: string
  telegramToken?: string
  fetchImpl?: FetchLike
}): Promise<number> {
  const who = options.reporterName || 'Someone'
  const why = options.reason ? ` Reason: "${messagePreview(options.reason, 200)}"` : ''
  return await sendTelegramToAdmins(
    options.admin,
    {
      text: `Message reported by ${who}.${why}`,
      url: `${options.siteUrl.replace(/\/+$/, '')}${options.threadPath}`,
      label: 'Read the thread',
    },
    { token: options.telegramToken, fetchImpl: options.fetchImpl },
  )
}

// ---------------------------------------------------------------------------
// The booking-messages edge function's actions, kept here so they are tested.
// ---------------------------------------------------------------------------

export type ActionResult = { status: number; body: Record<string, unknown>; background?: Promise<unknown> }

export type ActionEnv = {
  siteUrl: string
  resendKey: string | undefined
  telegramToken?: string
  fetchImpl?: FetchLike
  newId?: () => string
  pushSender?: PushSender
  replyDomain?: string
}

function fail(status: number, error: string, code?: string): ActionResult {
  return { status, body: code ? { error, code } : { error } }
}

function cleanPhotoPath(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f-]{36}\/[\w-]+\.(?:jpg|jpeg|webp)$/i.test(value) ? value : null
}

function cleanId(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : null
}

/**
 * send:      { booking_id, body, image_path? }            -> { message }
 * broadcast: { session_id, body }                         -> { sent, skipped }  (host only)
 * ask:       { inquiry_id | listing_id, body }            -> { inquiry_id, message }
 *            or, once the guest has booked that listing,      -> { booking_id, message }
 *            (image_path? only then: a photo can hide a phone number)
 * report:    { message_id, reason? }                      -> { ok: true }
 */
export async function handleMessageAction(options: {
  admin: AdminLike
  userId: string
  request: Record<string, unknown>
  env: ActionEnv
}): Promise<ActionResult> {
  const { admin, userId, request, env } = options
  const notifyEnv = {
    siteUrl: env.siteUrl,
    resendKey: env.resendKey,
    telegramToken: env.telegramToken,
    fetchImpl: env.fetchImpl,
    pushSender: env.pushSender,
    replyDomain: env.replyDomain,
  }

  async function sendInBooking(bookingId: string, body: string, imagePath: string | null): Promise<ActionResult> {
    const { data, error } = await admin.rpc('send_booking_message', {
      p_booking_id: bookingId,
      p_sender_id: userId,
      p_body: body,
      p_image_path: imagePath,
    })
    if (error) return fail(500, "Couldn't send that. Try again.")
    const result = (data ?? {}) as { ok?: boolean; error?: string; message?: Record<string, unknown> }
    if (!result.ok) return fail(400, sendErrorMessage(result.error), result.error ?? 'failed')
    const background = (async () => {
      const context = await loadThreadContext(admin, bookingId)
      if (!context) return 0
      const senderName = await loadDisplayName(admin, userId)
      return await notifyThread({ admin, context, senderId: userId, senderName, body: String(result.message?.body ?? body), ...notifyEnv })
    })()
    return { status: 200, body: { message: result.message }, background }
  }

  if (request.action === 'send') {
    const bookingId = cleanId(request.booking_id)
    if (!bookingId) return fail(400, 'booking_id is required')
    const body = typeof request.body === 'string' ? request.body : ''
    return await sendInBooking(bookingId, body, cleanPhotoPath(request.image_path))
  }

  if (request.action === 'broadcast') {
    const sessionId = cleanId(request.session_id)
    if (!sessionId) return fail(400, 'session_id is required')
    const body = typeof request.body === 'string' ? request.body : ''
    const { data: session } = await admin
      .from('sessions')
      .select('id, listings ( host_id )')
      .eq('id', sessionId)
      .maybeSingle()
    const listing = Array.isArray(session?.listings) ? session.listings[0] : session?.listings
    if (!session || listing?.host_id !== userId) return fail(403, 'Only the host can message everyone on this session.')

    const { data: bookings } = await admin
      .from('bookings')
      .select('id')
      .eq('session_id', sessionId)
      .eq('status', 'confirmed')
    const ids = ((bookings ?? []) as { id: string }[]).map((row) => row.id)
    if (ids.length === 0) return fail(400, 'No one has booked this session yet.', 'no_guests')

    const broadcastId = (env.newId ?? (() => crypto.randomUUID()))()
    const sent: { bookingId: string; body: string }[] = []
    let firstError: string | null = null
    for (const bookingId of ids) {
      const { data, error } = await admin.rpc('send_booking_message', {
        p_booking_id: bookingId,
        p_sender_id: userId,
        p_body: body,
        p_broadcast_id: broadcastId,
      })
      const result = (data ?? {}) as { ok?: boolean; error?: string; message?: { body?: string } }
      if (!error && result.ok) sent.push({ bookingId, body: String(result.message?.body ?? body) })
      else firstError ??= error ? 'failed' : (result.error ?? 'failed')
    }
    if (sent.length === 0) return fail(400, sendErrorMessage(firstError), firstError ?? 'failed')

    const background = (async () => {
      const senderName = await loadDisplayName(admin, userId)
      let notified = 0
      for (const item of sent) {
        const context = await loadThreadContext(admin, item.bookingId)
        if (context) {
          notified += await notifyThread({ admin, context, senderId: userId, senderName, body: item.body, ...notifyEnv })
        }
      }
      return notified
    })()
    return { status: 200, body: { sent: sent.length, skipped: ids.length - sent.length }, background }
  }

  if (request.action === 'ask') {
    const inquiryId = cleanId(request.inquiry_id)
    const listingId = cleanId(request.listing_id)
    if (!inquiryId && !listingId) return fail(400, 'inquiry_id or listing_id is required')
    const body = typeof request.body === 'string' ? request.body : ''
    const imagePath = cleanPhotoPath(request.image_path)
    // Once the guest has booked this listing, their questions carry on in the
    // booking conversation (00073), where contact details are fine.
    const { data: joined } = await admin.rpc('question_booking_for', {
      p_inquiry_id: inquiryId,
      p_listing_id: inquiryId ? null : listingId,
      p_user_id: userId,
    })
    if (typeof joined === 'string' && cleanId(joined)) {
      const sent = await sendInBooking(joined, body, imagePath)
      return sent.status === 200 ? { ...sent, body: { ...sent.body, booking_id: joined } } : sent
    }
    if (sharesContact(body)) return fail(400, CONTACT_BEFORE_BOOKING, 'contact_before_booking')
    if (imagePath) return fail(400, PHOTO_BEFORE_BOOKING, 'photo_before_booking')
    const { data, error } = await admin.rpc('send_inquiry_message', {
      p_inquiry_id: inquiryId,
      p_listing_id: inquiryId ? null : listingId,
      p_sender_id: userId,
      p_body: body,
    })
    if (error) return fail(500, "Couldn't send that. Try again.")
    const result = (data ?? {}) as {
      ok?: boolean
      error?: string
      inquiry_id?: string
      booking_id?: string
      message?: Record<string, unknown>
    }
    if (result.error === 'booked' && result.booking_id) {
      // Booked between the check above and sending: point them at the booking.
      return { status: 409, body: { error: sendErrorMessage('booked'), code: 'booked', booking_id: result.booking_id } }
    }
    if (!result.ok || !result.inquiry_id) return fail(400, sendErrorMessage(result.error), result.error ?? 'failed')
    const threadId = result.inquiry_id
    const background = (async () => {
      const context = await loadInquiryContext(admin, threadId)
      if (!context) return 0
      const senderName = await loadDisplayName(admin, userId)
      return await notifyThread({ admin, context, senderId: userId, senderName, body: String(result.message?.body ?? body), ...notifyEnv })
    })()
    return { status: 200, body: { inquiry_id: threadId, message: result.message }, background }
  }

  if (request.action === 'report') {
    const messageId = cleanId(request.message_id)
    if (!messageId) return fail(400, 'message_id is required')
    const reason = typeof request.reason === 'string' ? request.reason.slice(0, REPORT_REASON_MAX_LENGTH) : null
    const { data, error } = await admin.rpc('report_booking_message', {
      p_message_id: messageId,
      p_user_id: userId,
      p_reason: reason,
    })
    if (error) return fail(500, "Couldn't send the report. Try again.")
    const result = (data ?? {}) as {
      ok?: boolean
      error?: string
      kind?: ThreadKind
      thread_id?: string
      booking_id?: string
      already?: boolean
    }
    if (!result.ok) {
      return result.error === 'own_message'
        ? fail(400, "You can't report your own message.", 'own_message')
        : fail(404, 'That message is no longer available.', 'not_found')
    }
    const reportedThread = result.thread_id ?? result.booking_id
    const background =
      result.already || !reportedThread
        ? undefined
        : (async () => {
            const reporterName = await loadDisplayName(admin, userId)
            return await alertReportedMessage({
              admin,
              threadPath: threadPath(result.kind === 'inquiry' ? 'inquiry' : 'booking', reportedThread),
              reporterName,
              reason: reason?.trim() || null,
              siteUrl: env.siteUrl,
              telegramToken: env.telegramToken,
              fetchImpl: env.fetchImpl,
            })
          })()
    return { status: 200, body: { ok: true }, background }
  }

  return fail(400, 'Unknown action')
}

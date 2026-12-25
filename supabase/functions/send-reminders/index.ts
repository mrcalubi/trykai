// Hourly cron (00037). Guest and host reminders for sessions that start
// in 2–24 hours. Claim the sent_at column first so two runs cannot
// double-send. Protected the same way as release-payout.
// Also sends review prompts and reminders after sessions end (00051,
// _shared/reviewReminders.ts), and nudges hosts who have run out of dates
// (00077, _shared/hostDateNudges.ts). A failure in either never stops session
// reminders.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { asRecord, hasValidSecret, jsonResponse, textResponse } from '../_shared/http.ts'
import {
  formatDuration,
  formatReminderSessionDate,
  formatSessionDay,
  formatSessionTime,
  GUEST_REPLY_TO,
  guestSessionReminderHtml,
  guestSessionReminderSubject,
  hostSessionReminderHtml,
  hostSessionReminderSubject,
  publicDisplayName,
  reminderWhen,
  sendResendEmail,
} from '../_shared/email.ts'
import {
  REMINDER_EMAIL_CAP,
  groupBookingsBySession,
  reminderWindowIso,
} from '../_shared/reminders.ts'
import { sendReviewReminders, type ReviewReminderSummary } from '../_shared/reviewReminders.ts'
import { sendHostDateNudges, type HostDateNudgeSummary } from '../_shared/hostDateNudges.ts'
import {
  notifyUserTelegram,
  telegramDatesNudge,
  telegramReviewPrompt,
  telegramSessionReminder,
} from '../_shared/telegram.ts'
import { loadSessionPlaces, locationLine, sessionAddress } from '../_shared/locations.ts'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function sumAddonRows(
  rows: Array<{ name: string; quantity: number }> | undefined,
): Array<{ name: string; quantity: number }> {
  const totals = new Map<string, number>()
  for (const row of rows ?? []) {
    const name = String(row.name ?? '').trim()
    const quantity = Number(row.quantity) || 0
    if (!name || quantity < 1) continue
    totals.set(name, (totals.get(name) ?? 0) + quantity)
  }
  return [...totals.entries()].map(([name, quantity]) => ({ name, quantity }))
}

function userFields(value: unknown): {
  email?: string | null
  display_name?: string | null
  full_name?: string | null
} | null {
  const row = asRecord(value)
  if (!row || typeof row !== 'object') return null
  return row as { email?: string | null; display_name?: string | null; full_name?: string | null }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')

  const secret = Deno.env.get('REMINDERS_CRON_SECRET') ?? Deno.env.get('CRON_SECRET')
  if (!hasValidSecret(req, secret)) {
    return textResponse('Unauthorized', 401)
  }

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    const apiKey = Deno.env.get('RESEND_API_KEY')
    const siteUrl = Deno.env.get('SITE_URL')
    const nowMs = Date.now()
    const sentAt = new Date(nowMs).toISOString()
    const { windowStart, windowEnd, confirmedBefore } = reminderWindowIso(nowMs)

    let reviewSummary: ReviewReminderSummary = {
      review_emails_sent: 0,
      review_emails_failed: 0,
      review_reminders_skipped: false,
    }
    try {
      reviewSummary = await sendReviewReminders(admin, {
        apiKey,
        siteUrl,
        cap: REMINDER_EMAIL_CAP,
        nowMs,
        // A host's first class gets a thank-you of its own.
        isFirstClass: (row) => isFirstHeldSession(admin, row.session_id),
        // Host review prompts also go to Telegram (00052).
        onHostSent: async (row) => {
          const hostId = await sessionHostId(admin, row.session_id)
          if (!hostId || !row.deadline) return
          await notifyUserTelegram(admin, hostId, telegramReviewPrompt({
            listingTitle: row.listing_title || 'your session',
            names: Array.isArray(row.people) ? row.people : [],
            deadline: formatSessionDay(row.deadline),
            reminder: row.kind === 'host_nudge',
            siteUrl,
          }))
        },
      })
    } catch (err) {
      console.error('send-reminders: review reminders failed', errorMessage(err))
    }

    let nudgeSummary: HostDateNudgeSummary = { host_nudges_sent: 0, host_nudges_failed: 0 }
    try {
      nudgeSummary = await sendHostDateNudges(admin, {
        apiKey,
        siteUrl,
        cap: REMINDER_EMAIL_CAP - reviewSummary.review_emails_sent,
        nowMs,
        onSent: (row) =>
          notifyUserTelegram(admin, row.host_id, telegramDatesNudge({
            kind: row.kind,
            classesHeld: Number(row.classes_held) || 0,
            listingId: row.listing_id,
            listingTitle: row.listing_title || 'your class',
            siteUrl,
          })),
      })
    } catch (err) {
      console.error('send-reminders: host date nudges failed', errorMessage(err))
    }

    const summary = {
      guests_scanned: 0,
      guests_sent: 0,
      hosts_scanned: 0,
      hosts_sent: 0,
      skipped: 0,
      failed: 0,
      ...reviewSummary,
      ...nudgeSummary,
    }
    let emailsLeft = REMINDER_EMAIL_CAP - reviewSummary.review_emails_sent - nudgeSummary.host_nudges_sent

    let { data: windowSessions, error: sessionError } = await admin
      .from('sessions')
      .select(
        `
        id,
        starts_at,
        duration_mins,
        host_reminder_sent_at,
        listings!inner (
          host_id,
          title,
          full_address,
          arrival_instructions,
          whats_provided,
          what_to_bring,
          photo_urls,
          users:host_id (
            email,
            display_name,
            full_name
          )
        )
      `,
      )
      .eq('status', 'open')
      .gte('starts_at', windowStart)
      .lte('starts_at', windowEnd)

    if (sessionError && /arrival_instructions/.test(sessionError.message ?? '')) {
      ;({ data: windowSessions, error: sessionError } = await admin
        .from('sessions')
        .select(
          `
        id,
        starts_at,
        duration_mins,
        host_reminder_sent_at,
        listings!inner (
          host_id,
          title,
          full_address,
          whats_provided,
          what_to_bring,
          photo_urls,
          users:host_id (
            email,
            display_name,
            full_name
          )
        )
      `,
        )
        .eq('status', 'open')
        .gte('starts_at', windowStart)
        .lte('starts_at', windowEnd))
    }

    if (sessionError) return jsonResponse({ error: sessionError.message }, 500)

    const sessions = windowSessions ?? []
    const sessionById = new Map(sessions.map((row) => [row.id, row]))
    const sessionIds = sessions.map((row) => row.id)

    if (sessionIds.length === 0) {
      console.log('send-reminders', JSON.stringify(summary))
      return jsonResponse(summary)
    }

    // Each session's own location (00059). Empty on any failure, which falls
    // back to the listing's address and no location line, as before.
    const places = await loadSessionPlaces(admin, sessionIds)

    const bookingSelect = `
        id,
        session_id,
        created_at,
        guests_count,
        guest_reminder_sent_at,
        addon_note,
        users:guest_id (
          email,
          display_name,
          full_name
        )
      `
    let { data: bookingRows, error: bookingError } = await admin
      .from('bookings')
      .select(bookingSelect)
      .eq('status', 'confirmed')
      .in('session_id', sessionIds)

    if (bookingError && /addon_note/.test(bookingError.message ?? '')) {
      ;({ data: bookingRows, error: bookingError } = await admin
        .from('bookings')
        .select(bookingSelect.replace(/\s*addon_note,\n/, '\n'))
        .eq('status', 'confirmed')
        .in('session_id', sessionIds))
    }

    if (bookingError) return jsonResponse({ error: bookingError.message }, 500)

    const bookings = bookingRows ?? []
    const guestDue = bookings.filter(
      (row) => !row.guest_reminder_sent_at && row.created_at && row.created_at < confirmedBefore,
    )
    summary.guests_scanned = guestDue.length

    for (const row of guestDue) {
      if (emailsLeft <= 0) break
      const session = sessionById.get(row.session_id)
      if (!session) {
        summary.skipped += 1
        continue
      }

      const { data: claimed, error: claimError } = await admin
        .from('bookings')
        .update({ guest_reminder_sent_at: sentAt })
        .eq('id', row.id)
        .is('guest_reminder_sent_at', null)
        .select('id')
        .maybeSingle()
      if (claimError || !claimed) {
        summary.skipped += 1
        continue
      }

      const listing = asRecord(session.listings)
      const host = userFields(listing?.users)
      const guest = userFields(row.users)
      const place = places.get(row.session_id) ?? null
      const where = sessionAddress(place, listing)
      const email = guest?.email
      const title = typeof listing?.title === 'string' ? listing.title : ''
      const startsAt = typeof session.starts_at === 'string' ? session.starts_at : ''
      if (!email || !title || !startsAt) {
        summary.failed += 1
        continue
      }

      await sendResendEmail({
        apiKey,
        to: email,
        subject: guestSessionReminderSubject(title, startsAt, sentAt),
        replyTo: GUEST_REPLY_TO,
        html: guestSessionReminderHtml({
          guestName: publicDisplayName(guest),
          listingTitle: title,
          sessionDate: formatReminderSessionDate(startsAt),
          startsAt,
          sentAt,
          duration: formatDuration(
            typeof session.duration_mins === 'number' ? session.duration_mins : null,
          ),
          fullAddress: where.fullAddress,
          arrivalInstructions: where.arrivalInstructions,
          locationName: locationLine(place),
          runsWithTeam: Boolean(place?.multiLocation),
          whatsProvided: Array.isArray(listing?.whats_provided)
            ? (listing.whats_provided as string[])
            : null,
          whatToBring: Array.isArray(listing?.what_to_bring)
            ? (listing.what_to_bring as string[])
            : null,
          hostName: publicDisplayName(host) || 'your host',
          bookingId: row.id,
          photoUrl: Array.isArray(listing?.photo_urls) ? (listing.photo_urls as string[])[0] : null,
          siteUrl,
        }),
      })
      summary.guests_sent += 1
      emailsLeft -= 1
    }

    const bookingIds = bookings.map((row) => row.id)
    const { data: addonRows } = bookingIds.length
      ? await admin.from('booking_addons').select('booking_id, name, quantity').in('booking_id', bookingIds)
      : { data: [] }
    const addonsByBooking = new Map<string, Array<{ name: string; quantity: number }>>()
    for (const row of addonRows ?? []) {
      const list = addonsByBooking.get(row.booking_id) ?? []
      list.push({ name: row.name, quantity: row.quantity })
      addonsByBooking.set(row.booking_id, list)
    }

    const grouped = groupBookingsBySession(
      bookings.map((row) => ({
        sessionId: row.session_id,
        guestName: publicDisplayName(userFields(row.users)) || 'A guest',
        guestsCount: typeof row.guests_count === 'number' ? row.guests_count : 1,
      })),
    )
    const extrasBySession = new Map<
      string,
      { addons: Array<{ name: string; quantity: number }>; notes: Array<{ name: string; note: string }> }
    >()
    for (const row of bookings) {
      const extras = extrasBySession.get(row.session_id) ?? { addons: [], notes: [] }
      extras.addons.push(...(addonsByBooking.get(row.id) ?? []))
      const note = typeof row.addon_note === 'string' ? row.addon_note.trim() : ''
      if (note) {
        extras.notes.push({
          name: publicDisplayName(userFields(row.users)) || 'A guest',
          note,
        })
      }
      extrasBySession.set(row.session_id, extras)
    }
    const hostDue = sessions.filter((row) => !row.host_reminder_sent_at && grouped.has(row.id))
    summary.hosts_scanned = hostDue.length

    for (const row of hostDue) {
      if (emailsLeft <= 0) break
      const group = grouped.get(row.id)
      if (!group) {
        summary.skipped += 1
        continue
      }

      const { data: claimed, error: claimError } = await admin
        .from('sessions')
        .update({ host_reminder_sent_at: sentAt })
        .eq('id', row.id)
        .is('host_reminder_sent_at', null)
        .select('id')
        .maybeSingle()
      if (claimError || !claimed) {
        summary.skipped += 1
        continue
      }

      const listing = asRecord(row.listings)
      const host = userFields(listing?.users)
      const email = host?.email
      const title = typeof listing?.title === 'string' ? listing.title : ''
      const startsAt = typeof row.starts_at === 'string' ? row.starts_at : ''
      if (!email || !title || !startsAt) {
        summary.failed += 1
        continue
      }

      await sendResendEmail({
        apiKey,
        to: email,
        subject: hostSessionReminderSubject(title, group.totalGuests, startsAt, sentAt),
        html: hostSessionReminderHtml({
          hostName: publicDisplayName(host),
          listingTitle: title,
          sessionDate: formatReminderSessionDate(startsAt),
          startsAt,
          sentAt,
          guests: group.guests,
          totalGuests: group.totalGuests,
          locationName: locationLine(places.get(row.id)),
          siteUrl,
          addons: sumAddonRows(extrasBySession.get(row.id)?.addons),
          notes: extrasBySession.get(row.id)?.notes,
        }),
      })
      summary.hosts_sent += 1
      emailsLeft -= 1
      // 00052. Never throws.
      const hostId = listing?.host_id
      if (typeof hostId === 'string') {
        await notifyUserTelegram(admin, hostId, telegramSessionReminder({
          dayWord: reminderWhen(startsAt, sentAt),
          listingTitle: title,
          time: formatSessionTime(startsAt),
          guestsCount: group.totalGuests,
          siteUrl,
          place: locationLine(places.get(row.id)),
        }))
      }
    }

    console.log('send-reminders', JSON.stringify(summary))
    return jsonResponse(summary)
  } catch (err) {
    const message = errorMessage(err)
    console.error('send-reminders failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

async function sessionHostId(
  // deno-lint-ignore no-explicit-any
  admin: any,
  sessionId: string,
): Promise<string | null> {
  const { data } = await admin
    .from('sessions')
    .select('listings ( host_id )')
    .eq('id', sessionId)
    .maybeSingle()
  const hostId = asRecord(asRecord(data)?.listings)?.host_id
  return typeof hostId === 'string' ? hostId : null
}

/**
 * True when no other session of this host's with a confirmed booking came
 * before this one. Compares start times rather than counting held sessions, so
 * a host with two classes back to back still gets the first-class email, once.
 */
async function isFirstHeldSession(
  // deno-lint-ignore no-explicit-any
  admin: any,
  sessionId: string,
): Promise<boolean> {
  const { data: session } = await admin
    .from('sessions')
    .select('id, starts_at, listings ( host_id )')
    .eq('id', sessionId)
    .maybeSingle()
  const hostId = asRecord(asRecord(session)?.listings)?.host_id
  if (!session || typeof hostId !== 'string') return false
  const { data: others, error } = await admin
    .from('sessions')
    .select('id, starts_at, listings!inner ( host_id ), bookings!inner ( id )')
    .eq('listings.host_id', hostId)
    .eq('bookings.status', 'confirmed')
    .neq('id', sessionId)
    .lte('starts_at', session.starts_at)
    .order('starts_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(1)
  if (error) throw new Error(error.message)
  return isEarliestSession(session, others?.[0] ?? null)
}

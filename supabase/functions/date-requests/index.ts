// POST from the listing page and Hosting (00070; DECISIONS.md, 16 December 2026).
//
//   { action: 'send', listing_id, options, group_size?, type_id?, location_id? }
//     A signed-in guest suggests 1 to 3 start times. Creates or replaces their
//     pending request, then tells the host (email, Telegram, push) at most once
//     an hour per request, and the admins on a new request.
//   { action: 'accept', request_id, starts_at }
//     The host opens one of the asked-for times (accept_date_request, run as
//     the host so add_listing_session's checks apply) and every guest it
//     answers is emailed and pushed a link straight to checkout.
//   { action: 'decline', request_id }
//     The host says no; the guest is told and can suggest other times.
//
// A failed notification never fails the request.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonResponse, textResponse } from '../_shared/http.ts'
import {
  dateRequestAcceptedGuestHtml,
  dateRequestAcceptedGuestSubject,
  dateRequestDeclinedGuestHtml,
  dateRequestDeclinedGuestSubject,
  dateRequestHostHtml,
  dateRequestHostSubject,
  GUEST_REPLY_TO,
  publicDisplayName,
  sendResendEmail,
} from '../_shared/email.ts'
import {
  adminDateRequestAlert,
  checkRequestOptions,
  dateRequestDecision,
  HOST_REQUEST_NOTIFY_GAP_MS,
  parseDateRequestBody,
  pushDateRequest,
  pushRequestAccepted,
  pushRequestDeclined,
  requestTimeLabel,
  resolveRequestChoices,
  type AcceptRequest,
  type DeclineRequest,
  type SendRequest,
  shouldNotifyHost,
  telegramDateRequest,
} from '../_shared/dateRequests.ts'
import { notifyUserTelegram } from '../_shared/telegram.ts'
import { sendTelegramToAdmins } from '../_shared/adminTelegram.ts'
import { sendPushToUser } from '../_shared/webPush.ts'
import { pushSenderFromEnv } from '../booking-messages/push.ts'

// deno-lint-ignore no-explicit-any
type Client = any

type HostRow = {
  email?: string | null
  full_name?: string | null
  display_name?: string | null
  is_suspended?: boolean | null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  try {
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const {
      data: { user },
    } = await userClient.auth.getUser()

    const parsed = parseDateRequestBody(await req.json().catch(() => null))
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, 400)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )

    if (parsed.value.action === 'send') return await send(admin, user?.id, parsed.value)
    if (!user) return jsonResponse({ error: 'Not signed in' }, 401)
    return await answer(admin, userClient, parsed.value)
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Something went wrong' }, 500)
  }
})

async function send(admin: Client, callerId: string | undefined, request: SendRequest): Promise<Response> {
  const { data: listing } = await admin
    .from('listings')
    .select(
      'id, title, host_id, is_active, review_status, max_guests, booking_cutoff_hours, accepts_date_requests, ' +
        'users!host_id (email, full_name, display_name, is_suspended)',
    )
    .eq('id', request.listingId)
    .maybeSingle()
  const host = (listing?.users ?? null) as HostRow | null

  const decision = dateRequestDecision({
    callerId,
    listing,
    hostSuspended: Boolean(host?.is_suspended),
    groupSize: request.groupSize,
  })
  if (!decision.ok) return jsonResponse({ error: decision.error }, decision.httpStatus)

  const times = checkRequestOptions(request.options, listing.booking_cutoff_hours)
  if (!times.ok) return jsonResponse({ error: times.error }, 400)

  const [{ data: types }, { data: places }] = await Promise.all([
    admin.from('listing_session_types').select('id, name').eq('listing_id', listing.id).eq('is_active', true),
    admin.from('listing_locations').select('id, label, area').eq('listing_id', listing.id).eq('is_active', true),
  ])
  const choices = resolveRequestChoices({
    typeId: request.typeId,
    locationId: request.locationId,
    activeTypeIds: (types ?? []).map((row: { id: string }) => row.id),
    activeLocationIds: (places ?? []).map((row: { id: string }) => row.id),
  })
  if (!choices.ok) return jsonResponse({ error: choices.error }, 400)

  const { data: existing } = await admin
    .from('date_requests')
    .select('id, host_notified_at')
    .eq('listing_id', listing.id)
    .eq('guest_id', callerId)
    .eq('status', 'pending')
    .maybeSingle()

  const fields = {
    options: times.value,
    group_size: request.groupSize,
    type_id: choices.value.typeId,
    location_id: choices.value.locationId,
    updated_at: new Date().toISOString(),
  }
  const saved = existing
    ? await admin.from('date_requests').update(fields).eq('id', existing.id).select('id').single()
    : await admin
        .from('date_requests')
        .insert({ ...fields, listing_id: listing.id, guest_id: callerId })
        .select('id')
        .single()
  if (saved.error) {
    // Two sends at once: the unique pending index lets one through.
    if (saved.error.code === '23505') return jsonResponse({ error: 'Already sent. Refresh to see it.' }, 409)
    return jsonResponse({ error: saved.error.message }, 500)
  }
  const requestId = saved.data.id as string

  const siteUrl = Deno.env.get('SITE_URL') ?? undefined
  const timeLabels = times.value.map((iso) => requestTimeLabel(iso))
  const { data: guest } = await admin
    .from('users')
    .select('display_name, full_name')
    .eq('id', callerId)
    .maybeSingle()
  const guestName = publicDisplayName(guest) || 'A guest'
  const hostName = publicDisplayName(host)

  let notifiedHost = false
  if (shouldNotifyHost(existing?.host_notified_at)) {
    try {
      // Claim before sending, so two quick edits send one set.
      const now = new Date()
      const { data: claimed } = await admin
        .from('date_requests')
        .update({ host_notified_at: now.toISOString() })
        .eq('id', requestId)
        .or(
          `host_notified_at.is.null,host_notified_at.lt.${new Date(now.getTime() - HOST_REQUEST_NOTIFY_GAP_MS).toISOString()}`,
        )
        .select('id')
      if (claimed?.length) {
        notifiedHost = true
        const typeName = (types ?? []).find((row: { id: string }) => row.id === choices.value.typeId)?.name
        const place = (places ?? []).find((row: { id: string }) => row.id === choices.value.locationId)
        const placeName = place ? place.label || place.area : ''
        // Only name the class or place when there is a choice to make.
        const showClass = (types ?? []).length > 1
        if (host?.email) {
          await sendResendEmail({
            apiKey: Deno.env.get('RESEND_API_KEY'),
            to: host.email,
            subject: dateRequestHostSubject(guestName, listing.title),
            html: dateRequestHostHtml({
              hostName,
              guestName,
              listingTitle: listing.title,
              timeLabels,
              groupSize: request.groupSize,
              className: showClass ? typeName : null,
              placeName,
              siteUrl,
            }),
          })
        }
        await notifyUserTelegram(
          admin,
          listing.host_id,
          telegramDateRequest({ guestName, listingTitle: listing.title, timeLabels, groupSize: request.groupSize, siteUrl }),
        )
        const sender = await pushSenderFromEnv()
        if (sender) {
          await sendPushToUser({
            admin,
            userId: listing.host_id,
            message: pushDateRequest({ guestName, listingTitle: listing.title, timeLabels }),
            sender,
          })
        }
      }
    } catch (err) {
      console.error('date-requests: host notify failed', err)
    }
  }

  if (!existing) {
    await sendTelegramToAdmins(
      admin,
      adminDateRequestAlert({
        guestName,
        listingId: listing.id,
        listingTitle: listing.title,
        hostName: hostName || 'the host',
        timeLabels,
        groupSize: request.groupSize,
        siteUrl,
      }),
    )
  }

  return jsonResponse({
    request: {
      id: requestId,
      options: times.value,
      group_size: request.groupSize,
      type_id: choices.value.typeId,
      location_id: choices.value.locationId,
      status: 'pending',
    },
    notified_host: notifiedHost,
  })
}

async function answer(
  admin: Client,
  userClient: Client,
  request: AcceptRequest | DeclineRequest,
): Promise<Response> {
  const accepting = request.action === 'accept'
  const { data, error } = accepting
    ? await userClient.rpc('accept_date_request', {
        p_request_id: request.requestId,
        p_starts_at: (request as AcceptRequest).startsAt,
      })
    : await userClient.rpc('decline_date_request', { p_request_id: request.requestId })
  if (error) return jsonResponse({ error: error.message || 'Could not save that.' }, 400)

  const requestIds: string[] = Array.isArray(data?.request_ids) ? data.request_ids : []
  const sessionId: string | null = data?.session_id ?? null
  const startsAt: string | null = data?.starts_at ?? null

  let notified = 0
  try {
    if (requestIds.length) {
      // Claim first: each guest hears once, even if the host taps twice.
      const { data: claimed } = await admin
        .from('date_requests')
        .update({ guest_notified_at: new Date().toISOString() })
        .in('id', requestIds)
        .is('guest_notified_at', null)
        .select('guest_id, listing_id')
      const rows = (claimed ?? []) as Array<{ guest_id: string; listing_id: string }>
      if (rows.length) {
        const listingId = rows[0].listing_id
        const [{ data: listing }, { data: guests }] = await Promise.all([
          admin
            .from('listings')
            .select('id, title, users!host_id (full_name, display_name)')
            .eq('id', listingId)
            .maybeSingle(),
          admin.from('users').select('id, email, full_name, display_name').in('id', rows.map((row) => row.guest_id)),
        ])
        const hostName = publicDisplayName(listing?.users as HostRow | null) || 'Your host'
        const title = listing?.title ?? 'your experience'
        const siteUrl = Deno.env.get('SITE_URL') ?? undefined
        const timeLabel = startsAt ? requestTimeLabel(startsAt) : ''
        const sender = await pushSenderFromEnv()
        for (const guest of guests ?? []) {
          if (guest.email) {
            await sendResendEmail({
              apiKey: Deno.env.get('RESEND_API_KEY'),
              to: guest.email,
              replyTo: GUEST_REPLY_TO,
              subject: accepting
                ? dateRequestAcceptedGuestSubject(hostName, timeLabel)
                : dateRequestDeclinedGuestSubject(hostName, title),
              html: accepting
                ? dateRequestAcceptedGuestHtml({
                    guestName: publicDisplayName(guest),
                    hostName,
                    listingTitle: title,
                    listingId,
                    sessionId: sessionId ?? '',
                    timeLabel,
                    siteUrl,
                  })
                : dateRequestDeclinedGuestHtml({
                    guestName: publicDisplayName(guest),
                    hostName,
                    listingTitle: title,
                    listingId,
                    siteUrl,
                  }),
            })
          }
          if (sender) {
            await sendPushToUser({
              admin,
              userId: guest.id,
              message: accepting
                ? pushRequestAccepted({ hostName, listingTitle: title, timeLabel, listingId, sessionId: sessionId ?? '' })
                : pushRequestDeclined({ hostName, listingTitle: title, listingId }),
              sender,
            })
          }
          notified += 1
        }
      }
    }
  } catch (err) {
    console.error('date-requests: guest notify failed', err)
  }

  return jsonResponse(
    accepting
      ? { accepted: true, session_id: sessionId, starts_at: startsAt, answered: requestIds.length, notified }
      : { declined: true, notified },
  )
}

import Stripe from 'https://esm.sh/stripe@13.3.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  guestCancelDecision,
  hostPayoutAfterGuestCancel,
  refundAmountForCancel,
  shouldEmailCancellation,
} from '../_shared/booking.ts'
import { cancelOneBooking } from '../_shared/cancelBooking.ts'
import {
  bookingReference,
  formatReminderSessionDate,
  formatSessionDate,
  publicDisplayName,
  resolvePaymentMethod,
  sendCancellationEmails,
  sendHostSessionCancelledEmail,
} from '../_shared/email.ts'
import { emailCompanionsCancelled } from '../_shared/companions.ts'
import { notifyUserTelegram, telegramGuestCancelled } from '../_shared/telegram.ts'
import { asRecord, jsonResponse, textResponse } from '../_shared/http.ts'
import { loadSessionPlace, locationLine } from '../_shared/locations.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', {
  apiVersion: '2023-10-16',
  httpClient: Stripe.createFetchHttpClient(),
})

function adminClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  )
}

async function notifyCancellation(
  admin: ReturnType<typeof adminClient>,
  options: {
    cancelledBy: 'guest' | 'host'
    refundAmount: number
    bookingId: string
    guestId: string | null | undefined
    hostId: string | null | undefined
    listingTitle: string | null | undefined
    listingId?: string | null
    listingCategory?: string | null
    hasOtherSessions?: boolean
    sessionStartsAt: string | null | undefined
    guestsCount: number
    paymentRail?: string | null
    stripePaymentId?: string | null
    hostPayoutAmount?: number | null
    /** For a guest cancel: tells the host which of several locations (00059). */
    sessionId?: string | null
  },
) {
  try {
    const locationName =
      options.cancelledBy === 'guest' ? locationLine(await loadSessionPlace(admin, options.sessionId)) : ''
    const [guestResult, hostResult] = await Promise.all([
      options.guestId
        ? admin.from('users').select('email, full_name, display_name').eq('id', options.guestId).maybeSingle()
        : Promise.resolve({ data: null }),
      options.hostId
        ? admin.from('users').select('email, full_name, display_name').eq('id', options.hostId).maybeSingle()
        : Promise.resolve({ data: null }),
    ])

    const paymentMethod = await resolvePaymentMethod({
      paymentRail: options.paymentRail,
      retrieveIntent: options.stripePaymentId
        ? () =>
            stripe.paymentIntents.retrieve(options.stripePaymentId as string, {
              expand: ['latest_charge'],
            })
        : undefined,
    })

    await sendCancellationEmails({
      apiKey: Deno.env.get('RESEND_API_KEY'),
      cancelledBy: options.cancelledBy,
      refundAmountCents: options.refundAmount,
      bookingReference: bookingReference(options.bookingId),
      listingTitle: options.listingTitle || 'your session',
      sessionDate: options.sessionStartsAt ? formatSessionDate(options.sessionStartsAt) : '',
      guestEmail: guestResult.data?.email,
      hostEmail: hostResult.data?.email,
      guestName: publicDisplayName(guestResult.data),
      hostName: publicDisplayName(hostResult.data) || 'your host',
      listingId: options.listingId,
      listingCategory: options.listingCategory,
      hasOtherSessions: options.hasOtherSessions,
      paymentRail: options.paymentRail,
      guestsCount: options.guestsCount,
      paymentMethod,
      hostPayoutCents: hostPayoutAfterGuestCancel(
        options.hostPayoutAmount ?? 0,
        options.refundAmount,
      ),
      locationName,
      siteUrl: Deno.env.get('SITE_URL'),
    })
    // Friends who took a seat (00050). A guest cancel names the booker; a host
    // cancel names the host.
    await emailCompanionsCancelled(admin, {
      bookingId: options.bookingId,
      cancelledByName:
        options.cancelledBy === 'guest'
          ? publicDisplayName(guestResult.data) || 'The person who booked'
          : publicDisplayName(hostResult.data) || 'Your host',
      listingTitle: options.listingTitle || 'your session',
      sessionDate: options.sessionStartsAt ? formatSessionDate(options.sessionStartsAt) : '',
      listingId: options.listingId,
      apiKey: Deno.env.get('RESEND_API_KEY'),
      siteUrl: Deno.env.get('SITE_URL'),
    })
    // The host made a host cancel themselves, so only a guest cancel goes to
    // Telegram (00052). Never throws.
    if (options.cancelledBy === 'guest') {
      await notifyUserTelegram(admin, options.hostId, telegramGuestCancelled({
        guestName: publicDisplayName(guestResult.data) || 'A guest',
        listingTitle: options.listingTitle || 'your session',
        when: options.sessionStartsAt ? formatReminderSessionDate(options.sessionStartsAt) : '',
        siteUrl: Deno.env.get('SITE_URL'),
        place: locationName,
      }))
    }
  } catch (err) {
    console.error('cancel-booking: email failed', err)
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')

  try {
    const authHeader = req.headers.get('Authorization')
    const supabaseAuth = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader ?? '' } } },
    )
    const {
      data: { user },
    } = await supabaseAuth.auth.getUser()
    if (!user) return textResponse('Unauthorized', 401)

    const body = await req.json()
    const admin = adminClient()
    console.log('cancel-booking invoked', {
      user_id: user.id,
      booking_id: body?.booking_id ?? null,
      session_id: body?.session_id ?? null,
    })

    if (body?.session_id) {
      const { data: session, error } = await admin
        .from('sessions')
        .select(
          `
          id,
          listing_id,
          starts_at,
          listings!inner ( id, host_id, title, category ),
          bookings ( id, status, guests_count, total_amount, platform_fee, stripe_payment_id, session_id, guest_id, payment_rail, host_payout_amount )
        `,
        )
        .eq('id', body.session_id)
        .single()

      if (error || !session) return jsonResponse({ error: 'Session not found' }, 404)
      const listing = asRecord(session.listings)
      if (listing?.host_id !== user.id) return textResponse('Forbidden', 403)

      const active = (session.bookings ?? []).filter(
        (booking: { status: string }) => booking.status === 'pending' || booking.status === 'confirmed',
      )

      const { data: otherSessions } = await admin
        .from('sessions')
        .select('id')
        .eq('listing_id', session.listing_id)
        .eq('status', 'open')
        .gt('starts_at', new Date().toISOString())
        .neq('id', session.id)
        .limit(1)
      const hasOtherSessions = (otherSessions ?? []).length > 0

      const results = []
      for (const booking of active) {
        const refundAmount = refundAmountForCancel({
          status: booking.status,
          cancelledBy: 'host',
          totalAmount: booking.total_amount,
          platformFee: booking.platform_fee,
          sessionStartsAt: session.starts_at,
        })
        const result = await cancelOneBooking({ admin, stripe, booking, cancelledBy: 'host', refundAmount })
        if ('error' in result) return jsonResponse({ error: result.error }, result.status ?? 500)
        // Another request got here first and has already told the guest.
        if (result.already_cancelled) continue
        if (shouldEmailCancellation(booking.status)) {
          await notifyCancellation(admin, {
            cancelledBy: 'host',
            refundAmount: result.refund_amount ?? refundAmount,
            bookingId: booking.id,
            guestId: booking.guest_id,
            hostId: listing?.host_id,
            listingTitle: listing?.title,
            listingId: listing?.id ?? session.listing_id,
            listingCategory: listing?.category,
            hasOtherSessions,
            sessionStartsAt: session.starts_at,
            guestsCount: booking.guests_count,
            paymentRail: booking.payment_rail,
            stripePaymentId: booking.stripe_payment_id,
            hostPayoutAmount: booking.host_payout_amount,
          })
        }
        results.push(result)
      }

      if (results.length > 0) {
        const { data: strikeCount } = await admin.rpc('apply_host_strike', {
          p_host_id: user.id,
          p_session_id: session.id,
        })
        const { data: hostProfile } = await admin
          .from('users')
          .select('email, full_name, display_name')
          .eq('id', user.id)
          .maybeSingle()
        const confirmedGuests = active
          .filter((booking: { status: string }) => booking.status === 'confirmed')
          .reduce((sum: number, booking: { guests_count?: number }) => sum + (booking.guests_count || 0), 0)
        await sendHostSessionCancelledEmail({
          apiKey: Deno.env.get('RESEND_API_KEY'),
          hostEmail: hostProfile?.email,
          hostName: publicDisplayName(hostProfile),
          listingTitle: listing?.title || 'your session',
          sessionDate: session.starts_at ? formatSessionDate(session.starts_at) : '',
          guestCount: confirmedGuests || active.reduce((sum: number, booking: { guests_count?: number }) => sum + (booking.guests_count || 0), 0),
          strikeCount: typeof strikeCount === 'number' ? strikeCount : 1,
          siteUrl: Deno.env.get('SITE_URL'),
        })
      }
      return jsonResponse({ cancelled: results.length })
    }

    if (!body?.booking_id) {
      return jsonResponse({ error: 'booking_id or session_id is required' }, 400)
    }

    const { data: booking, error } = await admin
      .from('bookings')
      .select(
        `
        id,
        status,
        guests_count,
        total_amount,
        platform_fee,
        stripe_payment_id,
        session_id,
        guest_id,
        payment_rail,
        host_payout_amount,
        sessions ( starts_at, spots_remaining, listings ( id, title, host_id, category ) )
      `,
      )
      .eq('id', body.booking_id)
      .single()

    if (error || !booking) return jsonResponse({ error: 'Booking not found' }, 404)
    if (booking.guest_id !== user.id) return textResponse('Forbidden', 403)

    const decision = guestCancelDecision(booking.status)
    if (!decision.allow) {
      return jsonResponse({ error: decision.message }, decision.status ?? 400)
    }

    const session = asRecord(booking.sessions)
    if (!session?.starts_at || new Date(session.starts_at) <= new Date()) {
      return jsonResponse({ error: 'This booking can no longer be cancelled' }, 400)
    }

    const refundAmount = refundAmountForCancel({
      status: booking.status,
      cancelledBy: 'guest',
      totalAmount: booking.total_amount,
      platformFee: booking.platform_fee,
      sessionStartsAt: session.starts_at,
    })

    const result = await cancelOneBooking({ admin, stripe, booking, cancelledBy: 'guest', refundAmount })
    if ('error' in result) return jsonResponse({ error: result.error }, result.status ?? 500)
    // A second tap: the first request refunded, gave the spots back and emailed.
    if (result.already_cancelled) return jsonResponse(result)

    // A pending row was never charged. Don't email a refund that does not exist.
    if (booking.status !== 'pending') {
      const listing = asRecord(session.listings)
      const { data: otherSessions } = listing?.id
        ? await admin
            .from('sessions')
            .select('id')
            .eq('listing_id', listing.id)
            .eq('status', 'open')
            .gt('starts_at', new Date().toISOString())
            .limit(1)
        : { data: [] }
      await notifyCancellation(admin, {
        cancelledBy: 'guest',
        refundAmount: result.refund_amount ?? refundAmount,
        bookingId: booking.id,
        guestId: booking.guest_id,
        hostId: listing?.host_id,
        listingTitle: listing?.title,
        listingId: listing?.id,
        listingCategory: listing?.category,
        hasOtherSessions: (otherSessions ?? []).length > 0,
        sessionStartsAt: session.starts_at,
        guestsCount: booking.guests_count,
        paymentRail: booking.payment_rail,
        stripePaymentId: booking.stripe_payment_id,
        hostPayoutAmount: booking.host_payout_amount,
        sessionId: booking.session_id,
      })
    }
    return jsonResponse(result)
  } catch (err) {
    return jsonResponse({ error: err.message }, 500)
  }
})

// Cancels one booking and refunds it, for cancel-booking (a guest's own cancel,
// or a host cancelling a session).
//
// The refund goes to Stripe before the row is marked cancelled, so a crash in
// between can never leave a guest cancelled and not refunded. That order needs
// two guards, because two requests for the same booking can both read it as
// confirmed (a double tap, or someone sending many at once):
//
// 1. Every cancel of a booking uses the same Stripe idempotency key, so Stripe
//    makes one refund however many requests arrive.
// 2. Only the request that moves the row to cancelled gives the spots back.
//    The rest get already_cancelled, and the caller sends no emails for them.

import { spotsToRestore } from './booking.ts'

export type CancellableBooking = {
  id: string
  status: string
  guests_count: number
  total_amount: number
  stripe_payment_id: string | null
  session_id: string
}

export type StripeRefunds = {
  paymentIntents: { cancel(id: string): Promise<unknown> }
  refunds: {
    create(
      params: { payment_intent: string; amount?: number },
      options: { idempotencyKey: string },
    ): Promise<{ id: string }>
  }
}

// deno-lint-ignore no-explicit-any
type AdminClient = { from(table: string): any }

export type CancelResult =
  | { ok: true; refund_amount: number; already_cancelled?: true }
  | { error: string; status?: number }

export const CANCEL_IN_PROGRESS_MESSAGE = 'This booking is already being cancelled. Refresh in a minute.'

/**
 * No amount in the key on purpose. If the refund tier changes between two
 * requests, Stripe refuses the second instead of refunding again.
 */
export function cancelRefundKey(bookingId: string): string {
  return `cancel-refund:${bookingId}`
}

/** Another request with this booking's key is still running, or used another amount. */
export function isIdempotencyConflict(err: unknown): boolean {
  const { type, code, rawType } = (err ?? {}) as { type?: string; code?: string; rawType?: string }
  return (
    type === 'StripeIdempotencyError' || rawType === 'idempotency_error' || code === 'idempotency_key_in_use'
  )
}

async function reversePayment(
  stripe: StripeRefunds,
  booking: CancellableBooking,
  refundAmount: number,
): Promise<string | null> {
  if (!booking.stripe_payment_id) return null
  const options = { idempotencyKey: cancelRefundKey(booking.id) }

  if (booking.status === 'pending') {
    try {
      await stripe.paymentIntents.cancel(booking.stripe_payment_id)
      return null
    } catch {
      // Paid just now, before the webhook confirmed it.
      if (booking.total_amount <= 0) return null
      const refund = await stripe.refunds.create({ payment_intent: booking.stripe_payment_id }, options)
      return refund.id
    }
  }

  if (refundAmount <= 0) return null
  const refund = await stripe.refunds.create(
    { payment_intent: booking.stripe_payment_id, amount: refundAmount },
    options,
  )
  return refund.id
}

async function isCancelled(admin: AdminClient, bookingId: string): Promise<boolean> {
  const { data } = await admin.from('bookings').select('status').eq('id', bookingId).maybeSingle()
  return data?.status === 'cancelled'
}

export async function cancelOneBooking(options: {
  admin: AdminClient
  stripe: StripeRefunds
  booking: CancellableBooking
  cancelledBy: 'guest' | 'host'
  refundAmount: number
}): Promise<CancelResult> {
  const { admin, stripe, booking, cancelledBy, refundAmount } = options
  if (booking.status !== 'pending' && booking.status !== 'confirmed') {
    return { error: 'Booking cannot be cancelled' }
  }

  let stripeRefundId: string | null
  try {
    stripeRefundId = await reversePayment(stripe, booking, refundAmount)
  } catch (err) {
    if (await isCancelled(admin, booking.id)) {
      return { ok: true, refund_amount: refundAmount, already_cancelled: true }
    }
    if (isIdempotencyConflict(err)) return { error: CANCEL_IN_PROGRESS_MESSAGE, status: 409 }
    throw err
  }

  const recordedRefund = stripeRefundId && booking.status === 'pending' ? booking.total_amount : refundAmount
  const { data: updated, error: bookingError } = await admin
    .from('bookings')
    .update({
      status: 'cancelled',
      cancelled_by: cancelledBy,
      cancelled_at: new Date().toISOString(),
      refund_amount: recordedRefund,
      stripe_refund_id: stripeRefundId,
    })
    .eq('id', booking.id)
    .in('status', ['pending', 'confirmed'])
    .select('id')

  if (bookingError) return { error: bookingError.message }
  if (!updated?.length) {
    return { ok: true, refund_amount: refundAmount, already_cancelled: true }
  }

  const restore = spotsToRestore(booking.status, booking.guests_count)
  console.log('cancel-booking wrote', {
    booking_id: booking.id,
    cancelled_by: cancelledBy,
    refund_amount: recordedRefund,
    stripe_refund_id: stripeRefundId,
    spots_restored: restore,
  })

  if (restore > 0) {
    const { data: session, error: sessionError } = await admin
      .from('sessions')
      .select('spots_remaining, spots_total, status')
      .eq('id', booking.session_id)
      .single()

    if (sessionError) return { error: sessionError.message }

    await admin
      .from('sessions')
      .update({
        spots_remaining: session.spots_remaining + restore,
        status: session.status === 'full' ? 'open' : session.status,
      })
      .eq('id', booking.session_id)
  }

  return { ok: true, refund_amount: refundAmount }
}

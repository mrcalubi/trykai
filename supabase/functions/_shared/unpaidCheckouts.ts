// Checkouts that were started and not paid.
//
// The rule: a pending booking is only cancelled once its PaymentIntent can no
// longer be paid. A declined card is not that. Stripe lets the guest try
// another card on the same PaymentIntent and the payment form stays open, so
// the booking stays pending too (DECISIONS.md, 29 December 2026).
//
// - releaseLeftCheckouts: guests who close the tab never cancel, and a pending
//   booking stops the host changing or removing that date. release-payout runs
//   this every hour.
// - refundLatePayment: the safety net. If money still arrives for a booking
//   that was already cancelled, it goes straight back and the team is told.

import { paymentIntentAlreadyCaptured, unpaidCheckoutCancelPatch } from './booking.ts'
import { bookingReference, escapeHtml, formatCents } from './email.ts'

/** How long a guest has to pay before the checkout is closed for them. */
export const UNPAID_CHECKOUT_MINUTES = 120
/** Per hourly run, so a backlog cannot hold up the payout job. */
export const LEFT_CHECKOUTS_PER_RUN = 25

export type StripeIntents = {
  paymentIntents: {
    cancel(id: string): Promise<unknown>
    retrieve(id: string): Promise<{ status?: string | null }>
  }
}

// deno-lint-ignore no-explicit-any
type AdminClient = { from(table: string): any }

/** canceled, or what Stripe says the intent is now, or null if Stripe can't be reached. */
export async function intentStatusAfterCancel(
  stripe: StripeIntents,
  paymentIntentId: string,
): Promise<string | null> {
  try {
    await stripe.paymentIntents.cancel(paymentIntentId)
    return 'canceled'
  } catch {
    try {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId)
      return intent.status ?? null
    } catch {
      return null
    }
  }
}

/**
 * Closes checkouts nobody paid within UNPAID_CHECKOUT_MINUTES: the
 * PaymentIntent first, then the booking. One that Stripe says is paid or being
 * paid is kept for the webhook. Never throws, so it cannot fail the payout run.
 * Returns how many were closed.
 */
export async function releaseLeftCheckouts(options: {
  admin: AdminClient
  stripe: StripeIntents
  now?: number
}): Promise<number> {
  const { admin, stripe } = options
  const startedBefore = new Date((options.now ?? Date.now()) - UNPAID_CHECKOUT_MINUTES * 60_000).toISOString()
  let released = 0
  try {
    // Newest first: one that can never be closed must not block the rest.
    const { data, error } = await admin
      .from('bookings')
      .select('id, stripe_payment_id')
      .eq('status', 'pending')
      .lt('created_at', startedBefore)
      .order('created_at', { ascending: false })
      .limit(LEFT_CHECKOUTS_PER_RUN)
    if (error) throw new Error(error.message)

    for (const booking of data as Array<{ id: string; stripe_payment_id: string | null }>) {
      if (booking.stripe_payment_id) {
        const status = await intentStatusAfterCancel(stripe, booking.stripe_payment_id)
        if (status === 'succeeded') {
          console.error('unpaid checkouts: paid but still pending, check the webhook', booking.id)
        }
        if (status === null || paymentIntentAlreadyCaptured(status)) continue
      }
      const { data: updated } = await admin
        .from('bookings')
        .update(unpaidCheckoutCancelPatch('guest'))
        .eq('id', booking.id)
        .eq('status', 'pending')
        .select('id')
      if (updated?.length) released += 1
    }
  } catch (err) {
    console.error('unpaid checkouts: could not close them', err)
  }
  return released
}

export type LatePaymentBooking = {
  id: string
  status: string
  total_amount: number
  refund_amount?: number | null
  stripe_refund_id?: string | null
  stripe_charge_id?: string | null
  host_payout_amount?: number | null
}

/**
 * A payment that landed on a booking cancelled before it was ever confirmed.
 * Stripe can send the same success event again after a real booking was
 * confirmed and then cancelled. Those carry a charge and a host payout, and
 * must never be refunded here: the guest got what the policy gives.
 */
export function isPaymentForUnpaidCancelled(booking: LatePaymentBooking): boolean {
  return (
    booking.status === 'cancelled' &&
    !booking.stripe_charge_id &&
    booking.host_payout_amount == null &&
    !booking.stripe_refund_id &&
    !(Number(booking.refund_amount) > 0)
  )
}

/**
 * Refunds it in full and records it on the booking. Throws if either fails, so
 * Stripe sends the event again; the idempotency key keeps it to one refund.
 */
export async function refundLatePayment(options: {
  admin: AdminClient
  stripe: {
    refunds: {
      create(
        params: { payment_intent: string; metadata: Record<string, string> },
        options: { idempotencyKey: string },
      ): Promise<{ id: string }>
    }
  }
  booking: LatePaymentBooking
  paymentIntentId: string
  chargeId: string | null
}): Promise<string> {
  const { admin, stripe, booking, paymentIntentId, chargeId } = options
  const refund = await stripe.refunds.create(
    {
      payment_intent: paymentIntentId,
      // metadata.booking_id: charge.refunded leaves the refund id to us.
      metadata: { booking_id: booking.id, kind: 'late_payment' },
    },
    { idempotencyKey: `late-payment-refund:${booking.id}` },
  )
  const { error } = await admin
    .from('bookings')
    .update({
      refund_amount: booking.total_amount,
      stripe_refund_id: refund.id,
      stripe_charge_id: chargeId,
    })
    .eq('id', booking.id)
    .eq('status', 'cancelled')
  if (error) throw new Error(`late payment refund ${refund.id} not recorded: ${error.message}`)
  return refund.id
}

/** To the team. The guest is not emailed, so someone should write to them. */
export function latePaymentRefundedEmail(options: {
  booking: LatePaymentBooking
  refundId: string
  guestEmail: string | null
}): { subject: string; html: string } {
  const { booking, refundId, guestEmail } = options
  const reference = bookingReference(booking.id)
  const amount = `S${formatCents(booking.total_amount)}`
  return {
    subject: `Refunded a late payment: ${reference}, ${amount}`,
    html: `
      <h2>A guest paid for a booking that was already cancelled</h2>
      <p>We refunded the full ${escapeHtml(amount)}. There is no booking and the guest has not been emailed.</p>
      <p>Guest: ${escapeHtml(guestEmail ?? 'unknown')}<br>Booking reference: ${escapeHtml(reference)}<br>Refund: ${escapeHtml(refundId)}</p>
      <p>Please write to them: the refund is on its way, and they can book again.</p>
    `,
  }
}

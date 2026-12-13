// Gives back the uses of a promo code held by a guest's own unpaid checkouts,
// before they start a new one with that code (check-promo-code and
// create-payment-intent).
//
// A checkout claims a use as soon as its pending booking is made. Cancel in
// checkout gives it back (abandon-checkout), but closing the tab, refreshing or
// going back leaves the booking pending for good, and Stripe never cancels the
// PaymentIntent by itself. Without this a once-per-account code would tell that
// guest "You've already used this code" though they never paid.
//
// Same rules as abandon-checkout: cancel the PaymentIntent first, and keep the
// booking if Stripe says it was paid or is being paid.

import { paymentIntentAlreadyCaptured, unpaidCheckoutCancelPatch } from './booking.ts'
import { PROMO_CHECKOUT_IN_FLIGHT_MINUTES } from './promo.ts'

type HeldCheckout = {
  booking_id: string
  created_at: string
  bookings: { status: string; stripe_payment_id: string | null } | null
}

type StripeIntents = {
  paymentIntents: {
    cancel(id: string): Promise<unknown>
    retrieve(id: string): Promise<{ status?: string | null }>
  }
}

// deno-lint-ignore no-explicit-any
type AdminClient = { from(table: string): any }

/** canceled, or what Stripe says the intent is now, or null if Stripe can't be reached. */
async function intentStatusAfterCancel(stripe: StripeIntents, paymentIntentId: string): Promise<string | null> {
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

/** Whether this held checkout can be released now (before asking Stripe). */
export function canReleaseHeldCheckout(checkout: HeldCheckout, now: number): boolean {
  if (checkout.bookings?.status !== 'pending') return false
  if (checkout.bookings.stripe_payment_id) return true
  // No PaymentIntent yet: a create-payment-intent call may still be running.
  return Date.parse(checkout.created_at) <= now - PROMO_CHECKOUT_IN_FLIGHT_MINUTES * 60_000
}

/** Cancels this guest's unpaid checkouts holding the code. Returns how many were released. */
export async function releaseOwnUnpaidPromoCheckouts(options: {
  admin: AdminClient
  stripe: StripeIntents
  promoId: string
  userId: string
  now?: number
}): Promise<number> {
  const { admin, stripe, promoId, userId } = options
  const now = options.now ?? Date.now()

  const { data, error } = await admin
    .from('promo_redemptions')
    .select('booking_id, created_at, bookings(status, stripe_payment_id)')
    .eq('promo_code_id', promoId)
    .eq('user_id', userId)
    .eq('status', 'pending')
  if (error || !Array.isArray(data)) return 0

  let released = 0
  for (const checkout of data as HeldCheckout[]) {
    if (!canReleaseHeldCheckout(checkout, now)) continue
    const intentId = checkout.bookings?.stripe_payment_id
    if (intentId) {
      const intentStatus = await intentStatusAfterCancel(stripe, intentId)
      if (intentStatus === null || paymentIntentAlreadyCaptured(intentStatus)) continue
    }
    // The redemption follows the booking to cancelled (00063 trigger).
    const { data: updated } = await admin
      .from('bookings')
      .update(unpaidCheckoutCancelPatch('guest'))
      .eq('id', checkout.booking_id)
      .eq('status', 'pending')
      .select('id')
    if (Array.isArray(updated) && updated.length > 0) released += 1
  }
  return released
}

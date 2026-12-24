// Promo codes (DECISIONS.md, 10 December 2026). Shared by create-payment-intent,
// check-promo-code, admin-promo-codes and the browser (src/lib/promo.js), so the
// discount a guest sees at checkout is the one they are charged.
//
// A promo only ever comes out of TryKai's guest booking fee, and never so far
// that the fee left over fails to cover Stripe's own fee on what the guest
// pays. Hosts are paid exactly as without the promo.

import type { PaymentRail } from './booking.ts'

export const PROMO_CODE_PATTERN = /^[A-Z0-9]{3,20}$/
export const PROMO_KINDS = ['percent', 'fixed'] as const
export type PromoKind = (typeof PROMO_KINDS)[number]

/** Stripe fee estimates in Singapore, the same ones the PayNow tiers assume. */
export const STRIPE_CARD_RATE = 0.034
export const STRIPE_CARD_FIXED_CENTS = 50
export const STRIPE_PAYNOW_RATE = 0.013

export type PromoTerms = {
  code: string
  kind: PromoKind
  percent_off: number | null
  amount_off_cents: number | null
  max_off_cents: number | null
  min_spend_cents: number | null
}

export function normalisePromoCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const code = value.trim().toUpperCase()
  return PROMO_CODE_PATTERN.test(code) ? code : null
}

export function stripeFeeEstimateCents(chargeCents: number, rail: PaymentRail): number {
  if (chargeCents <= 0) return 0
  return rail === 'paynow'
    ? Math.ceil(chargeCents * STRIPE_PAYNOW_RATE)
    : Math.ceil(chargeCents * STRIPE_CARD_RATE) + STRIPE_CARD_FIXED_CENTS
}

/** What the code asks for on this total, before the fee cap. */
export function promoRequestedCents(promo: PromoTerms, totalAmount: number): number {
  if (promo.min_spend_cents && totalAmount < promo.min_spend_cents) return 0
  let off = 0
  if (promo.kind === 'percent') {
    off = Math.floor((totalAmount * Number(promo.percent_off ?? 0)) / 100)
    if (promo.max_off_cents != null) off = Math.min(off, promo.max_off_cents)
  } else {
    off = Number(promo.amount_off_cents ?? 0)
  }
  return Math.max(0, Math.floor(off))
}

/**
 * The most TryKai can take off this booking and still cover Stripe's fee from
 * what is left of the booking fee.
 */
export function promoFeeRoomCents(totalAmount: number, platformFee: number, rail: PaymentRail): number {
  let room = Math.max(0, platformFee - stripeFeeEstimateCents(totalAmount, rail))
  // Taking money off also lowers Stripe's fee, so step up while it still covers.
  while (
    room < platformFee &&
    platformFee - (room + 1) >= stripeFeeEstimateCents(totalAmount - (room + 1), rail)
  ) {
    room += 1
  }
  return room
}

export function promoDiscountCents(options: {
  promo: PromoTerms | null | undefined
  totalAmount: number
  platformFee: number
  rail: PaymentRail
}): number {
  if (!options.promo) return 0
  const requested = promoRequestedCents(options.promo, options.totalAmount)
  if (requested <= 0) return 0
  return Math.min(requested, promoFeeRoomCents(options.totalAmount, options.platformFee, options.rail))
}

/** A charge with the promo taken off the total and TryKai's fee, never the host's share. */
export function withPromo<T extends { totalAmount: number; platformFee: number }>(
  charge: T,
  promo: PromoTerms | null | undefined,
  rail: PaymentRail,
): T & { promoDiscount: number } {
  const promoDiscount = promoDiscountCents({
    promo,
    totalAmount: charge.totalAmount,
    platformFee: charge.platformFee,
    rail,
  })
  return {
    ...charge,
    totalAmount: charge.totalAmount - promoDiscount,
    platformFee: charge.platformFee - promoDiscount,
    promoDiscount,
  }
}

export type PromoRow = PromoTerms & {
  id: string
  active: boolean
  starts_at: string | null
  ends_at: string | null
  max_uses: number | null
  once_per_account: boolean
}

/**
 * What a guest is told. A paused code, one not live yet and one past its end
 * date all read as not_found (DECISIONS.md, 14 December 2026): guests aren't
 * told a code exists but is switched off. The dates and Pause still work.
 */
export type PromoUnavailable = 'not_found' | 'used_up' | 'already_used'

export const PROMO_UNAVAILABLE_MESSAGES: Record<PromoUnavailable, string> = {
  not_found: "That code doesn't exist. Check the spelling?",
  used_up: 'That code has been fully claimed.',
  already_used: "You've already used this code.",
}

/**
 * The reason claim_promo_redemption gave, as a guest-facing reason. The
 * database still says 'paused', 'not_started' or 'ended'; those, and anything
 * unknown, read as not_found.
 */
export function promoClaimUnavailable(result: unknown): PromoUnavailable {
  return result === 'used_up' || result === 'already_used' ? result : 'not_found'
}

/**
 * How long someone else's unpaid checkout holds a use of a code. A guest who
 * closes the tab never cancels their pending booking, so after this the use
 * is free for others. Must match claim_promo_redemption (00068).
 */
export const PROMO_CHECKOUT_HOLD_MINUTES = 60

/**
 * A guest's own unpaid checkout this new (and with no PaymentIntent yet) may
 * still be another create-payment-intent call running, so it is left alone.
 */
export const PROMO_CHECKOUT_IN_FLIGHT_MINUTES = 2

export type PromoUse = { user_id: string; status: string; created_at: string }

/**
 * The uses that count against a code for this guest now. Paid uses always
 * count; cancelled ones never do. An unpaid checkout counts if it is this
 * guest's own (create-payment-intent releases those first, see
 * promoCheckout.ts, so what is left is really in progress or being paid) or if
 * it started within PROMO_CHECKOUT_HOLD_MINUTES.
 */
export function promoUseCounts(
  uses: PromoUse[] | null | undefined,
  userId: string,
  now: number,
): { usesSoFar: number; usesByThisUser: number } {
  const holdFrom = now - PROMO_CHECKOUT_HOLD_MINUTES * 60_000
  let usesSoFar = 0
  let usesByThisUser = 0
  for (const use of uses ?? []) {
    if (use.status === 'cancelled') continue
    const own = use.user_id === userId
    if (own) usesByThisUser += 1
    if (use.status !== 'pending' || own || Date.parse(use.created_at) > holdFrom) usesSoFar += 1
  }
  return { usesSoFar, usesByThisUser }
}

/** Why a code can't be used now, or null if it can. Count uses with promoUseCounts. */
export function promoUnavailableReason(options: {
  promo: PromoRow | null | undefined
  now: number
  usesSoFar: number
  usesByThisUser: number
}): PromoUnavailable | null {
  const { promo } = options
  if (!promo || !promo.active) return 'not_found'
  if (promo.starts_at && Date.parse(promo.starts_at) > options.now) return 'not_found'
  if (promo.ends_at && Date.parse(promo.ends_at) <= options.now) return 'not_found'
  if (promo.max_uses != null && options.usesSoFar >= promo.max_uses) return 'used_up'
  if (promo.once_per_account && options.usesByThisUser > 0) return 'already_used'
  return null
}

export type PromoState = 'deleted' | 'paused' | 'scheduled' | 'ended' | 'used_up' | 'live'

/** What the team sees on /admin/promo-codes. `uses` is paid plus in checkout. */
export function promoState(
  promo: Pick<PromoRow, 'active' | 'starts_at' | 'ends_at' | 'max_uses'> & { deleted_at?: string | null },
  uses: number,
  now: number,
): PromoState {
  if (promo.deleted_at) return 'deleted'
  if (promo.ends_at && Date.parse(promo.ends_at) <= now) return 'ended'
  if (promo.max_uses != null && uses >= promo.max_uses) return 'used_up'
  if (!promo.active) return 'paused'
  if (promo.starts_at && Date.parse(promo.starts_at) > now) return 'scheduled'
  return 'live'
}

/** The terms a guest's browser needs to show the discount, nothing internal. */
export function publicPromoTerms(promo: PromoRow): PromoTerms {
  return {
    code: promo.code,
    kind: promo.kind,
    percent_off: promo.percent_off,
    amount_off_cents: promo.amount_off_cents,
    max_off_cents: promo.max_off_cents,
    min_spend_cents: promo.min_spend_cents,
  }
}

/** Validates an admin's new code. Returns the row to insert or an error message. */
export function parseNewPromo(body: Record<string, unknown>):
  | { ok: true; row: Omit<PromoRow, 'id'> & { note: string | null } }
  | { ok: false; error: string } {
  const code = normalisePromoCode(body.code)
  if (!code) return { ok: false, error: 'Code must be 3 to 20 letters or numbers.' }
  const kind = body.kind
  if (kind !== 'percent' && kind !== 'fixed') return { ok: false, error: 'Pick percent or fixed.' }

  const int = (value: unknown) =>
    value === null || value === undefined || value === '' ? null : Math.round(Number(value))
  const percent = kind === 'percent' ? int(body.percent_off) : null
  const amount = kind === 'fixed' ? int(body.amount_off_cents) : null
  if (kind === 'percent' && (!percent || percent < 1 || percent > 100)) {
    return { ok: false, error: 'Percent off must be 1 to 100.' }
  }
  if (kind === 'fixed' && (!amount || amount < 1)) return { ok: false, error: 'Amount off must be above S$0.' }

  const maxOff = kind === 'percent' ? int(body.max_off_cents) : null
  const minSpend = int(body.min_spend_cents)
  const maxUses = int(body.max_uses)
  for (const [label, value] of [
    ['Max off', maxOff],
    ['Minimum spend', minSpend],
    ['Total uses', maxUses],
  ] as const) {
    if (value !== null && (!Number.isFinite(value) || value < 1)) {
      return { ok: false, error: `${label} must be blank or above 0.` }
    }
  }

  const date = (value: unknown) => {
    if (value === null || value === undefined || value === '') return null
    const ms = Date.parse(String(value))
    return Number.isFinite(ms) ? new Date(ms).toISOString() : 'invalid'
  }
  const startsAt = date(body.starts_at)
  const endsAt = date(body.ends_at)
  if (startsAt === 'invalid' || endsAt === 'invalid') return { ok: false, error: 'Dates must be valid.' }
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    return { ok: false, error: 'End must be after start.' }
  }

  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null
  return {
    ok: true,
    row: {
      code,
      kind,
      percent_off: percent,
      amount_off_cents: amount,
      max_off_cents: maxOff,
      min_spend_cents: minSpend,
      starts_at: startsAt,
      ends_at: endsAt,
      max_uses: maxUses,
      once_per_account: body.once_per_account !== false,
      active: true,
      note,
    },
  }
}

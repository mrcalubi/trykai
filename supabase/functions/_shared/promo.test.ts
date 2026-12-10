import { describe, expect, it } from 'vitest'
import { calculateBookingCharge } from './booking.ts'
import {
  normalisePromoCode,
  parseNewPromo,
  promoDiscountCents,
  promoUnavailableReason,
  stripeFeeEstimateCents,
  withPromo,
  type PromoRow,
} from './promo.ts'

const fixed = (cents: number) => ({
  code: 'XMAS',
  kind: 'fixed' as const,
  percent_off: null,
  amount_off_cents: cents,
  max_off_cents: null,
  min_spend_cents: null,
})

describe('promo discount', () => {
  it('never takes TryKai below what Stripe charges', () => {
    for (const lessonCents of [1000, 2000, 3500, 8000, 15000]) {
      for (const rail of ['card', 'paynow'] as const) {
        const charge = calculateBookingCharge({ lessonCents, rail })
        const after = withPromo(charge, fixed(100000), rail)
        expect(after.platformFee).toBeGreaterThanOrEqual(stripeFeeEstimateCents(after.totalAmount, rail))
        expect(after.totalAmount - after.platformFee).toBe(lessonCents)
      }
    }
  })

  it('gives a S$20 class by card about S$1.77 at most', () => {
    const charge = calculateBookingCharge({ lessonCents: 2000, rail: 'card' })
    expect(charge.totalAmount).toBe(2300)
    expect(withPromo(charge, fixed(100000), 'card').promoDiscount).toBe(177)
    expect(withPromo(charge, fixed(100), 'card').promoDiscount).toBe(100)
  })

  it('applies percent with a cap and respects minimum spend', () => {
    const percent = { ...fixed(0), kind: 'percent' as const, amount_off_cents: null, percent_off: 50, max_off_cents: 150 }
    expect(promoDiscountCents({ promo: percent, totalAmount: 10000, platformFee: 1200, rail: 'card' })).toBe(150)
    const minSpend = { ...fixed(100), min_spend_cents: 5000 }
    expect(promoDiscountCents({ promo: minSpend, totalAmount: 2300, platformFee: 300, rail: 'card' })).toBe(0)
    expect(promoDiscountCents({ promo: null, totalAmount: 2300, platformFee: 300, rail: 'card' })).toBe(0)
  })
})

describe('promo availability', () => {
  const row: PromoRow = {
    ...fixed(100),
    id: 'p1',
    active: true,
    starts_at: null,
    ends_at: '2026-12-26T16:00:00Z',
    max_uses: 2,
    once_per_account: true,
  }
  const now = Date.parse('2026-12-20T00:00:00Z')

  it('says why a code cannot be used', () => {
    expect(promoUnavailableReason({ promo: row, now, usesSoFar: 0, usesByThisUser: 0 })).toBeNull()
    expect(promoUnavailableReason({ promo: null, now, usesSoFar: 0, usesByThisUser: 0 })).toBe('not_found')
    expect(promoUnavailableReason({ promo: { ...row, active: false }, now, usesSoFar: 0, usesByThisUser: 0 })).toBe('paused')
    expect(promoUnavailableReason({ promo: row, now: Date.parse('2026-12-27T00:00:00Z'), usesSoFar: 0, usesByThisUser: 0 })).toBe('ended')
    expect(promoUnavailableReason({ promo: row, now, usesSoFar: 2, usesByThisUser: 0 })).toBe('used_up')
    expect(promoUnavailableReason({ promo: row, now, usesSoFar: 1, usesByThisUser: 1 })).toBe('already_used')
  })

  it('normalises and validates new codes', () => {
    expect(normalisePromoCode(' xmas5 ')).toBe('XMAS5')
    expect(normalisePromoCode('x!')).toBeNull()
    expect(parseNewPromo({ code: 'XMAS5', kind: 'fixed', amount_off_cents: 300 }).ok).toBe(true)
    expect(parseNewPromo({ code: 'XMAS5', kind: 'percent', percent_off: 0 }).ok).toBe(false)
    expect(
      parseNewPromo({ code: 'XMAS5', kind: 'fixed', amount_off_cents: 300, starts_at: '2026-12-20', ends_at: '2026-12-19' }).ok,
    ).toBe(false)
  })
})

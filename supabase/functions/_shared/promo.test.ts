import { describe, expect, it } from 'vitest'
import { calculateBookingCharge } from './booking.ts'
import {
  normalisePromoCode,
  PROMO_UNAVAILABLE_MESSAGES,
  promoClaimUnavailable,
  promoState,
  PROMO_CHECKOUT_HOLD_MINUTES,
  parseNewPromo,
  promoDiscountCents,
  promoUnavailableReason,
  promoUseCounts,
  publicPromoTerms,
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
    expect(promoUnavailableReason({ promo: { ...row, active: false }, now, usesSoFar: 0, usesByThisUser: 0 })).toBe('not_found')
    expect(promoUnavailableReason({ promo: row, now: Date.parse('2026-12-27T00:00:00Z'), usesSoFar: 0, usesByThisUser: 0 })).toBe('not_found')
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

describe('promo edge cases', () => {
  it('charges no Stripe fee on nothing, and 1.3% on PayNow', () => {
    expect(stripeFeeEstimateCents(0, 'card')).toBe(0)
    expect(stripeFeeEstimateCents(1000, 'paynow')).toBe(13)
  })

  it('handles percent codes with no cap, missing numbers and min spend met', () => {
    const percent = { ...fixed(0), kind: 'percent' as const, amount_off_cents: null, percent_off: 10 }
    expect(promoDiscountCents({ promo: percent, totalAmount: 10000, platformFee: 1200, rail: 'paynow' })).toBe(1000)
    expect(promoDiscountCents({ promo: { ...percent, percent_off: null }, totalAmount: 10000, platformFee: 1200, rail: 'card' })).toBe(0)
    expect(promoDiscountCents({ promo: { ...fixed(0), amount_off_cents: null }, totalAmount: 10000, platformFee: 1200, rail: 'card' })).toBe(0)
    expect(promoDiscountCents({ promo: { ...fixed(100), min_spend_cents: 2000 }, totalAmount: 2300, platformFee: 300, rail: 'card' })).toBe(100)
  })

  it('takes nothing off when the fee does not cover Stripe', () => {
    expect(promoDiscountCents({ promo: fixed(100), totalAmount: 2000, platformFee: 40, rail: 'card' })).toBe(0)
  })

  it('knows when a code has not started yet, and lets reusable codes repeat', () => {
    const row: PromoRow = {
      ...fixed(100),
      id: 'p',
      active: true,
      starts_at: '2026-12-24T00:00:00Z',
      ends_at: null,
      max_uses: null,
      once_per_account: false,
    }
    expect(promoUnavailableReason({ promo: row, now: Date.parse('2026-12-20T00:00:00Z'), usesSoFar: 0, usesByThisUser: 0 })).toBe('not_found')
    expect(promoUnavailableReason({ promo: row, now: Date.parse('2026-12-25T00:00:00Z'), usesSoFar: 50, usesByThisUser: 3 })).toBeNull()
    expect(publicPromoTerms(row)).toEqual(fixed(100))
  })

  it('rejects bad admin input with a reason', () => {
    expect(normalisePromoCode(42)).toBeNull()
    const err = (body: Record<string, unknown>) => {
      const result = parseNewPromo(body)
      return result.ok ? null : result.error
    }
    expect(err({ code: 'x' })).toMatch(/3 to 20/)
    expect(err({ code: 'XMAS', kind: 'free' })).toMatch(/percent or fixed/)
    expect(err({ code: 'XMAS', kind: 'fixed', amount_off_cents: '' })).toMatch(/above S\$0/)
    expect(err({ code: 'XMAS', kind: 'percent', percent_off: 101 })).toMatch(/1 to 100/)
    expect(err({ code: 'XMAS', kind: 'percent', percent_off: 10, max_off_cents: 0 })).toMatch(/Max off/)
    expect(err({ code: 'XMAS', kind: 'fixed', amount_off_cents: 100, max_uses: 'lots' })).toMatch(/Total uses/)
    expect(err({ code: 'XMAS', kind: 'fixed', amount_off_cents: 100, ends_at: 'someday' })).toMatch(/valid/)
  })

  it('builds the row for a good code', () => {
    const result = parseNewPromo({
      code: 'xmas10',
      kind: 'percent',
      percent_off: '10',
      max_off_cents: 300,
      min_spend_cents: null,
      starts_at: '2026-12-20T00:00:00Z',
      ends_at: '2026-12-26T16:00:00Z',
      max_uses: 50,
      once_per_account: false,
      note: '  Christmas  ',
    })
    expect(result).toEqual({
      ok: true,
      row: {
        code: 'XMAS10',
        kind: 'percent',
        percent_off: 10,
        amount_off_cents: null,
        max_off_cents: 300,
        min_spend_cents: null,
        starts_at: '2026-12-20T00:00:00.000Z',
        ends_at: '2026-12-26T16:00:00.000Z',
        max_uses: 50,
        once_per_account: false,
        active: true,
        note: 'Christmas',
      },
    })
    const plain = parseNewPromo({ code: 'XMAS', kind: 'fixed', amount_off_cents: 150, note: 7 })
    expect(plain.ok && plain.row.note).toBeNull()
    expect(plain.ok && plain.row.once_per_account).toBe(true)
  })
})

describe('promo use counts', () => {
  const now = Date.parse('2026-12-20T12:00:00Z')
  const minutesAgo = (m: number) => new Date(now - m * 60_000).toISOString()
  const use = (user_id: string, status: string, ago: number) => ({ user_id, status, created_at: minutesAgo(ago) })

  it('counts paid uses, recent checkouts and the guest\'s own checkouts, never cancelled ones', () => {
    const uses = [
      use('a', 'confirmed', 600),
      use('b', 'pending', 10),
      use('c', 'pending', 61),
      use('d', 'cancelled', 5),
      use('me', 'pending', 600),
    ]
    expect(promoUseCounts(uses, 'me', now)).toEqual({ usesSoFar: 3, usesByThisUser: 1 })
    expect(promoUseCounts(uses, 'c', now)).toEqual({ usesSoFar: 3, usesByThisUser: 1 })
  })

  it('frees a use held by someone else\'s checkout left over an hour ago', () => {
    const row = { ...fixed(100), id: 'p1', active: true, starts_at: null, ends_at: null, max_uses: 1, once_per_account: true }
    const left = promoUseCounts([use('b', 'pending', PROMO_CHECKOUT_HOLD_MINUTES + 1)], 'me', now)
    expect(promoUnavailableReason({ promo: row, now, ...left })).toBeNull()
    const live = promoUseCounts([use('b', 'pending', PROMO_CHECKOUT_HOLD_MINUTES - 1)], 'me', now)
    expect(promoUnavailableReason({ promo: row, now, ...live })).toBe('used_up')
  })

  it('handles no uses', () => {
    expect(promoUseCounts(null, 'me', now)).toEqual({ usesSoFar: 0, usesByThisUser: 0 })
  })
})

describe('promoState', () => {
  const base = { active: true, starts_at: null, ends_at: null, max_uses: null }
  const at = Date.parse('2026-12-24T00:00:00Z')

  it('names the reason a code is not live', () => {
    expect(promoState(base, 5, at)).toBe('live')
    expect(promoState({ ...base, active: false }, 0, at)).toBe('paused')
    expect(promoState({ ...base, starts_at: '2026-12-25T00:00:00Z' }, 0, at)).toBe('scheduled')
    expect(promoState({ ...base, ends_at: '2026-12-23T00:00:00Z', active: false }, 0, at)).toBe('ended')
    expect(promoState({ ...base, max_uses: 5 }, 5, at)).toBe('used_up')
    expect(promoState({ ...base, active: false, deleted_at: '2026-12-01T00:00:00Z' }, 0, at)).toBe('deleted')
  })
})

describe('what a guest is told about an unavailable code', () => {
  it('never says a code is paused, not live yet or expired', () => {
    expect(Object.keys(PROMO_UNAVAILABLE_MESSAGES).sort()).toEqual(['already_used', 'not_found', 'used_up'])
    expect(Object.values(PROMO_UNAVAILABLE_MESSAGES).join(' ')).not.toMatch(/expired|live yet|active/)
  })

  it('reads the database claim reasons the same way', () => {
    for (const result of ['paused', 'not_started', 'ended', 'not_found', 'something new']) {
      expect(promoClaimUnavailable(result)).toBe('not_found')
    }
    expect(promoClaimUnavailable('used_up')).toBe('used_up')
    expect(promoClaimUnavailable('already_used')).toBe('already_used')
  })
})

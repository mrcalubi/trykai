import { describe, expect, it, vi } from 'vitest'
import { canReleaseHeldCheckout, releaseOwnUnpaidPromoCheckouts } from './promoCheckout.ts'

const now = Date.parse('2026-12-20T12:00:00Z')
const minutesAgo = (m: number) => new Date(now - m * 60_000).toISOString()

type Held = {
  booking_id: string
  created_at: string
  bookings: { status: string; stripe_payment_id: string | null } | null
}

/** Just enough of the Supabase client: one select on promo_redemptions, updates on bookings. */
function fakeAdmin(held: Held[]) {
  const cancelled: string[] = []
  const admin = {
    from(table: string) {
      const filters: Record<string, unknown> = {}
      let patch: Record<string, unknown> | null = null
      const query = {
        select: () => query,
        update: (values: Record<string, unknown>) => {
          patch = values
          return query
        },
        eq: (column: string, value: unknown) => {
          filters[column] = value
          return query
        },
        then: (resolve: (value: unknown) => void) => {
          if (table === 'promo_redemptions') return resolve({ data: held, error: null })
          const row = held.find((h) => h.booking_id === filters.id)
          if (patch && row?.bookings?.status === filters.status) {
            row.bookings.status = String(patch.status)
            cancelled.push(row.booking_id)
            return resolve({ data: [{ id: row.booking_id }], error: null })
          }
          return resolve({ data: [], error: null })
        },
      }
      return query
    },
  }
  return { admin, cancelled }
}

function fakeStripe(statusById: Record<string, string | 'unreachable'>) {
  return {
    paymentIntents: {
      cancel: vi.fn(async (id: string) => {
        const status = statusById[id]
        if (status === 'requires_payment_method' || status === 'requires_action') return { status: 'canceled' }
        throw new Error('cannot cancel')
      }),
      retrieve: vi.fn(async (id: string) => {
        if (statusById[id] === 'unreachable') throw new Error('down')
        return { status: statusById[id] }
      }),
    },
  }
}

describe('releasing a guest\'s own unpaid promo checkouts', () => {
  it('cancels a checkout left with an open PaymentIntent, in Stripe first', async () => {
    const { admin, cancelled } = fakeAdmin([
      { booking_id: 'b1', created_at: minutesAgo(30), bookings: { status: 'pending', stripe_payment_id: 'pi_1' } },
    ])
    const stripe = fakeStripe({ pi_1: 'requires_payment_method' })
    const released = await releaseOwnUnpaidPromoCheckouts({ admin, stripe, promoId: 'p1', userId: 'me', now })
    expect(released).toBe(1)
    expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith('pi_1')
    expect(cancelled).toEqual(['b1'])
  })

  it('keeps a checkout that is paid, being paid, or that Stripe could not confirm', async () => {
    const { admin, cancelled } = fakeAdmin([
      { booking_id: 'b1', created_at: minutesAgo(30), bookings: { status: 'pending', stripe_payment_id: 'pi_ok' } },
      { booking_id: 'b2', created_at: minutesAgo(30), bookings: { status: 'pending', stripe_payment_id: 'pi_proc' } },
      { booking_id: 'b3', created_at: minutesAgo(30), bookings: { status: 'pending', stripe_payment_id: 'pi_down' } },
    ])
    const stripe = fakeStripe({ pi_ok: 'succeeded', pi_proc: 'processing', pi_down: 'unreachable' })
    expect(await releaseOwnUnpaidPromoCheckouts({ admin, stripe, promoId: 'p1', userId: 'me', now })).toBe(0)
    expect(cancelled).toEqual([])
  })

  it('leaves a brand new checkout with no PaymentIntent (a second Pay click still running)', async () => {
    const { admin, cancelled } = fakeAdmin([
      { booking_id: 'new', created_at: minutesAgo(0.5), bookings: { status: 'pending', stripe_payment_id: null } },
      { booking_id: 'stuck', created_at: minutesAgo(10), bookings: { status: 'pending', stripe_payment_id: null } },
    ])
    const stripe = fakeStripe({})
    expect(await releaseOwnUnpaidPromoCheckouts({ admin, stripe, promoId: 'p1', userId: 'me', now })).toBe(1)
    expect(cancelled).toEqual(['stuck'])
    expect(stripe.paymentIntents.cancel).not.toHaveBeenCalled()
  })

  it('only releases pending bookings', () => {
    const base = { booking_id: 'b', created_at: minutesAgo(30) }
    expect(canReleaseHeldCheckout({ ...base, bookings: { status: 'confirmed', stripe_payment_id: 'pi' } }, now)).toBe(false)
    expect(canReleaseHeldCheckout({ ...base, bookings: null }, now)).toBe(false)
    expect(canReleaseHeldCheckout({ ...base, bookings: { status: 'pending', stripe_payment_id: 'pi' } }, now)).toBe(true)
  })

  it('releases nothing when the uses cannot be read', async () => {
    const admin = {
      from: () => {
        const query = {
          select: () => query,
          eq: () => query,
          then: (resolve: (value: unknown) => void) => resolve({ data: null, error: { message: 'down' } }),
        }
        return query
      },
    }
    expect(await releaseOwnUnpaidPromoCheckouts({ admin, stripe: fakeStripe({}), promoId: 'p1', userId: 'me' })).toBe(0)
  })

  it('counts nothing when the booking moved on before the cancel, or Stripe gives no status', async () => {
    const held: Held[] = [
      { booking_id: 'b1', created_at: minutesAgo(30), bookings: { status: 'pending', stripe_payment_id: 'pi_gone' } },
      { booking_id: 'b2', created_at: minutesAgo(30), bookings: { status: 'pending', stripe_payment_id: 'pi_1' } },
    ]
    const { admin, cancelled } = fakeAdmin(held)
    const stripe = fakeStripe({ pi_1: 'requires_action' })
    // pi_gone: cancel fails and retrieve has no status, so it is kept.
    stripe.paymentIntents.cancel.mockImplementationOnce(async () => {
      throw new Error('cannot cancel')
    })
    // b2 is confirmed by the webhook between the read and the update.
    const original = admin.from
    admin.from = (table: string) => {
      if (table === 'bookings') held[1].bookings!.status = 'confirmed'
      return original(table)
    }
    expect(await releaseOwnUnpaidPromoCheckouts({ admin, stripe, promoId: 'p1', userId: 'me', now })).toBe(0)
    expect(cancelled).toEqual([])
  })
})

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CANCEL_IN_PROGRESS_MESSAGE,
  cancelOneBooking,
  isIdempotencyConflict,
  type CancellableBooking,
} from './cancelBooking.ts'

const tick = () => new Promise((done) => setTimeout(done, 1))

type Row = Record<string, unknown>

/** In-memory bookings and sessions with the few query shapes cancelOneBooking uses. */
function fakeAdmin(tables: { bookings: Row[]; sessions: Row[] }, failing: { table?: string; verb?: string } = {}) {
  return {
    from(table: 'bookings' | 'sessions') {
      const tests: Array<(row: Row) => boolean> = []
      let patch: Row | null = null
      const run = async () => {
        await tick()
        if (failing.table === table && failing.verb === (patch ? 'update' : 'select')) {
          return { data: null, error: { message: `${table} is down` } }
        }
        const rows = tables[table].filter((row) => tests.every((test) => test(row)))
        if (patch) for (const row of rows) Object.assign(row, patch)
        return { data: rows.map((row) => ({ ...row })), error: null }
      }
      const one = async () => {
        const { data, error } = await run()
        return { data: data?.[0] ?? null, error }
      }
      const query = {
        select: () => query,
        update: (values: Row) => {
          patch = values
          return query
        },
        eq: (column: string, value: unknown) => {
          tests.push((row) => row[column] === value)
          return query
        },
        in: (column: string, values: unknown[]) => {
          tests.push((row) => values.includes(row[column]))
          return query
        },
        single: one,
        maybeSingle: one,
        then: (done: (value: unknown) => void, fail: (err: unknown) => void) => run().then(done, fail),
      }
      return query
    },
  }
}

/** Stripe's rules: never refund past the charge, and one result per idempotency key. */
function fakeStripe(charged: number, intentStatus = 'succeeded') {
  const refunds: Array<{ id: string; amount: number }> = []
  const byKey = new Map<string, { params: string; refund: { id: string } | null }>()
  const refunded = () => refunds.reduce((sum, refund) => sum + refund.amount, 0)
  return {
    refunds: {
      create: vi.fn(async (params: { payment_intent: string; amount?: number }, options?: { idempotencyKey: string }) => {
        const key = options?.idempotencyKey
        const seen = key ? byKey.get(key) : undefined
        if (seen && seen.params !== JSON.stringify(params)) {
          throw Object.assign(new Error('Keys can only be used with the same parameters'), { type: 'StripeIdempotencyError' })
        }
        if (seen) {
          if (!seen.refund) throw Object.assign(new Error('key in use'), { code: 'idempotency_key_in_use' })
          return seen.refund
        }
        if (key) byKey.set(key, { params: JSON.stringify(params), refund: null })
        await tick()
        await tick()
        const amount = params.amount ?? charged - refunded()
        if (amount <= 0 || refunded() + amount > charged) throw new Error('greater than unrefunded amount')
        const refund = { id: `re_${refunds.length + 1}`, amount }
        refunds.push(refund)
        if (key) byKey.set(key, { params: JSON.stringify(params), refund })
        return refund
      }),
    },
    paymentIntents: {
      cancel: vi.fn(async () => {
        if (intentStatus === 'succeeded') throw new Error('already succeeded')
        return { status: 'canceled' }
      }),
    },
    refunded,
    count: () => refunds.length,
  }
}

const BOOKING: CancellableBooking = {
  id: 'b1',
  status: 'confirmed',
  guests_count: 2,
  total_amount: 11200,
  stripe_payment_id: 'pi_1',
  session_id: 's1',
}

function setup(booking: Partial<CancellableBooking> = {}, session: Row = {}) {
  const row = { ...BOOKING, ...booking }
  const tables = {
    bookings: [{ ...row } as Row],
    sessions: [{ id: 's1', spots_total: 6, spots_remaining: 1, status: 'open', ...session }],
  }
  return { row, tables, admin: fakeAdmin(tables) }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('cancelling a booking', () => {
  it('refunds the policy amount once, marks it cancelled and gives the spots back', async () => {
    const { row, tables, admin } = setup({}, { status: 'full', spots_remaining: 0 })
    const stripe = fakeStripe(11200)

    const result = await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 })

    expect(result).toEqual({ ok: true, refund_amount: 2500 })
    expect(stripe.refunded()).toBe(2500)
    expect(tables.bookings[0]).toMatchObject({
      status: 'cancelled',
      cancelled_by: 'guest',
      refund_amount: 2500,
      stripe_refund_id: 're_1',
    })
    expect(tables.sessions[0]).toMatchObject({ spots_remaining: 2, status: 'open' })
  })

  it('still refunds once when four requests arrive together', async () => {
    const { row, tables, admin } = setup()
    const stripe = fakeStripe(11200)

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        cancelOneBooking({ admin, stripe, booking: { ...row }, cancelledBy: 'guest', refundAmount: 2500 }),
      ),
    )

    expect(stripe.count()).toBe(1)
    expect(stripe.refunded()).toBe(2500)
    expect(tables.sessions[0].spots_remaining).toBe(3)
    // Exactly one request did the work, so exactly one sends the emails.
    expect(results.filter((r) => 'ok' in r && !r.already_cancelled)).toHaveLength(1)
    for (const result of results) {
      if ('error' in result) expect(result).toEqual({ error: CANCEL_IN_PROGRESS_MESSAGE, status: 409 })
    }
  })

  it('does nothing more when a late request gets the first refund back from Stripe', async () => {
    const { row, tables, admin } = setup()
    const stripe = fakeStripe(11200)
    await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 })

    // Read as confirmed before the first one finished.
    const late = await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 })

    expect(late).toEqual({ ok: true, refund_amount: 2500, already_cancelled: true })
    expect(stripe.refunded()).toBe(2500)
    expect(tables.sessions[0].spots_remaining).toBe(3)
  })

  it('does not refund a second amount when the refund tier changes between two requests', async () => {
    const { row, admin } = setup()
    const stripe = fakeStripe(11200)
    await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 5000 })

    const late = await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 })

    expect(late).toMatchObject({ ok: true, already_cancelled: true })
    expect(stripe.refunded()).toBe(5000)
  })

  it('refunds nothing twice when the first try could not save the booking', async () => {
    const { row, tables } = setup()
    const stripe = fakeStripe(11200)
    const down = fakeAdmin(tables, { table: 'bookings', verb: 'update' })
    expect(await cancelOneBooking({ admin: down, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 }))
      .toEqual({ error: 'bookings is down' })

    const retry = await cancelOneBooking({
      admin: fakeAdmin(tables), stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500,
    })

    expect(retry).toEqual({ ok: true, refund_amount: 2500 })
    expect(stripe.refunded()).toBe(2500)
    expect(tables.bookings[0].stripe_refund_id).toBe('re_1')
  })

  it('leaves the booking alone and reports it when Stripe refuses the refund', async () => {
    const { row, tables, admin } = setup()
    const stripe = fakeStripe(1000)
    await expect(
      cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 }),
    ).rejects.toThrow('greater than unrefunded amount')
    expect(tables.bookings[0].status).toBe('confirmed')
    expect(tables.sessions[0].spots_remaining).toBe(1)
  })

  it('cancels without a refund inside the no-refund window, or with no payment', async () => {
    for (const booking of [{}, { stripe_payment_id: null }]) {
      const { row, tables, admin } = setup(booking)
      const stripe = fakeStripe(11200)
      const refundAmount = 'stripe_payment_id' in booking ? 2500 : 0
      await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount })
      expect(stripe.refunds.create).not.toHaveBeenCalled()
      expect(tables.bookings[0]).toMatchObject({ status: 'cancelled', stripe_refund_id: null })
    }
  })

  it('refuses a booking that is already cancelled', async () => {
    const { row, admin } = setup({ status: 'cancelled' })
    const stripe = fakeStripe(11200)
    expect(await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'guest', refundAmount: 2500 }))
      .toEqual({ error: 'Booking cannot be cancelled' })
    expect(stripe.refunds.create).not.toHaveBeenCalled()
  })

  it('reports a session it could not read back', async () => {
    const { row, tables } = setup()
    const admin = fakeAdmin(tables, { table: 'sessions', verb: 'select' })
    expect(await cancelOneBooking({ admin, stripe: fakeStripe(11200), booking: row, cancelledBy: 'host', refundAmount: 11200 }))
      .toEqual({ error: 'sessions is down' })
  })
})

describe('a host cancelling a session with an unpaid checkout on it', () => {
  it('closes the payment and takes no refund and no spots', async () => {
    const { row, tables, admin } = setup({ status: 'pending' })
    const stripe = fakeStripe(11200, 'requires_payment_method')
    await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'host', refundAmount: 0 })
    expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith('pi_1')
    expect(stripe.refunds.create).not.toHaveBeenCalled()
    expect(tables.bookings[0]).toMatchObject({ status: 'cancelled', refund_amount: 0 })
    expect(tables.sessions[0].spots_remaining).toBe(1)
  })

  it('refunds in full when it was paid a moment ago', async () => {
    const { row, tables, admin } = setup({ status: 'pending' })
    const stripe = fakeStripe(11200)
    await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'host', refundAmount: 0 })
    expect(stripe.refunded()).toBe(11200)
    expect(tables.bookings[0]).toMatchObject({ refund_amount: 11200, stripe_refund_id: 're_1' })
  })

  it('asks for no refund on a zero total', async () => {
    const { row, admin } = setup({ status: 'pending', total_amount: 0 })
    const stripe = fakeStripe(0)
    await cancelOneBooking({ admin, stripe, booking: row, cancelledBy: 'host', refundAmount: 0 })
    expect(stripe.refunds.create).not.toHaveBeenCalled()
  })
})

describe('isIdempotencyConflict', () => {
  it('recognises the ways Stripe reports one, and nothing else', () => {
    expect(isIdempotencyConflict({ type: 'StripeIdempotencyError' })).toBe(true)
    expect(isIdempotencyConflict({ rawType: 'idempotency_error' })).toBe(true)
    expect(isIdempotencyConflict({ code: 'idempotency_key_in_use' })).toBe(true)
    expect(isIdempotencyConflict(new Error('declined'))).toBe(false)
    expect(isIdempotencyConflict(null)).toBe(false)
  })
})

describe('cancel-booking', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../cancel-booking/index.ts'), 'utf8')

  it('makes no refund of its own, and stops before the emails when another request got there first', () => {
    expect(source).not.toContain('refunds.create')
    expect(source).toMatch(/if \(result\.already_cancelled\) continue[\s\S]*await notifyCancellation\(/)
    expect(source).toMatch(/if \(result\.already_cancelled\) return jsonResponse\(result\)[\s\S]*await notifyCancellation\(/)
  })
})

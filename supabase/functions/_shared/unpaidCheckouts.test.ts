import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stripeEventAction } from './http.ts'
import {
  isPaymentForUnpaidCancelled,
  latePaymentRefundedEmail,
  LEFT_CHECKOUTS_PER_RUN,
  refundLatePayment,
  releaseLeftCheckouts,
  UNPAID_CHECKOUT_MINUTES,
} from './unpaidCheckouts.ts'

const now = Date.parse('2026-12-29T12:00:00Z')
const minutesAgo = (m: number) => new Date(now - m * 60_000).toISOString()

type Row = Record<string, unknown> & { id: string }

function fakeAdmin(rows: Row[], options: { readError?: string; writeError?: string; beforeWrite?: () => void } = {}) {
  return {
    from: () => {
      const tests: Array<(row: Row) => boolean> = []
      let patch: Record<string, unknown> | null = null
      let max = Infinity
      const query = {
        select: () => query,
        update: (values: Record<string, unknown>) => {
          patch = values
          return query
        },
        eq: (column: string, value: unknown) => {
          tests.push((row) => row[column] === value)
          return query
        },
        lt: (column: string, value: string) => {
          tests.push((row) => String(row[column]) < value)
          return query
        },
        order: () => query,
        limit: (n: number) => {
          max = n
          return query
        },
        then: (done: (value: unknown) => void) => {
          if (patch) options.beforeWrite?.()
          const failure = patch ? options.writeError : options.readError
          if (failure) return done({ data: null, error: { message: failure } })
          const found = rows.filter((row) => tests.every((test) => test(row))).slice(0, max)
          if (patch) for (const row of found) Object.assign(row, patch)
          return done({ data: found.map((row) => ({ ...row })), error: null })
        },
      }
      return query
    },
  }
}

function fakeStripe(statusById: Record<string, string>) {
  return {
    paymentIntents: {
      cancel: vi.fn(async (id: string) => {
        if (!['requires_payment_method', 'requires_action'].includes(statusById[id])) throw new Error('cannot cancel')
      }),
      retrieve: vi.fn(async (id: string) => {
        if (statusById[id] === 'unreachable') throw new Error('down')
        return { status: statusById[id] === 'none' ? undefined : statusById[id] }
      }),
    },
  }
}

const pending = (id: string, minutes: number, stripe_payment_id: string | null = `pi_${id}`): Row => ({
  id,
  status: 'pending',
  created_at: minutesAgo(minutes),
  stripe_payment_id,
})

let logged: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('a declined card', () => {
  it('does not cancel the booking, because the guest can still pay on the same form', () => {
    expect(stripeEventAction('payment_intent.payment_failed')).toBe('ignore')
    expect(stripeEventAction('payment_intent.canceled')).toBe('cancel_pending')
  })
})

describe('closing checkouts nobody paid', () => {
  it('closes old ones, payment first, and leaves recent and paid ones', async () => {
    const rows = [
      pending('declined', UNPAID_CHECKOUT_MINUTES + 1),
      pending('noIntent', 500, null),
      pending('recent', UNPAID_CHECKOUT_MINUTES - 1),
      { ...pending('booked', 500), status: 'confirmed' },
    ]
    const stripe = fakeStripe({ pi_declined: 'requires_payment_method' })

    expect(await releaseLeftCheckouts({ admin: fakeAdmin(rows), stripe, now })).toBe(2)

    expect(stripe.paymentIntents.cancel.mock.calls).toEqual([['pi_declined']])
    expect(rows.map((row) => row.status)).toEqual(['cancelled', 'cancelled', 'pending', 'confirmed'])
    expect(rows[0]).toMatchObject({ cancelled_by: 'guest', refund_amount: 0 })
  })

  it('keeps one that is paid, being paid, or that Stripe cannot tell us about', async () => {
    const rows = ['paid', 'processing', 'down', 'blank'].map((id) => pending(id, 500))
    const stripe = fakeStripe({
      pi_paid: 'succeeded',
      pi_processing: 'processing',
      pi_down: 'unreachable',
      pi_blank: 'none',
    })
    expect(await releaseLeftCheckouts({ admin: fakeAdmin(rows), stripe, now })).toBe(0)
    expect(rows.every((row) => row.status === 'pending')).toBe(true)
    // Paid but never confirmed means the webhook was missed. Say so.
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('paid but still pending'), 'paid')
  })

  it('does not undo a booking the webhook confirmed in between', async () => {
    const rows = [pending('b', 500)]
    const admin = fakeAdmin(rows, { beforeWrite: () => (rows[0].status = 'confirmed') })
    expect(await releaseLeftCheckouts({ admin, stripe: fakeStripe({ pi_b: 'requires_action' }), now })).toBe(0)
    expect(rows[0].status).toBe('confirmed')
  })

  it('takes a limited number each run', async () => {
    const rows = Array.from({ length: LEFT_CHECKOUTS_PER_RUN + 5 }, (_, i) => pending(String(i), 500, null))
    expect(await releaseLeftCheckouts({ admin: fakeAdmin(rows), stripe: fakeStripe({}), now })).toBe(LEFT_CHECKOUTS_PER_RUN)
  })

  it('never throws, so the payout run it follows is safe', async () => {
    const admin = fakeAdmin([], { readError: 'down' })
    await expect(releaseLeftCheckouts({ admin, stripe: fakeStripe({}) })).resolves.toBe(0)
    expect(logged).toHaveBeenCalled()
  })
})

describe('money for a booking that was already cancelled', () => {
  const unpaid = {
    id: 'b1',
    status: 'cancelled',
    total_amount: 5600,
    refund_amount: 0,
    stripe_refund_id: null,
    stripe_charge_id: null,
    host_payout_amount: null,
  }

  it('is refunded only when the booking was never confirmed or refunded', () => {
    expect(isPaymentForUnpaidCancelled(unpaid)).toBe(true)
    expect(isPaymentForUnpaidCancelled({ id: 'b', status: 'cancelled', total_amount: 5600 })).toBe(true)
    expect(isPaymentForUnpaidCancelled({ ...unpaid, status: 'pending' })).toBe(false)
    // A real booking cancelled later. Stripe resending the event must not refund it.
    expect(isPaymentForUnpaidCancelled({ ...unpaid, stripe_charge_id: 'ch_1' })).toBe(false)
    expect(isPaymentForUnpaidCancelled({ ...unpaid, host_payout_amount: 4500 })).toBe(false)
    expect(isPaymentForUnpaidCancelled({ ...unpaid, host_payout_amount: 0 })).toBe(false)
    // Already given back.
    expect(isPaymentForUnpaidCancelled({ ...unpaid, stripe_refund_id: 're_1' })).toBe(false)
    expect(isPaymentForUnpaidCancelled({ ...unpaid, refund_amount: 5600 })).toBe(false)
  })

  it('goes back in full, once, and is recorded so a repeat event does nothing', async () => {
    const rows: Row[] = [{ ...unpaid }]
    const create = vi.fn(async () => ({ id: 're_9' }))
    const refund = () =>
      refundLatePayment({
        admin: fakeAdmin(rows),
        stripe: { refunds: { create } },
        booking: unpaid,
        paymentIntentId: 'pi_1',
        chargeId: 'ch_1',
      })

    expect(await refund()).toBe('re_9')
    expect(create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1', metadata: { booking_id: 'b1', kind: 'late_payment' } },
      { idempotencyKey: 'late-payment-refund:b1' },
    )
    expect(rows[0]).toMatchObject({ refund_amount: 5600, stripe_refund_id: 're_9', stripe_charge_id: 'ch_1' })
    expect(isPaymentForUnpaidCancelled(rows[0] as unknown as typeof unpaid)).toBe(false)
  })

  it('fails loudly when it cannot be recorded, so Stripe tries again', async () => {
    await expect(
      refundLatePayment({
        admin: fakeAdmin([], { writeError: 'down' }),
        stripe: { refunds: { create: async () => ({ id: 're_9' }) } },
        booking: unpaid,
        paymentIntentId: 'pi_1',
        chargeId: null,
      }),
    ).rejects.toThrow('late payment refund re_9 not recorded: down')
  })

  it('tells the team who paid, how much, and that the guest has not been emailed', () => {
    const email = latePaymentRefundedEmail({ booking: unpaid, refundId: 're_9', guestEmail: '<b>mei</b>@example.com' })
    expect(email.subject).toMatch(/^Refunded a late payment: .+, S\$56$/)
    expect(email.html).toContain('&lt;b&gt;mei&lt;/b&gt;@example.com')
    expect(email.html).toContain('has not been emailed')
    expect(latePaymentRefundedEmail({ booking: unpaid, refundId: 're_9', guestEmail: null }).html).toContain('unknown')
  })
})

describe('where it runs', () => {
  const read = (name: string) => readFileSync(resolve(import.meta.dirname, `../${name}/index.ts`), 'utf8')

  it('stripe-webhook checks for a late payment before giving up on a cancelled booking', () => {
    const source = read('stripe-webhook')
    const check = source.indexOf('if (isPaymentForUnpaidCancelled(booking))')
    expect(check).toBeGreaterThan(0)
    expect(check).toBeLessThan(source.indexOf("if (booking.status !== 'pending') return"))
    for (const column of ['refund_amount', 'stripe_refund_id', 'stripe_charge_id', 'host_payout_amount']) {
      expect(source.slice(source.indexOf('async function confirmSucceededPayment'), check)).toContain(`${column},`)
    }
  })

  it('release-payout closes old checkouts after the payouts, not before', () => {
    const source = read('release-payout')
    expect(source.indexOf('await releaseLeftCheckouts(')).toBeGreaterThan(source.indexOf('await stripe.transfers.create('))
  })
})

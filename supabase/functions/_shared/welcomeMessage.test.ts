import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { postWelcomeMessage } from './welcomeMessage.ts'

describe('postWelcomeMessage', () => {
  it('asks the database to add the welcome', async () => {
    const rpc = vi.fn(async () => ({ data: true, error: null }))
    expect(await postWelcomeMessage({ rpc }, 'b1')).toBe(true)
    expect(rpc).toHaveBeenCalledWith('post_welcome_message', { p_booking_id: 'b1' })
  })

  it('never throws, so a paid booking stands', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await postWelcomeMessage({ rpc: async () => ({ data: null, error: { message: 'no such function' } }) }, 'b1')).toBe(false)
    expect(await postWelcomeMessage({ rpc: async () => { throw new Error('down') } }, 'b1')).toBe(false)
  })

  it('runs in stripe-webhook after the booking emails', () => {
    const source = readFileSync('supabase/functions/stripe-webhook/index.ts', 'utf8')
    const at = source.indexOf('await postWelcomeMessage(admin, booking.id)')
    expect(at).toBeGreaterThan(source.indexOf('subject: bookingConfirmedHostSubject('))
    expect(at).toBeGreaterThan(source.indexOf("rpc('confirm_paid_booking'"))
  })
})

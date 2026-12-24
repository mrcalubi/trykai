import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { callerWroteReply, sendReviewReplyEmail } from './reviewReplyEmail.ts'

const source = readFileSync(resolve(import.meta.dirname, '../review-reply-email/index.ts'), 'utf8')

const reply = {
  review_id: 'r1',
  host_id: 'host-1',
  body: 'Thank you, <Caleb>!',
  guest_notified_at: null,
}

const base = {
  callerId: 'host-1',
  reply,
  guest: { id: 'guest-1', display_name: 'Caleb', email: 'caleb@example.com' },
  host: { id: 'host-1', display_name: 'Nicholas' },
  listingId: 'listing-1',
  listingTitle: 'Bouquet making',
  siteUrl: 'https://trykai.sg',
  apiKey: 'key',
}

describe('review-reply-email', () => {
  it('only the host who wrote the reply may trigger it', () => {
    expect(callerWroteReply(reply, 'host-1')).toBe(true)
    expect(callerWroteReply(reply, 'guest-1')).toBe(false)
    expect(callerWroteReply(null, 'host-1')).toBe(false)
  })

  it('emails the guest once, with the reply escaped and a link to the reviews', async () => {
    const sendEmail = vi.fn(async () => {})
    const claim = vi.fn(async () => true)
    expect(await sendReviewReplyEmail({ ...base, claim, sendEmail })).toEqual({ sent: true })
    expect(claim).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [message] = sendEmail.mock.calls[0] as unknown as [{ to: string; subject: string; html: string }]
    expect(message.to).toBe('caleb@example.com')
    expect(message.subject).toBe('Nicholas wrote back to your review')
    expect(message.html).toContain('Thank you, &lt;Caleb&gt;!')
    expect(message.html).toContain('https://trykai.sg/listings/listing-1#reviews')
    expect(message.html).toContain('Bouquet making')
  })

  it('sends nothing when already sent, the claim is lost, or the guest has no email', async () => {
    const sendEmail = vi.fn(async () => {})
    expect(
      await sendReviewReplyEmail({
        ...base,
        reply: { ...reply, guest_notified_at: '2026-12-01T00:00:00Z' },
        claim: async () => true,
        sendEmail,
      }),
    ).toEqual({ sent: false })
    expect(await sendReviewReplyEmail({ ...base, claim: async () => false, sendEmail })).toEqual({
      sent: false,
    })
    expect(
      await sendReviewReplyEmail({
        ...base,
        guest: { id: 'guest-1', email: null },
        claim: async () => true,
        sendEmail,
      }),
    ).toEqual({ sent: false })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('refuses anyone but the replying host', async () => {
    const sendEmail = vi.fn(async () => {})
    const claim = vi.fn(async () => true)
    expect(await sendReviewReplyEmail({ ...base, callerId: 'guest-1', claim, sendEmail })).toEqual({
      sent: false,
      error: 'forbidden',
    })
    expect(claim).not.toHaveBeenCalled()
  })

  it('checks the caller and claims before sending', () => {
    expect(source).toContain("reply.host_id !== user.id")
    expect(source).toContain(".is('guest_notified_at', null)")
  })
})

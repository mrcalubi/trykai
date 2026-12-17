import { describe, expect, it, vi } from 'vitest'
import {
  emailAddressOf,
  handleInboundEmail,
  htmlToText,
  replyAddress,
  replyTokenFrom,
  stripQuotedReply,
  verifyWebhookSignature,
} from './emailReplies.ts'
import { bookingMessageHtml } from './email.ts'
import { notifyThread } from './bookingMessages.ts'

const TOKEN = 'abcdefghij0123456789'
const DOMAIN = 'reply.trykai.sg'
const BOOKING = '30000000-0000-0000-0000-000000000001'

async function sign(secretBytes: Uint8Array, content: string) {
  const key = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(content))
  return btoa(String.fromCharCode(...new Uint8Array(mac)))
}

describe('addresses', () => {
  it('builds and reads reply addresses', () => {
    expect(replyAddress(TOKEN, DOMAIN)).toBe(`r-${TOKEN}@${DOMAIN}`)
    expect(replyTokenFrom(`Hana <R-${TOKEN.toUpperCase()}@Reply.TryKai.sg>`, DOMAIN)).toBe(TOKEN)
    expect(replyTokenFrom(`r-${TOKEN}@other.com`, DOMAIN)).toBeNull()
    expect(replyTokenFrom('hello@trykai.sg', DOMAIN)).toBeNull()
    expect(emailAddressOf(' Ben@Mail.com ')).toBe('ben@mail.com')
    expect(emailAddressOf(null)).toBe('')
  })
})

describe('stripQuotedReply', () => {
  it('keeps only the new text', () => {
    expect(stripQuotedReply('See you there!\r\n\r\nOn Sat, 12 Dec 2026 at 10:00, TryKai <hello@trykai.sg> wrote:\n> Hi')).toBe('See you there!')
    expect(stripQuotedReply('Yes\n\n\n\nplease\nOn Sat, 12 Dec 2026 at 10:00 am\nTryKai wrote:')).toBe('Yes\n\nplease')
    expect(stripQuotedReply('Ok\n-----Original Message-----\nFrom: x')).toBe('Ok')
    expect(stripQuotedReply('Ok\n________________________________\nFrom: TryKai')).toBe('Ok')
    expect(stripQuotedReply('Thanks\n\nSent from my iPhone')).toBe('Thanks')
    expect(stripQuotedReply('Thanks\n-- \nBen')).toBe('Thanks')
    expect(stripQuotedReply('> only quote')).toBe('')
    expect(stripQuotedReply(undefined as unknown as string)).toBe('')
  })

  it('reads simple HTML', () => {
    expect(htmlToText('<div>Hi &amp; bye<br>2&lt;3 &quot;ok&quot; it&#39;s&nbsp;fine</div><blockquote>old</blockquote>')).toBe(
      'Hi & bye\n2<3 "ok" it\'s fine\n',
    )
    expect(htmlToText(undefined as unknown as string)).toBe('')
  })
})

describe('verifyWebhookSignature', () => {
  const secretBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
  const secret = `whsec_${btoa(String.fromCharCode(...secretBytes))}`
  const now = 1_800_000_000_000
  const timestamp = String(now / 1000)

  it('accepts a correct signature among several', async () => {
    const good = await sign(secretBytes, `msg_1.${timestamp}.{"a":1}`)
    expect(
      await verifyWebhookSignature({ secret, id: 'msg_1', timestamp, signature: `v1,wrong v1,${good}`, body: '{"a":1}', now }),
    ).toBe(true)
  })

  it('rejects tampering, old timestamps and missing parts', async () => {
    const good = await sign(secretBytes, `msg_1.${timestamp}.{"a":1}`)
    expect(await verifyWebhookSignature({ secret, id: 'msg_1', timestamp, signature: `v1,${good}`, body: '{"a":2}', now })).toBe(false)
    expect(
      await verifyWebhookSignature({ secret, id: 'msg_1', timestamp, signature: `v1,${good}`, body: '{"a":1}', now: now + 6 * 60_000 }),
    ).toBe(false)
    expect(await verifyWebhookSignature({ secret, id: null, timestamp, signature: 'v1,x', body: '' })).toBe(false)
    expect(await verifyWebhookSignature({ secret: '', id: 'a', timestamp, signature: 'v1,x', body: '' })).toBe(false)
    expect(await verifyWebhookSignature({ secret, id: 'a', timestamp: 'soon', signature: 'v1,x', body: '' })).toBe(false)
    expect(await verifyWebhookSignature({ secret: 'whsec_***', id: 'a', timestamp: String(Math.floor(Date.now() / 1000)), signature: 'v1,x', body: '' })).toBe(false)
  })
})

type Row = Record<string, unknown>

function fakeAdmin(options: {
  tables?: Record<string, Row | Row[] | null>
  insertError?: unknown
  rpc?: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown }
} = {}) {
  const outcomes: unknown[] = []
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = []
  return {
    outcomes,
    rpcCalls,
    from: vi.fn((table: string) => {
      const value = options.tables?.[table] ?? null
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        insert: async () => ({ error: options.insertError ?? null }),
        update: (payload: Row) => {
          outcomes.push(payload.outcome)
          return chain
        },
        maybeSingle: async () => ({ data: Array.isArray(value) ? value[0] ?? null : value, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: value, error: null }),
      }
      return chain
    }),
    rpc: vi.fn(async (fn: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ fn, args })
      return options.rpc ? options.rpc(fn, args) : { data: null, error: null }
    }),
  }
}

const event = (overrides: Row = {}) => ({
  type: 'email.received',
  data: { email_id: 'em_1', from: 'Ben <ben@mail.com>', to: [`r-${TOKEN}@${DOMAIN}`], ...overrides },
})

function emailFetch(body: Row | null, ok = true) {
  return vi.fn(async () => new Response(JSON.stringify(body ?? {}), { status: ok ? 200 : 404 }))
}

const env = (fetchImpl: ReturnType<typeof emailFetch>) => ({
  replyDomain: DOMAIN,
  resendKey: 're_key',
  siteUrl: 'https://trykai.sg',
  fetchImpl,
})

describe('handleInboundEmail', () => {
  const tables = (kind = 'booking') => ({
    message_reply_tokens: { kind, thread_id: BOOKING, user_id: 'ben' },
    users: { email: 'BEN@mail.com', display_name: 'Ben' },
    bookings: { id: BOOKING, sessions: { starts_at: '2026-12-19T06:00:00Z', listings: { title: 'Pottery' } } },
    listing_inquiries: { id: BOOKING, listings: { title: 'Pottery' } },
  })

  it('ignores other events, missing ids and other addresses', async () => {
    const admin = fakeAdmin()
    const fetchImpl = emailFetch(null)
    expect(await handleInboundEmail({ admin, event: { type: 'email.sent' }, env: env(fetchImpl) })).toBe('ignored')
    expect(await handleInboundEmail({ admin, event: event({ email_id: undefined }), env: env(fetchImpl) })).toBe('no_email_id')
    expect(await handleInboundEmail({ admin, event: event({ to: ['hello@trykai.sg'] }), env: env(fetchImpl) })).toBe('no_token')
    expect(await handleInboundEmail({ admin, event: event({ to: 'nope' }), env: env(fetchImpl) })).toBe('no_token')
    expect(await handleInboundEmail({ admin: fakeAdmin({ insertError: { code: '23505' } }), event: event(), env: env(fetchImpl) })).toBe('duplicate')
  })

  it('refuses unknown tokens and other senders', async () => {
    const fetchImpl = emailFetch(null)
    expect(await handleInboundEmail({ admin: fakeAdmin(), event: event(), env: env(fetchImpl) })).toBe('unknown_token')
    const admin = fakeAdmin({ tables: tables() })
    expect(await handleInboundEmail({ admin, event: event({ from: 'mallory@evil.com' }), env: env(fetchImpl) })).toBe('wrong_sender')
    expect(admin.outcomes).toEqual(['wrong_sender'])
    expect(
      await handleInboundEmail({ admin: fakeAdmin({ tables: { ...tables(), users: null } }), event: event(), env: env(fetchImpl) }),
    ).toBe('wrong_sender')
  })

  it('posts the reply without the quoted email and notifies the others', async () => {
    const fetchImpl = emailFetch({ text: 'See you!\n\nOn Sat, 12 Dec 2026, TryKai wrote:\n> old' })
    const admin = fakeAdmin({
      tables: tables(),
      rpc: (fn) => (fn === 'send_booking_message' ? { data: { ok: true }, error: null } : { data: [], error: null }),
    })
    expect(await handleInboundEmail({ admin, event: event(), env: env(fetchImpl) })).toBe('posted')
    expect(fetchImpl).toHaveBeenCalledWith('https://api.resend.com/emails/receiving/em_1', {
      headers: { Authorization: 'Bearer re_key' },
    })
    expect(admin.rpcCalls[0]).toEqual({
      fn: 'send_booking_message',
      args: { p_booking_id: BOOKING, p_sender_id: 'ben', p_body: 'See you!', p_image_path: null },
    })
    expect(admin.rpcCalls[1].fn).toBe('claim_message_recipients')
    expect(admin.outcomes).toEqual(['posted'])
  })

  it('posts into a question thread from HTML, but not contact details', async () => {
    const admin = fakeAdmin({
      tables: tables('inquiry'),
      rpc: (fn) => (fn === 'send_inquiry_message' ? { data: { ok: true }, error: null } : { data: [], error: null }),
    })
    expect(await handleInboundEmail({ admin, event: event(), env: env(emailFetch({ text: null, html: '<p>Yes please</p>' })) })).toBe('posted')
    expect(admin.rpcCalls[0]).toEqual({
      fn: 'question_booking_for',
      args: { p_inquiry_id: BOOKING, p_listing_id: null, p_user_id: expect.any(String) },
    })
    expect(admin.rpcCalls[1].args).toMatchObject({ p_inquiry_id: BOOKING, p_body: 'Yes please' })
    const blocked = fakeAdmin({ tables: tables('inquiry') })
    expect(await handleInboundEmail({ admin: blocked, event: event(), env: env(emailFetch({ text: 'whatsapp 91234567' })) })).toBe('contact_blocked')
  })

  it('posts a reply to a question email into the booking once the guest has booked', async () => {
    const JOINED = '30000000-0000-0000-0000-000000000099'
    const admin = fakeAdmin({
      tables: tables('inquiry'),
      rpc: (fn) =>
        fn === 'question_booking_for'
          ? { data: JOINED, error: null }
          : fn === 'send_booking_message'
            ? { data: { ok: true }, error: null }
            : { data: [], error: null },
    })
    expect(await handleInboundEmail({ admin, event: event(), env: env(emailFetch({ text: 'whatsapp 91234567' })) })).toBe('posted')
    expect(admin.rpcCalls[1]).toMatchObject({ fn: 'send_booking_message', args: { p_booking_id: JOINED } })
    expect(admin.rpcCalls.some((call) => call.fn === 'send_inquiry_message')).toBe(false)
  })

  it('records fetch failures, empty replies and refusals', async () => {
    expect(await handleInboundEmail({ admin: fakeAdmin({ tables: tables() }), event: event(), env: env(emailFetch(null, false)) })).toBe('fetch_failed')
    const throwing = vi.fn(async () => {
      throw new Error('down')
    })
    expect(await handleInboundEmail({ admin: fakeAdmin({ tables: tables() }), event: event(), env: env(throwing as never) })).toBe('fetch_failed')
    expect(await handleInboundEmail({ admin: fakeAdmin({ tables: tables() }), event: event(), env: env(emailFetch({ text: '> just a quote' })) })).toBe('empty')
    expect(await handleInboundEmail({ admin: fakeAdmin({ tables: tables() }), event: event(), env: env(emailFetch({})) })).toBe('empty')
    const closed = fakeAdmin({ tables: tables(), rpc: () => ({ data: { error: 'closed' }, error: null }) })
    expect(await handleInboundEmail({ admin: closed, event: event(), env: env(emailFetch({ text: 'hi' })) })).toBe('refused:closed')
    const db = fakeAdmin({ tables: tables(), rpc: () => ({ data: null, error: { message: 'x' } }) })
    expect(await handleInboundEmail({ admin: db, event: event(), env: env(emailFetch({ text: 'hi' })) })).toBe('refused:db')
    const odd = fakeAdmin({ tables: tables(), rpc: () => ({ data: null, error: null }) })
    expect(await handleInboundEmail({ admin: odd, event: event(), env: env(emailFetch({ text: 'hi' })) })).toBe('refused:unknown')
  })

  it('skips notifying when the conversation has gone', async () => {
    const admin = fakeAdmin({
      tables: { ...tables(), bookings: null },
      rpc: () => ({ data: { ok: true }, error: null }),
    })
    expect(await handleInboundEmail({ admin, event: event(), env: { ...env(emailFetch({ text: 'hi' })), resendKey: undefined } })).toBe('posted')
    expect(admin.rpcCalls).toHaveLength(1)
  })
})

describe('reply-to on message emails', () => {
  it('gives each person their own reply address when replies are on', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchImpl)
    const admin = fakeAdmin({
      rpc: (fn) =>
        fn === 'message_reply_token'
          ? { data: TOKEN, error: null }
          : { data: [{ user_id: 'hana', role: 'host', email: 'hana@x', display_name: 'Hana' }], error: null },
    })
    await notifyThread({
      admin,
      context: { kind: 'booking', threadId: BOOKING, listingTitle: 'Pottery', startsAt: null },
      senderId: 'ben',
      senderName: 'Ben',
      body: 'hi',
      siteUrl: 'https://trykai.sg',
      resendKey: 're_key',
      replyDomain: DOMAIN,
    })
    const sent = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(sent.reply_to).toBe(`r-${TOKEN}@${DOMAIN}`)
    expect(sent.html).toContain('You can also reply to this email')
    expect(admin.rpcCalls[1]).toEqual({
      fn: 'message_reply_token',
      args: { p_kind: 'booking', p_thread_id: BOOKING, p_user_id: 'hana' },
    })
    vi.unstubAllGlobals()
  })

  it('falls back to "reply on TryKai" copy without a token', () => {
    const html = bookingMessageHtml({ siteUrl: '', senderName: 'Ben', listingTitle: 'P', threadPath: '/messages/x', body: 'hi' })
    expect(html).toContain('Reply on TryKai so they see it')
  })
})

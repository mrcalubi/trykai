import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  alertReportedMessage,
  handleMessageAction,
  loadDisplayName,
  loadInquiryContext,
  loadThreadContext,
  messagePreview,
  threadPath,
  notifyThread,
  sendErrorMessage,
} from './bookingMessages.ts'
import { bookingMessageHtml, bookingMessageSubject } from './email.ts'
import { telegramNewMessage } from './telegram.ts'

const BOOKING = '30000000-0000-0000-0000-000000000001'
const SESSION = '20000000-0000-0000-0000-000000000001'
const MESSAGE = '40000000-0000-0000-0000-000000000001'
const HOST = 'host-1'

type Row = Record<string, unknown>

/** A small stand-in for the service-role client: tables answer by name, RPCs by function. */
function fakeAdmin(options: {
  tables?: Record<string, Row | Row[] | null>
  rpc?: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown }
} = {}) {
  const updates: { table: string; payload: Row }[] = []
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = []
  function query(table: string) {
    const value = options.tables?.[table] ?? null
    const result = { data: value, error: null }
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      not: () => chain,
      update: (payload: Row) => {
        updates.push({ table, payload })
        return chain
      },
      maybeSingle: async () => ({ data: Array.isArray(value) ? value[0] ?? null : value, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve(result),
    }
    return chain
  }
  return {
    updates,
    rpcCalls,
    from: vi.fn(query),
    rpc: vi.fn(async (fn: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ fn, args })
      return options.rpc ? options.rpc(fn, args) : { data: null, error: null }
    }),
  }
}

const context = { kind: 'booking' as const, threadId: BOOKING, listingTitle: 'Pottery', startsAt: '2026-12-19T06:00:00Z' }
const env = { siteUrl: 'https://trykai.sg', resendKey: undefined, telegramToken: undefined }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('copy helpers', () => {
  it('maps send errors to plain words', () => {
    expect(sendErrorMessage('closed')).toBe('This conversation has closed.')
    expect(sendErrorMessage('rate_limited')).toMatch(/last hour/)
    expect(sendErrorMessage('weird')).toBe("Couldn't send that. Try again.")
    expect(sendErrorMessage(null)).toBe("Couldn't send that. Try again.")
  })

  it('previews on one line and trims long text', () => {
    expect(messagePreview('  hi\n\nthere  ')).toBe('hi there')
    expect(messagePreview('a'.repeat(200), 10)).toBe(`${'a'.repeat(9)}…`)
    expect(messagePreview(undefined as unknown as string)).toBe('')
  })

  it('builds the email and Telegram for a new message', () => {
    expect(bookingMessageSubject('Hana')).toBe('💬 Hana sent you a message')
    expect(bookingMessageSubject('  ')).toBe('💬 Someone sent you a message')
    const html = bookingMessageHtml({
      siteUrl: 'https://trykai.sg',
      recipientName: 'Ben',
      senderName: 'Hana',
      listingTitle: 'Pottery <3',
      startsAt: context.startsAt,
      threadPath: `/messages/${BOOKING}`,
      body: 'See you <b>soon</b>',
    })
    expect(html).toContain(`https://trykai.sg/messages/${BOOKING}`)
    expect(html).toContain('See you &lt;b&gt;soon&lt;/b&gt;')
    expect(html).toContain('Pottery &lt;3')
    expect(html).toContain('reaches the TryKai team, not Hana')
    const question = bookingMessageHtml({ siteUrl: '', senderName: '', listingTitle: 'X', threadPath: '/messages/ask/q1', body: 'hi', beforeBooking: true })
    expect(question).toContain('New message from Someone')
    expect(question).toContain('sent you a question about <strong>X</strong>:')
    expect(question).toContain('/messages/ask/q1')
    expect(
      telegramNewMessage({ senderName: 'Ben', listingTitle: 'Pottery', preview: 'late', threadPath: `/messages/${BOOKING}` }),
    ).toEqual({
      text: 'New message from Ben about Pottery: "late"',
      url: `https://trykai.sg/messages/${BOOKING}`,
      label: 'Reply',
    })
    expect(telegramNewMessage({ senderName: '', listingTitle: 'P', preview: 'x', threadPath: '/messages/x' }).text).toMatch(
      /^New message from Someone/,
    )
  })
})

describe('loading context', () => {
  it('reads the listing and time, with listings as object or array', async () => {
    const asObject = fakeAdmin({
      tables: { bookings: { id: BOOKING, sessions: { starts_at: context.startsAt, listings: { title: ' Pottery ' } } } },
    })
    expect(await loadThreadContext(asObject, BOOKING)).toEqual(context)
    const asArray = fakeAdmin({
      tables: { bookings: { id: BOOKING, sessions: { starts_at: context.startsAt, listings: [{ title: '' }] } } },
    })
    expect((await loadThreadContext(asArray, BOOKING))?.listingTitle).toBe('your session')
    expect(await loadThreadContext(fakeAdmin(), BOOKING)).toBeNull()
    expect(await loadThreadContext(fakeAdmin({ tables: { bookings: { id: BOOKING, sessions: null } } }), BOOKING)).toBeNull()
  })

  it('reads a display name', async () => {
    expect(await loadDisplayName(fakeAdmin({ tables: { users: { display_name: ' Ben ' } } }), 'u')).toBe('Ben')
    expect(await loadDisplayName(fakeAdmin(), 'u')).toBe('')
  })
})

describe('notifyThread', () => {
  it('emails everyone claimed and sends Telegram to the connected', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchImpl)
    const admin = fakeAdmin({
      tables: { users: { telegram_chat_id: 42 } },
      rpc: () => ({
        data: [
          { user_id: HOST, role: 'host', email: 'host@x', display_name: 'Hana' },
          { user_id: 'friend', role: 'companion', email: 'friend@x', display_name: null },
        ],
        error: null,
      }),
    })
    const count = await notifyThread({
      admin,
      context,
      senderId: 'ben',
      senderName: '',
      body: 'Running late',
      siteUrl: 'https://trykai.sg',
      resendKey: 're_key',
      telegramToken: 'tg',
      fetchImpl,
    })
    expect(count).toBe(2)
    expect(admin.rpcCalls[0]).toEqual({ fn: 'claim_message_recipients', args: { p_booking_id: BOOKING, p_sender_id: 'ben' } })
    const urls = fetchImpl.mock.calls.map((call) => String(call[0]))
    expect(urls.filter((url) => url.includes('resend.com'))).toHaveLength(2)
    expect(urls.filter((url) => url.includes('api.telegram.org'))).toHaveLength(2)
    const email = JSON.parse(String(fetchImpl.mock.calls.find((call) => String(call[0]).includes('resend'))?.[1]?.body))
    expect(email.subject).toBe('💬 Someone sent you a message')
  })

  it('also pushes to browsers when push is on', async () => {
    const pushSender = vi.fn(async () => 201)
    const admin = fakeAdmin({
      tables: { push_subscriptions: [{ endpoint: 'https://push', p256dh: 'p', auth: 'a' }] },
      rpc: () => ({ data: [{ user_id: HOST, role: 'host', email: null, display_name: 'Hana' }], error: null }),
    })
    await notifyThread({ admin, context, senderId: 'ben', senderName: 'Ben', body: 'Late', ...env, pushSender })
    expect(pushSender).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(String(pushSender.mock.calls[0][1]))
    expect(payload).toMatchObject({ title: 'Ben · Pottery', body: 'Late', url: `/messages/${BOOKING}` })
  })

  it('does nothing when the claim fails, and never throws', async () => {
    expect(
      await notifyThread({ admin: fakeAdmin({ rpc: () => ({ data: null, error: { message: 'x' } }) }), context, senderId: 'a', senderName: 'A', body: 'b', ...env }),
    ).toBe(0)
    const broken = fakeAdmin()
    broken.rpc = vi.fn(async () => {
      throw new Error('down')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await notifyThread({ admin: broken, context, senderId: 'a', senderName: 'A', body: 'b', ...env })).toBe(0)
  })
})

describe('alertReportedMessage', () => {
  it('tells linked admins with a link to the thread', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const admin = fakeAdmin({ tables: { users: [{ telegram_chat_id: 7 }] } })
    const sent = await alertReportedMessage({
      admin,
      threadPath: `/messages/${BOOKING}`,
      reporterName: '',
      reason: 'rude',
      siteUrl: 'https://trykai.sg/',
      telegramToken: 'tg',
      fetchImpl,
    })
    expect(sent).toBe(1)
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.text).toBe('Message reported by Someone. Reason: "rude"')
    expect(body.reply_markup.inline_keyboard[0][0].url).toBe(`https://trykai.sg/messages/${BOOKING}`)
    await alertReportedMessage({ admin, threadPath: `/messages/${BOOKING}`, reporterName: 'Ben', reason: null, siteUrl: 'https://trykai.sg', telegramToken: 'tg', fetchImpl })
    expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body)).text).toBe('Message reported by Ben.')
  })
})

describe('questions before booking', () => {
  const INQUIRY = '50000000-0000-0000-0000-000000000001'
  const LISTING = '10000000-0000-0000-0000-000000000001'

  it('needs a listing or a conversation, and blocks contact details', async () => {
    const admin = fakeAdmin()
    expect((await handleMessageAction({ admin, userId: 'ash', request: { action: 'ask', body: 'hi' }, env })).status).toBe(400)
    const contact = await handleMessageAction({
      admin,
      userId: 'ash',
      request: { action: 'ask', listing_id: LISTING, body: 'whatsapp me at 9123 4567' },
      env,
    })
    expect(contact.body).toMatchObject({ code: 'contact_before_booking' })
    // Only the look-up for a booking it joined; nothing is sent.
    expect(admin.rpcCalls.map((call) => call.fn)).toEqual(['question_booking_for'])
  })

  it('refuses a photo before there is a booking, and sends nothing', async () => {
    const admin = fakeAdmin({ rpc: () => ({ data: null, error: null }) })
    const result = await handleMessageAction({
      admin,
      userId: 'ash',
      request: { action: 'ask', listing_id: LISTING, body: 'Like this?', image_path: 'aaaaaaaa-0000-0000-0000-000000000001/photo-1.jpg' },
      env,
    })
    expect(result).toMatchObject({ status: 400, body: { code: 'photo_before_booking' } })
    expect(admin.rpcCalls.map((call) => call.fn)).toEqual(['question_booking_for'])
  })

  it('asks a first question and notifies the host', async () => {
    const admin = fakeAdmin({
      tables: { listing_inquiries: { id: INQUIRY, listings: [{ title: 'Pottery' }] }, users: { display_name: 'Ash' } },
      rpc: (fn) =>
        fn === 'send_inquiry_message'
          ? { data: { ok: true, inquiry_id: INQUIRY, message: { id: 'm1', body: 'Is it for beginners?' } }, error: null }
          : { data: [], error: null },
    })
    const result = await handleMessageAction({
      admin,
      userId: 'ash',
      request: { action: 'ask', listing_id: LISTING, inquiry_id: 'junk', body: 'Is it for beginners?' },
      env,
    })
    expect(result).toMatchObject({ status: 200, body: { inquiry_id: INQUIRY } })
    expect(admin.rpcCalls[0]).toEqual({
      fn: 'question_booking_for',
      args: { p_inquiry_id: null, p_listing_id: LISTING, p_user_id: 'ash' },
    })
    expect(admin.rpcCalls[1].args).toEqual({
      p_inquiry_id: null,
      p_listing_id: LISTING,
      p_sender_id: 'ash',
      p_body: 'Is it for beginners?',
    })
    expect(await result.background).toBe(0)
    expect(admin.rpcCalls[2]).toEqual({ fn: 'claim_inquiry_recipients', args: { p_inquiry_id: INQUIRY, p_sender_id: 'ash' } })
  })

  it('replies in a conversation and drops odd photo paths', async () => {
    const admin = fakeAdmin({ rpc: () => ({ data: { ok: true, inquiry_id: INQUIRY, message: {} }, error: null }) })
    const result = await handleMessageAction({
      admin,
      userId: 'hana',
      request: { action: 'ask', inquiry_id: INQUIRY, listing_id: LISTING, body: 'Yes!', image_path: '../etc/passwd' },
      env,
    })
    expect(admin.rpcCalls[0].args).toEqual({ p_inquiry_id: INQUIRY, p_listing_id: null, p_user_id: 'hana' })
    expect(admin.rpcCalls[1].args).toMatchObject({ p_inquiry_id: INQUIRY, p_listing_id: null })
    expect(await result.background).toBe(0)
  })

  it('sends into the booking once the guest has booked, where contact details are fine', async () => {
    const admin = fakeAdmin({
      tables: { bookings: { id: BOOKING, sessions: { starts_at: '2026-12-19T06:00:00Z', listings: { title: 'Pottery' } } } },
      rpc: (fn) =>
        fn === 'question_booking_for'
          ? { data: BOOKING, error: null }
          : fn === 'send_booking_message'
            ? { data: { ok: true, message: { id: 'm2', body: 'My number is 9123 4567' } }, error: null }
            : { data: [], error: null },
    })
    const result = await handleMessageAction({
      admin,
      userId: 'ash',
      request: { action: 'ask', inquiry_id: INQUIRY, body: 'My number is 9123 4567' },
      env,
    })
    expect(result).toMatchObject({ status: 200, body: { booking_id: BOOKING, message: { id: 'm2' } } })
    expect(admin.rpcCalls[1]).toEqual({
      fn: 'send_booking_message',
      args: { p_booking_id: BOOKING, p_sender_id: 'ash', p_body: 'My number is 9123 4567', p_image_path: null },
    })
    expect(admin.rpcCalls.some((call) => call.fn === 'send_inquiry_message')).toBe(false)
    expect(await result.background).toBe(0)
    expect(admin.rpcCalls[2].fn).toBe('claim_message_recipients')
  })

  it('passes on a refusal from the booking it joined', async () => {
    const admin = fakeAdmin({
      rpc: (fn) =>
        fn === 'question_booking_for' ? { data: BOOKING, error: null } : { data: { error: 'rate_limited' }, error: null },
    })
    const result = await handleMessageAction({ admin, userId: 'ash', request: { action: 'ask', inquiry_id: INQUIRY, body: 'hi' }, env })
    expect(result).toMatchObject({ status: 400, body: { code: 'rate_limited' } })
    expect(result.body).not.toHaveProperty('booking_id')
  })

  it('points to the booking when it was booked while sending', async () => {
    const admin = fakeAdmin({
      rpc: (fn) =>
        fn === 'send_inquiry_message'
          ? { data: { error: 'booked', booking_id: BOOKING }, error: null }
          : { data: null, error: null },
    })
    const result = await handleMessageAction({ admin, userId: 'ash', request: { action: 'ask', listing_id: LISTING, body: 'hi' }, env })
    expect(result).toEqual({
      status: 409,
      body: { error: sendErrorMessage('booked'), code: 'booked', booking_id: BOOKING },
    })
  })

  it('explains refusals and failures', async () => {
    const refused = await handleMessageAction({
      admin: fakeAdmin({ rpc: () => ({ data: { error: 'too_many_new' }, error: null }) }),
      userId: 'ash',
      request: { action: 'ask', listing_id: LISTING, body: 'hi' },
      env,
    })
    expect(refused.body).toMatchObject({ code: 'too_many_new' })
    const noId = await handleMessageAction({
      admin: fakeAdmin({ rpc: () => ({ data: { ok: true }, error: null }) }),
      userId: 'ash',
      request: { action: 'ask', listing_id: LISTING },
      env,
    })
    expect(noId.body).toMatchObject({ code: 'failed' })
    const failed = await handleMessageAction({
      admin: fakeAdmin({ rpc: () => ({ data: null, error: { message: 'db' } }) }),
      userId: 'ash',
      request: { action: 'ask', listing_id: LISTING, body: 'hi' },
      env,
    })
    expect(failed.status).toBe(500)
  })

  it('reads the listing title for notifications', async () => {
    expect(await loadInquiryContext(fakeAdmin({ tables: { listing_inquiries: { id: INQUIRY, listings: { title: '' } } } }), INQUIRY)).toEqual({
      kind: 'inquiry',
      threadId: INQUIRY,
      listingTitle: 'a session',
      startsAt: null,
    })
    expect(await loadInquiryContext(fakeAdmin(), INQUIRY)).toBeNull()
    expect(threadPath('inquiry', INQUIRY)).toBe(`/messages/ask/${INQUIRY}`)
  })

  it('says "Sent a photo" when a message has no words', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchImpl)
    const admin = fakeAdmin({
      rpc: () => ({ data: [{ user_id: HOST, role: 'host', email: 'host@x', display_name: 'Hana' }], error: null }),
    })
    await notifyThread({ admin, context, senderId: 'ben', senderName: 'Ben', body: '  ', siteUrl: 'https://trykai.sg', resendKey: 'k', fetchImpl })
    const email = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(email.html).toContain('Sent a photo')
  })
})

describe('handleMessageAction', () => {
  const message = { id: MESSAGE, body: 'hi', sender_id: 'ben' }

  it('rejects unknown actions and missing ids', async () => {
    const admin = fakeAdmin()
    expect((await handleMessageAction({ admin, userId: 'ben', request: { action: 'dance' }, env })).status).toBe(400)
    for (const action of ['send', 'broadcast', 'report']) {
      const result = await handleMessageAction({ admin, userId: 'ben', request: { action, booking_id: 'x' }, env })
      expect(result.status).toBe(400)
    }
  })

  it('sends, then notifies in the background', async () => {
    const admin = fakeAdmin({
      tables: {
        bookings: { id: BOOKING, sessions: { starts_at: context.startsAt, listings: { title: 'Pottery' } } },
        users: { display_name: 'Ben' },
      },
      rpc: (fn) =>
        fn === 'send_booking_message'
          ? { data: { ok: true, message }, error: null }
          : { data: [], error: null },
    })
    const result = await handleMessageAction({
      admin,
      userId: 'ben',
      request: { action: 'send', booking_id: BOOKING, body: 'hi' },
      env,
    })
    expect(result).toMatchObject({ status: 200, body: { message } })
    expect(admin.rpcCalls[0]).toEqual({
      fn: 'send_booking_message',
      args: { p_booking_id: BOOKING, p_sender_id: 'ben', p_body: 'hi', p_image_path: null },
    })
    expect(await result.background).toBe(0)
    expect(admin.rpcCalls[1].fn).toBe('claim_message_recipients')
  })

  it('skips notifying when the booking has gone, and handles a missing body', async () => {
    const admin = fakeAdmin({ rpc: () => ({ data: { ok: true, message: {} }, error: null }) })
    const result = await handleMessageAction({ admin, userId: 'ben', request: { action: 'send', booking_id: BOOKING }, env })
    expect(result.status).toBe(200)
    expect(admin.rpcCalls[0].args.p_body).toBe('')
    expect(await result.background).toBe(0)
  })

  it('returns plain errors for refused or failed sends', async () => {
    const refused = await handleMessageAction({
      admin: fakeAdmin({ rpc: () => ({ data: { error: 'closed' }, error: null }) }),
      userId: 'ben',
      request: { action: 'send', booking_id: BOOKING, body: 'hi' },
      env,
    })
    expect(refused).toEqual({ status: 400, body: { error: 'This conversation has closed.', code: 'closed' } })
    const unknown = await handleMessageAction({
      admin: fakeAdmin({ rpc: () => ({ data: null, error: null }) }),
      userId: 'ben',
      request: { action: 'send', booking_id: BOOKING, body: 'hi' },
      env,
    })
    expect(unknown.body).toEqual({ error: "Couldn't send that. Try again.", code: 'failed' })
    const failed = await handleMessageAction({
      admin: fakeAdmin({ rpc: () => ({ data: null, error: { message: 'db' } }) }),
      userId: 'ben',
      request: { action: 'send', booking_id: BOOKING, body: 'hi' },
      env,
    })
    expect(failed.status).toBe(500)
  })

  describe('broadcast', () => {
    const tables = (hostId: string, bookings: Row[]) => ({
      sessions: { id: SESSION, listings: { host_id: hostId } },
      bookings: Object.assign(bookings, {
        id: BOOKING,
        sessions: { starts_at: context.startsAt, listings: { title: 'Pottery' } },
      }),
      users: { display_name: 'Hana' },
    })

    it('only lets the host message a session', async () => {
      const result = await handleMessageAction({
        admin: fakeAdmin({ tables: tables('someone-else', [{ id: BOOKING }]) }),
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env,
      })
      expect(result.status).toBe(403)
      const missing = await handleMessageAction({
        admin: fakeAdmin(),
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env,
      })
      expect(missing.status).toBe(403)
    })

    it('needs at least one confirmed booking', async () => {
      const result = await handleMessageAction({
        admin: fakeAdmin({ tables: { sessions: { id: SESSION, listings: [{ host_id: HOST }] }, bookings: [] } }),
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env,
      })
      expect(result.body).toEqual({ error: 'No one has booked this session yet.', code: 'no_guests' })
      const none = await handleMessageAction({
        admin: fakeAdmin({ tables: { sessions: { id: SESSION, listings: { host_id: HOST } } } }),
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION },
        env,
      })
      expect(none.status).toBe(400)
    })

    it('sends one message per booking with a shared broadcast id', async () => {
      let n = 0
      const admin = fakeAdmin({
        tables: tables(HOST, [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }]),
        rpc: (fn, args) => {
          if (fn !== 'send_booking_message') return { data: [], error: null }
          n += 1
          if (args.p_booking_id === 'b2') return { data: { error: 'closed' }, error: null }
          return { data: { ok: true, message: { body: 'late' } }, error: null }
        },
      })
      const result = await handleMessageAction({
        admin,
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env: { ...env, newId: () => 'bc-1' },
      })
      expect(result).toMatchObject({ status: 200, body: { sent: 2, skipped: 1 } })
      expect(n).toBe(3)
      expect(admin.rpcCalls.every((call) => call.args.p_broadcast_id === 'bc-1')).toBe(true)
      expect(await result.background).toBe(0)
    })

    it('reports the first error when nothing could be sent', async () => {
      const admin = fakeAdmin({
        tables: tables(HOST, [{ id: 'b1' }, { id: 'b2' }]),
        rpc: (_fn, args) =>
          args.p_booking_id === 'b1' ? { data: null, error: { message: 'db' } } : { data: { error: 'closed' }, error: null },
      })
      const result = await handleMessageAction({
        admin,
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env,
      })
      expect(result.body).toEqual({ error: "Couldn't send that. Try again.", code: 'failed' })
      const rateLimited = await handleMessageAction({
        admin: fakeAdmin({ tables: tables(HOST, [{ id: 'b1' }]), rpc: () => ({ data: {}, error: null }) }),
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env,
      })
      expect(rateLimited.body.code).toBe('failed')
    })

    it('uses a random id by default and skips notify for a booking that vanished', async () => {
      vi.stubGlobal('crypto', { randomUUID: () => 'rand-1' })
      const admin = fakeAdmin({
        tables: { sessions: { id: SESSION, listings: { host_id: HOST } }, bookings: [{ id: 'b1' }], users: null },
        rpc: (fn) => (fn === 'send_booking_message' ? { data: { ok: true, message: {} }, error: null } : { data: [], error: null }),
      })
      const result = await handleMessageAction({
        admin,
        userId: HOST,
        request: { action: 'broadcast', session_id: SESSION, body: 'late' },
        env,
      })
      expect(admin.rpcCalls[0].args.p_broadcast_id).toBe('rand-1')
      expect(await result.background).toBe(0)
    })
  })

  describe('report', () => {
    it('links an inquiry report to its conversation', async () => {
      const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
      const admin = fakeAdmin({
        tables: { users: [{ telegram_chat_id: 7, display_name: 'Ben' }] },
        rpc: () => ({ data: { ok: true, kind: 'inquiry', thread_id: 'q1' }, error: null }),
      })
      const result = await handleMessageAction({
        admin,
        userId: 'ben',
        request: { action: 'report', message_id: MESSAGE },
        env: { ...env, telegramToken: 'tg', fetchImpl },
      })
      expect(await result.background).toBe(1)
      expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).reply_markup.inline_keyboard[0][0].url).toBe(
        'https://trykai.sg/messages/ask/q1',
      )
    })

    function reportWith(data: unknown, error: unknown = null) {
      return handleMessageAction({
        admin: fakeAdmin({ tables: { users: [{ telegram_chat_id: null, display_name: 'Ben' }] }, rpc: () => ({ data, error }) }),
        userId: 'ben',
        request: { action: 'report', message_id: MESSAGE, reason: 'rude' },
        env,
      })
    }

    it('reports and alerts admins once', async () => {
      const first = await reportWith({ ok: true, booking_id: BOOKING, already: false })
      expect(first.body).toEqual({ ok: true })
      expect(await first.background).toBe(0)
      const again = await reportWith({ ok: true, booking_id: BOOKING, already: true })
      expect(again.background).toBeUndefined()
    })

    it('explains refusals', async () => {
      expect((await reportWith({ error: 'own_message' })).body.code).toBe('own_message')
      expect((await reportWith({ error: 'not_found' })).status).toBe(404)
      expect((await reportWith(null, { message: 'db' })).status).toBe(500)
    })

    it('reports without a reason', async () => {
      const admin = fakeAdmin({ rpc: () => ({ data: { ok: true, booking_id: BOOKING }, error: null }) })
      await handleMessageAction({ admin, userId: 'ben', request: { action: 'report', message_id: MESSAGE }, env })
      expect(admin.rpcCalls[0].args.p_reason).toBeNull()
    })
  })
})

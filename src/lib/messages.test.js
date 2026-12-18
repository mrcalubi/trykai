import { beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from './supabase'
import {
  MESSAGES_READ_EVENT,
  closedLine,
  formatMessageTime,
  formatSessionWhen,
  loadThread,
  loadThreads,
  loadUnreadCount,
  messageSession,
  notifyMessagesRead,
  otherPartyLabel,
  quickReplies,
  reportMessage,
  sendMessage,
  senderName,
  senderRole,
  sharesContact,
  askHost,
  loadAskInfo,
  messagePhotoUrl,
  threadHref,
  uploadMessagePhoto,
} from './messages'

vi.mock('./supabase')
vi.mock('./reviewPhotos', () => ({
  IMAGE_ACCEPT: 'image/*',
  compressReviewPhoto: vi.fn(async (file) => {
    if (file.name === 'bad.heic') throw new Error('Could not read that photo.')
    if (file.name === 'odd') throw new Error('')
    return new Blob(['x'], { type: 'image/jpeg' })
  }),
}))

const thread = {
  me: 'me',
  role: 'booker',
  status: 'open',
  booking: { id: 'b1', status: 'confirmed' },
  people: [
    { id: 'host', role: 'host', name: 'Hana' },
    { id: 'me', role: 'booker', name: 'Ben' },
    { id: 'f1', role: 'companion', name: 'Amy' },
  ],
}

beforeEach(() => {
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } }, error: null })
})

describe('formatting', () => {
  it('shows only the time for today and the day otherwise (Singapore time)', () => {
    const now = new Date('2026-12-12T04:00:00Z') // 12 pm SGT
    expect(formatMessageTime('2026-12-12T01:05:00Z', now)).toBe('9:05 am')
    expect(formatMessageTime('2026-12-10T10:30:00Z', now)).toBe('Thu, 10 Dec, 6:30 pm')
    expect(formatSessionWhen('2026-12-19T06:00:00Z')).toBe('Sat, 19 Dec, 2:00 pm')
  })
})

describe('quickReplies', () => {
  const booking = { starts_at: '2026-12-19T06:00:00Z', duration_mins: 90 }
  it('offers one-tap lines on the day until the session ends', () => {
    expect(quickReplies('booker', booking, new Date('2026-12-19T02:00:00Z'))[0]).toMatch(/10 minutes late/)
    expect(quickReplies('host', booking, new Date('2026-12-19T02:00:00Z'))[0]).toMatch(/few minutes late/)
    expect(quickReplies('booker', booking, new Date('2026-12-18T02:00:00Z'))).toEqual([])
    expect(quickReplies('booker', booking, new Date('2026-12-19T08:00:00Z'))).toEqual([])
    expect(quickReplies('booker', { starts_at: '2026-12-19T06:00:00Z' }, new Date('2026-12-19T07:30:00Z'))).toHaveLength(2)
    expect(quickReplies('booker', null)).toEqual([])
  })
})

describe('sharesContact', () => {
  it('spots numbers, links, emails and other channels', () => {
    expect(sharesContact('call me at 9123 4567')).toBe(true)
    expect(sharesContact('+65 81234567')).toBe(true)
    expect(sharesContact('see www.mysite.com')).toBe(true)
    expect(sharesContact('ben@mail.com')).toBe(true)
    expect(sharesContact('dm me on whatsapp')).toBe(true)
    expect(sharesContact('just paynow me')).toBe(true)
    expect(sharesContact('See you at 2pm, room 12')).toBe(false)
    expect(sharesContact(undefined)).toBe(false)
  })
})

describe('thread labels', () => {
  it('says why a thread is closed', () => {
    expect(closedLine(null)).toBeNull()
    expect(closedLine(thread)).toBeNull()
    expect(closedLine({ ...thread, role: 'admin' })).toMatch(/admin/)
    expect(closedLine({ ...thread, status: 'none' })).toMatch(/confirmed/)
    expect(closedLine({ ...thread, status: 'closed', booking: { status: 'cancelled' } })).toMatch(/cancelled/)
    expect(closedLine({ ...thread, status: 'closed' })).toMatch(/3 days/)
    expect(closedLine({ kind: 'inquiry', role: 'asker', status: 'open' })).toBeNull()
    expect(closedLine({ kind: 'inquiry', role: 'asker', status: 'closed' })).toMatch(/30 days/)
  })

  it('names the other people and senders', () => {
    expect(otherPartyLabel(thread)).toBe('Hana + 1 other')
    expect(otherPartyLabel({ ...thread, people: thread.people.slice(0, 2) })).toBe('Hana')
    expect(otherPartyLabel({ ...thread, people: [...thread.people, { id: 'f2', name: 'Cy' }] })).toBe('Hana + 2 others')
    expect(otherPartyLabel({ me: 'me', people: [{ id: 'me', name: 'Ben' }] })).toBe('')
    expect(otherPartyLabel(null)).toBe('')
    expect(senderName(thread, 'me')).toBe('You')
    expect(senderName(thread, 'host')).toBe('Hana')
    expect(senderName(thread, 'gone')).toBe('Someone')
    expect(senderName(null, 'x')).toBe('Someone')
    expect(senderRole(thread, 'host')).toBe('host')
    expect(senderRole(null, 'host')).toBeNull()
  })

  it('announces a read so the nav can refresh', () => {
    const listener = vi.fn()
    window.addEventListener(MESSAGES_READ_EVENT, listener)
    notifyMessagesRead()
    expect(listener).toHaveBeenCalledTimes(1)
    window.removeEventListener(MESSAGES_READ_EVENT, listener)
  })
})

describe('loading', () => {
  it('loads a thread, or explains why not', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: thread, error: null })
    expect(await loadThread('booking', 'b1')).toEqual({ thread })
    expect(supabase.rpc).toHaveBeenCalledWith('booking_thread', { p_booking_id: 'b1' })
    supabase.rpc.mockResolvedValueOnce({ data: thread, error: null })
    expect(await loadThread('inquiry', 'q1')).toEqual({ thread })
    expect(supabase.rpc).toHaveBeenCalledWith('inquiry_thread', { p_inquiry_id: 'q1' })
    supabase.rpc.mockResolvedValueOnce({ data: { error: 'not_found' }, error: null })
    expect(await loadThread('booking', 'b1')).toEqual({ error: "This conversation isn't available.", missing: true })
    supabase.rpc.mockResolvedValueOnce({ data: { error: 'not_signed_in' }, error: null })
    expect((await loadThread('booking', 'b1')).error).toBe('Log in to see messages.')
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
    expect((await loadThread('booking', 'b1')).error).toMatch(/connection/)
  })

  it('loads threads and the unread count', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: [{ booking_id: 'b1' }], error: null })
    expect(await loadThreads()).toEqual({ threads: [{ booking_id: 'b1' }] })
    supabase.rpc.mockResolvedValueOnce({ data: null, error: null })
    expect(await loadThreads()).toEqual({ threads: [] })
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    expect((await loadThreads()).error).toBeTruthy()
    supabase.rpc.mockResolvedValueOnce({ data: 3, error: null })
    expect(await loadUnreadCount()).toBe(3)
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    expect(await loadUnreadCount()).toBe(0)
    supabase.rpc.mockResolvedValueOnce({ data: 'nope', error: null })
    expect(await loadUnreadCount()).toBe(0)
  })
})

describe('actions', () => {
  it('sends, messages a session and reports through the edge function', async () => {
    supabase.functions.invoke.mockResolvedValueOnce({ data: { message: { id: 'm1' } }, error: null })
    expect(await sendMessage({ kind: 'booking', threadId: 'b1', body: 'hi' })).toEqual({ message: { id: 'm1' }, bookingId: null })
    expect(supabase.functions.invoke).toHaveBeenLastCalledWith('booking-messages', {
      body: { action: 'send', booking_id: 'b1', body: 'hi', image_path: null },
      headers: { Authorization: 'Bearer tok' },
    })
    supabase.functions.invoke.mockResolvedValueOnce({ data: { message: { id: 'm2' } }, error: null })
    await sendMessage({ kind: 'inquiry', threadId: 'q1', body: 'hi', imagePath: 'u/p.jpg' })
    expect(supabase.functions.invoke).toHaveBeenLastCalledWith('booking-messages', {
      body: { action: 'ask', inquiry_id: 'q1', body: 'hi', image_path: 'u/p.jpg' },
      headers: { Authorization: 'Bearer tok' },
    })
    supabase.functions.invoke.mockResolvedValueOnce({ data: { inquiry_id: 'q2', message: { id: 'm3' } }, error: null })
    expect(await askHost({ listingId: 'l1', body: 'Beginners?' })).toEqual({ inquiryId: 'q2', bookingId: null, message: { id: 'm3' } })
    supabase.functions.invoke.mockResolvedValueOnce({ data: { sent: 2, skipped: '1' }, error: null })
    expect(await messageSession('s1', 'late')).toEqual({ sent: 2, skipped: 1 })
    supabase.functions.invoke.mockResolvedValueOnce({ data: {}, error: null })
    expect(await messageSession('s1', 'late')).toEqual({ sent: 0, skipped: 0 })
    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null })
    expect(await reportMessage('m1', 'rude')).toEqual({ ok: true })
  })

  it('passes errors through with their code', async () => {
    supabase.functions.invoke.mockResolvedValue({
      data: { error: 'This conversation has closed.', code: 'closed' },
      error: { message: 'non-2xx' },
    })
    expect(await sendMessage({ kind: 'booking', threadId: 'b1', body: 'hi' })).toEqual({ error: 'This conversation has closed.', code: 'closed' })
    expect(await askHost({ listingId: 'l1', body: 'hi' })).toEqual({ error: 'This conversation has closed.', code: 'closed' })
    expect(await messageSession('s1', 'hi')).toEqual({ error: 'This conversation has closed.', code: 'closed' })
    expect(await reportMessage('m1')).toEqual({ error: 'This conversation has closed.' })
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Bad' }, error: null })
    expect(await sendMessage({ kind: 'booking', threadId: 'b1', body: 'hi' })).toEqual({ error: 'Bad', code: null })
  })
})

describe('questions and photos', () => {
  it('links each kind of conversation', () => {
    expect(threadHref('booking', 'b 1')).toBe('/messages/b%201')
    expect(threadHref('inquiry', 'q1')).toBe('/messages/ask/q1')
    expect(closedLine({ kind: 'inquiry', role: 'asker', status: 'open' })).toBeNull()
  })

  it('loads what the ask page needs', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { listing_title: 'Pottery', can_ask: true }, error: null })
    expect(await loadAskInfo('l1')).toEqual({ info: { listing_title: 'Pottery', can_ask: true } })
    expect(supabase.rpc).toHaveBeenCalledWith('inquiry_start_info', { p_listing_id: 'l1' })
    supabase.rpc.mockResolvedValueOnce({ data: { error: 'not_found' }, error: null })
    expect(await loadAskInfo('l1')).toEqual({ error: "This listing isn't available.", missing: true })
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    expect((await loadAskInfo('l1')).error).toMatch(/Try again/)
  })

  it('compresses and uploads a photo into your own folder', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'tok', user: { id: 'u1' } } }, error: null })
    const result = await uploadMessagePhoto(new File(['x'], 'cup.jpg'))
    expect(result.path).toMatch(/^u1\/[\w-]+\.jpg$/)
    expect(supabase.storage.from).toHaveBeenCalledWith('message-photos')
    expect((await uploadMessagePhoto(new File(['x'], 'bad.heic'))).error).toBe('Could not read that photo.')
    expect((await uploadMessagePhoto(new File(['x'], 'odd'))).error).toMatch(/didn't work/)
    supabase.storage.from('message-photos').upload.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    expect((await uploadMessagePhoto(new File(['x'], 'cup.jpg'))).error).toMatch(/didn't upload/)
    supabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    expect((await uploadMessagePhoto(new File(['x'], 'cup.jpg'))).error).toMatch(/Log in again/)
  })

  it('gets a short-lived photo link, and reuses it', async () => {
    const bucket = supabase.storage.from('message-photos')
    expect(await messagePhotoUrl('u1/a.jpg')).toBe('https://cdn.test/message-photos/u1/a.jpg?token=test')
    expect(await messagePhotoUrl('u1/a.jpg')).toBe('https://cdn.test/message-photos/u1/a.jpg?token=test')
    expect(bucket.createSignedUrl).toHaveBeenCalledTimes(1)
    bucket.createSignedUrl.mockResolvedValueOnce({ data: null, error: { message: 'no' } })
    expect(await messagePhotoUrl('u1/b.jpg')).toBe('')
  })
})

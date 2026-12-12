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
} from './messages'

vi.mock('./supabase')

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
    expect(await loadThread('b1')).toEqual({ thread })
    expect(supabase.rpc).toHaveBeenCalledWith('booking_thread', { p_booking_id: 'b1' })
    supabase.rpc.mockResolvedValueOnce({ data: { error: 'not_found' }, error: null })
    expect(await loadThread('b1')).toEqual({ error: "This conversation isn't available.", missing: true })
    supabase.rpc.mockResolvedValueOnce({ data: { error: 'not_signed_in' }, error: null })
    expect((await loadThread('b1')).error).toBe('Log in to see messages.')
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
    expect((await loadThread('b1')).error).toMatch(/connection/)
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
    expect(await sendMessage('b1', 'hi')).toEqual({ message: { id: 'm1' } })
    expect(supabase.functions.invoke).toHaveBeenLastCalledWith('booking-messages', {
      body: { action: 'send', booking_id: 'b1', body: 'hi' },
      headers: { Authorization: 'Bearer tok' },
    })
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
    expect(await sendMessage('b1', 'hi')).toEqual({ error: 'This conversation has closed.', code: 'closed' })
    expect(await messageSession('s1', 'hi')).toEqual({ error: 'This conversation has closed.', code: 'closed' })
    expect(await reportMessage('m1')).toEqual({ error: 'This conversation has closed.' })
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Bad' }, error: null })
    expect(await sendMessage('b1', 'hi')).toEqual({ error: 'Bad', code: null })
  })
})

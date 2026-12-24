import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import MessageThreadPage from './MessageThreadPage'
import { supabase } from '../lib/supabase'
import { MESSAGES_READ_EVENT } from '../lib/messages'
import { renderWithRouter } from '../test/render'

vi.mock('../lib/supabase')
vi.mock('../lib/reviewPhotos', () => ({
  IMAGE_ACCEPT: 'image/*',
  compressReviewPhoto: vi.fn(async (file) => {
    if (file.name === 'bad.jpg') throw new Error('Could not read that photo.')
    return new Blob(['x'], { type: 'image/jpeg' })
  }),
}))

const NOW = new Date('2026-12-19T02:00:00Z') // Sat 10 am in Singapore

function makeThread(overrides = {}) {
  return {
    me: 'ben',
    role: 'booker',
    status: 'open',
    booking: {
      id: 'b1',
      status: 'confirmed',
      session_id: 's1',
      starts_at: '2026-12-19T06:00:00Z',
      duration_mins: 90,
      listing_title: 'Pottery',
    },
    people: [
      { id: 'hana', role: 'host', name: 'Hana' },
      { id: 'ben', role: 'booker', name: 'Ben' },
    ],
    messages: [
      { id: 'm1', sender_id: 'hana', body: 'See you at 2!', created_at: '2026-12-18T10:00:00Z', broadcast: true, reported: false },
      { id: 'm2', sender_id: 'ben', body: 'Great, thanks', created_at: '2026-12-18T10:05:00Z', broadcast: false, reported: false },
    ],
    ...overrides,
  }
}

function givenThread(thread) {
  supabase.rpc.mockImplementation(async (name) =>
    name === 'booking_thread' ? { data: thread, error: null } : { data: null, error: null },
  )
}

function renderPage(route = '/messages/b1') {
  return renderWithRouter(
    <Routes>
      <Route path="/messages/ask/:inquiryId" element={<MessageThreadPage kind="inquiry" />} />
      <Route path="/messages/:bookingId" element={<MessageThreadPage />} />
      <Route path="*" element={<p>elsewhere</p>} />
    </Routes>,
    { route, outlivesNavigation: true },
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } }, error: null })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('MessageThreadPage', () => {
  it('shows the conversation, who it is with, and marks it read', async () => {
    const read = vi.fn()
    window.addEventListener(MESSAGES_READ_EVENT, read)
    givenThread(makeThread())
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Hana' })).toBeInTheDocument()
    expect(screen.getByText('Pottery · Sat, 19 Dec, 2:00 pm')).toBeInTheDocument()
    expect(screen.getByText('See you at 2!')).toBeInTheDocument()
    expect(screen.getByText('Host')).toBeInTheDocument()
    expect(screen.getByText(/Sent to everyone on this session/)).toBeInTheDocument()
    expect(screen.getByText('You')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/bookings/b1')
    expect(supabase.rpc).toHaveBeenCalledWith('booking_thread', { p_booking_id: 'b1' })
    expect(read).toHaveBeenCalled()
    window.removeEventListener(MESSAGES_READ_EVENT, read)
  })

  it('sends a message and adds it to the list', async () => {
    givenThread(makeThread())
    supabase.functions.invoke.mockResolvedValue({
      data: { message: { id: 'm3', sender_id: 'ben', body: 'On my way', created_at: NOW.toISOString() } },
      error: null,
    })
    const { user } = renderPage()

    const box = await screen.findByLabelText('Message')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await user.type(box, 'On my way')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    expect(await screen.findByText('On my way')).toBeInTheDocument()
    expect(box).toHaveValue('')
    expect(supabase.functions.invoke).toHaveBeenCalledWith('booking-messages', {
      body: { action: 'send', booking_id: 'b1', body: 'On my way', image_path: null },
      headers: { Authorization: 'Bearer tok' },
    })
  })

  it('sends with Ctrl+Enter, offers day-of quick lines, and notes shared numbers', async () => {
    givenThread(makeThread())
    supabase.functions.invoke.mockResolvedValue({
      data: { message: { id: 'm4', sender_id: 'ben', body: "I'm here!", created_at: NOW.toISOString() } },
      error: null,
    })
    const { user } = renderPage()

    const box = await screen.findByLabelText('Message')
    await user.type(box, 'call 9123 4567')
    expect(screen.getByText(/keep bookings and payments on TryKai/)).toBeInTheDocument()
    await user.clear(box)

    await user.click(screen.getByRole('button', { name: "I'm here!" }))
    expect(await screen.findByText("I'm here!", { selector: '.thread-msg__body' })).toBeInTheDocument()

    supabase.functions.invoke.mockResolvedValue({
      data: { message: { id: 'm5', sender_id: 'ben', body: 'quick', created_at: NOW.toISOString() } },
      error: null,
    })
    await user.type(box, 'quick{Control>}{Enter}{/Control}')
    expect(await screen.findByText('quick', { selector: '.thread-msg__body' })).toBeInTheDocument()
  })

  it('counts down near the limit and shows send errors', async () => {
    givenThread(makeThread())
    supabase.functions.invoke.mockResolvedValue({
      data: { error: 'This conversation has closed.', code: 'closed' },
      error: { message: 'non-2xx' },
    })
    const { user } = renderPage()

    const box = await screen.findByLabelText('Message')
    await user.click(box)
    await user.paste('a'.repeat(1001))
    expect(screen.getByText('-1 characters left')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await user.clear(box)
    await user.type(box, 'hello')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('This conversation has closed.')).toBeInTheDocument()
  })

  it('reports someone else’s message', async () => {
    givenThread(makeThread())
    supabase.functions.invoke.mockResolvedValueOnce({ data: { error: 'Try later' }, error: null })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Report' }))
    await user.type(screen.getByLabelText(/Report this message/), 'rude')
    await user.click(screen.getByRole('button', { name: 'Send report' }))
    expect(await screen.findByText('Try later')).toBeInTheDocument()

    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null })
    await user.click(screen.getByRole('button', { name: 'Send report' }))
    expect(await screen.findByText(/team will take a look/)).toBeInTheDocument()
    expect(supabase.functions.invoke).toHaveBeenLastCalledWith('booking-messages', {
      body: { action: 'report', message_id: 'm1', reason: 'rude' },
      headers: { Authorization: 'Bearer tok' },
    })
  })

  it('can back out of a report', async () => {
    givenThread(makeThread())
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Report' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Report' })).toBeInTheDocument()
  })

  it('is read-only once closed, and shows earlier reports', async () => {
    givenThread(
      makeThread({
        status: 'closed',
        booking: { ...makeThread().booking, status: 'cancelled' },
        messages: [{ ...makeThread().messages[0], reported: true }],
      }),
    )
    renderPage()
    expect(await screen.findByText(/booking was cancelled/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
    expect(screen.getByText(/team will take a look/)).toBeInTheDocument()
  })

  it('gives the host a link to the session and no quick lines on other days', async () => {
    vi.setSystemTime(new Date('2026-12-17T02:00:00Z'))
    givenThread(makeThread({ me: 'hana', role: 'host', messages: [] }))
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Ben' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View session' })).toHaveAttribute('href', '/hosting?session=s1')
    expect(screen.getByText(/No messages yet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /late/ })).not.toBeInTheDocument()
  })

  it('lets an admin read without replying', async () => {
    givenThread(
      makeThread({ me: 'admin', role: 'admin', messages: [{ ...makeThread().messages[1], reported: true }] }),
    )
    renderPage()
    expect(await screen.findByText(/reading this as an admin/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Admin bookings' })).toBeInTheDocument()
    expect(screen.getByText('Reported')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Report' })).not.toBeInTheDocument()
  })

  it('explains when a thread is unavailable', async () => {
    supabase.rpc.mockResolvedValue({ data: { error: 'not_found' }, error: null })
    renderPage()
    expect(await screen.findByText("This conversation isn't available.")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Messages' })).toHaveAttribute('href', '/messages')
  })

  it('shows a load error', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'offline' } })
    renderPage()
    expect(await screen.findByText(/Check your connection/)).toBeInTheDocument()
  })

  it('refreshes when the tab comes back', async () => {
    givenThread(makeThread())
    renderPage()
    await screen.findByText('See you at 2!')
    const before = supabase.rpc.mock.calls.length
    givenThread(makeThread({ messages: [...makeThread().messages, { id: 'm9', sender_id: 'hana', body: 'New one', created_at: NOW.toISOString() }] }))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(await screen.findByText('New one')).toBeInTheDocument()
    expect(supabase.rpc.mock.calls.length).toBeGreaterThan(before)
  })

  it('keeps the conversation on screen if a refresh fails', async () => {
    givenThread(makeThread())
    renderPage()
    await screen.findByText('See you at 2!')
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'offline' } })
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(supabase.rpc.mock.calls.length).toBeGreaterThan(1))
    expect(screen.getByText('See you at 2!')).toBeInTheDocument()
  })

  describe('questions before booking and photos', () => {
    function inquiryThread(overrides = {}) {
      return {
        kind: 'inquiry',
        me: 'ash',
        role: 'asker',
        status: 'open',
        inquiry: { id: 'q1', listing_id: 'l1', listing_title: 'Pottery', host_id: 'hana' },
        people: [
          { id: 'hana', role: 'host', name: 'Hana' },
          { id: 'ash', role: 'asker', name: 'Ash' },
        ],
        messages: [
          { id: 'm1', sender_id: 'hana', body: '', image_path: 'hana/kiln.jpg', created_at: '2026-12-18T10:00:00Z' },
        ],
        ...overrides,
      }
    }

    function givenInquiry(thread) {
      supabase.rpc.mockImplementation(async (name) =>
        name === 'inquiry_thread' ? { data: thread, error: null } : { data: null, error: null },
      )
    }

    it('shows a question thread with its photo and blocks contact details', async () => {
      givenInquiry(inquiryThread())
      const { user } = renderPage('/messages/ask/q1')

      expect(await screen.findByRole('heading', { name: 'Hana' })).toBeInTheDocument()
      expect(screen.getByText('Pottery · Question before booking')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'View listing' })).toHaveAttribute('href', '/listings/l1')
      expect(await screen.findByRole('img', { name: 'Photo sent in this conversation' })).toHaveAttribute(
        'src',
        'https://cdn.test/message-photos/hana/kiln.jpg?token=test',
      )
      expect(supabase.rpc).toHaveBeenCalledWith('inquiry_thread', { p_inquiry_id: 'q1' })
      expect(screen.queryByRole('button', { name: "I'm here!" })).not.toBeInTheDocument()

      await user.type(screen.getByLabelText('Message'), 'whatsapp me 9123 4567')
      expect(screen.getByRole('alert')).toHaveTextContent(/once there's a booking/)
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
      await user.keyboard('{Control>}{Enter}{/Control}')
      expect(supabase.functions.invoke).not.toHaveBeenCalled()
    })

    it('has no photo button before booking', async () => {
      givenInquiry(inquiryThread({ messages: [] }))
      renderPage('/messages/ask/q1')
      await screen.findByText(/No messages yet/)
      expect(screen.queryByLabelText('Choose a photo')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Add a photo' })).not.toBeInTheDocument()
    })

    it('labels the automatic welcome, which cannot be reported', async () => {
      givenThread(
        makeThread({
          messages: [
            { id: 'w1', sender_id: 'hana', body: 'Hi Ben!', created_at: '2026-12-18T10:00:00Z', welcome: 'auto' },
          ],
        }),
      )
      renderPage()
      expect(await screen.findByText('Hi Ben!')).toBeInTheDocument()
      expect(screen.getByText(/Automatic welcome/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Report' })).not.toBeInTheDocument()
    })

    it('sends a photo on its own once booked', async () => {
      givenThread(makeThread({ messages: [] }))
      supabase.auth.getSession.mockResolvedValue({
        data: { session: { access_token: 'tok', user: { id: 'ben' } } },
        error: null,
      })
      supabase.functions.invoke.mockResolvedValue({
        data: { message: { id: 'm2', sender_id: 'ben', body: '', image_path: 'ben/x.jpg', created_at: NOW.toISOString() } },
        error: null,
      })
      const { user } = renderPage()

      await screen.findByText(/No messages yet/)
      await user.upload(screen.getByLabelText('Choose a photo'), new File(['x'], 'cup.jpg', { type: 'image/jpeg' }))
      expect(await screen.findByRole('button', { name: 'Remove photo' })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Send' }))

      await waitFor(() =>
        expect(supabase.functions.invoke).toHaveBeenCalledWith('booking-messages', {
          body: { action: 'send', booking_id: 'b1', body: '', image_path: expect.stringMatching(/^ben\/.+\.jpg$/) },
          headers: { Authorization: 'Bearer tok' },
        }),
      )
      expect(await screen.findByRole('button', { name: 'Add a photo' })).toBeInTheDocument()
    })

    it('shows the questions asked before booking above the booking messages', async () => {
      givenThread(
        makeThread({
          kind: 'booking',
          earlier: [
            { id: 'e1', sender_id: 'ben', body: 'Is it OK for beginners?', created_at: '2026-12-10T10:00:00Z', reported: false },
            { id: 'e2', sender_id: 'hana', body: 'Yes, totally!', created_at: '2026-12-10T11:00:00Z', reported: false },
          ],
        }),
      )
      supabase.functions.invoke.mockResolvedValue({ data: { ok: true }, error: null })
      const { user } = renderPage()

      expect(await screen.findByText('Questions before booking')).toBeInTheDocument()
      const order = [...document.querySelectorAll('.thread__list > li')].map((item) =>
        item.classList.contains('thread__divider') ? item.textContent : item.querySelector('.thread-msg__body')?.textContent,
      )
      expect(order).toEqual([
        'Questions before booking',
        'Is it OK for beginners?',
        'Yes, totally!',
        'Booking confirmed',
        'See you at 2!',
        'Great, thanks',
      ])

      // Reporting an earlier message marks it, like any other.
      const earlierReply = screen.getByText('Yes, totally!').closest('li')
      await user.click(within(earlierReply).getByRole('button', { name: 'Report' }))
      await user.click(within(earlierReply).getByRole('button', { name: 'Send report' }))
      expect(await within(earlierReply).findByText('Reported. The TryKai team will take a look.')).toBeInTheDocument()
    })

    it('shows earlier questions instead of "No messages yet" on a new booking', async () => {
      givenThread(
        makeThread({
          kind: 'booking',
          messages: [],
          earlier: [{ id: 'e1', sender_id: 'ben', body: 'Can I bring a friend?', created_at: '2026-12-10T10:00:00Z' }],
        }),
      )
      renderPage()
      expect(await screen.findByText('Can I bring a friend?')).toBeInTheDocument()
      expect(screen.getByText('Booking confirmed')).toBeInTheDocument()
      expect(screen.queryByText(/No messages yet/)).not.toBeInTheDocument()
    })

    it('opens the booking conversation when a question has joined a booking', async () => {
      supabase.rpc.mockImplementation(async (name) =>
        name === 'inquiry_thread'
          ? { data: inquiryThread({ booking_id: 'b1' }), error: null }
          : name === 'booking_thread'
            ? { data: makeThread(), error: null }
            : { data: null, error: null },
      )
      renderPage('/messages/ask/q1')

      expect(await screen.findByText('See you at 2!')).toBeInTheDocument()
      expect(supabase.rpc).toHaveBeenCalledWith('booking_thread', { p_booking_id: 'b1' })
    })

    it('moves to the booking when a question is sent after booking', async () => {
      supabase.rpc.mockImplementation(async (name) =>
        name === 'inquiry_thread'
          ? { data: inquiryThread(), error: null }
          : name === 'booking_thread'
            ? { data: makeThread(), error: null }
            : { data: null, error: null },
      )
      supabase.functions.invoke.mockResolvedValue({
        data: { booking_id: 'b1', message: { id: 'm9', sender_id: 'ash', body: 'See you then', created_at: NOW.toISOString() } },
        error: null,
      })
      const { user } = renderPage('/messages/ask/q1')

      await user.type(await screen.findByLabelText('Message'), 'See you then')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(await screen.findByText('See you at 2!')).toBeInTheDocument()
      expect(supabase.rpc).toHaveBeenCalledWith('booking_thread', { p_booking_id: 'b1' })
    })

    it('closes a question after 30 quiet days and offers to ask again', async () => {
      givenInquiry(inquiryThread({ status: 'closed' }))
      const { unmount } = renderPage('/messages/ask/q1')

      expect(await screen.findByText(/This question closed after 30 days without messages/)).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Ask again' })).toHaveAttribute('href', '/messages/ask?listing=l1')
      expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
      unmount()

      // The host sees it closed, with nothing to ask.
      givenInquiry(inquiryThread({ status: 'closed', me: 'hana', role: 'host' }))
      renderPage('/messages/ask/q1')
      expect(await screen.findByText(/This question closed/)).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: 'Ask again' })).not.toBeInTheDocument()
    })

    it('explains a photo that will not work, and can remove a picked one', async () => {
      givenThread(makeThread())
      supabase.auth.getSession.mockResolvedValue({
        data: { session: { access_token: 'tok', user: { id: 'ben' } } },
        error: null,
      })
      const { user } = renderPage()
      const input = await screen.findByLabelText('Choose a photo')
      await user.upload(input, new File(['x'], 'bad.jpg', { type: 'image/jpeg' }))
      expect(await screen.findByText('Could not read that photo.')).toBeInTheDocument()
      await user.upload(input, new File(['x'], 'ok.jpg', { type: 'image/jpeg' }))
      await user.click(await screen.findByRole('button', { name: 'Remove photo' }))
      expect(screen.getByRole('button', { name: 'Add a photo' })).toBeInTheDocument()
    })
  })
})

import { screen, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BookingDetail from './BookingDetail'
import RequireAuth from '../components/RequireAuth'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'
import { hoursFromNow, makeAuthSession } from '../test/fixtures'
import { formatSessionDay } from '../lib/sessionDate'
import { SHARE_NOTES } from '../lib/share'

vi.mock('../lib/supabase')
vi.mock('../lib/compressImage', () => ({ compressImage: vi.fn(async (file) => file) }))

const USER_ID = 'user-1'
const BOOKING_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
const SESSION_ID = 'session-1'

function formatSessionTime(iso) {
  return new Intl.DateTimeFormat('en-SG', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Singapore',
  }).format(new Date(iso))
}

function detailBooking(overrides = {}) {
  return {
    id: BOOKING_ID,
    status: 'confirmed',
    guest_id: USER_ID,
    guests_count: 2,
    total_amount: 475,
    platform_fee: 285,
    payment_rail: 'paynow',
    created_at: hoursFromNow(-24),
    session_id: SESSION_ID,
    rescheduled_at: null,
    sessions: {
      id: SESSION_ID,
      starts_at: hoursFromNow(72),
      duration_mins: 90,
      listings: {
        id: 'listing-1',
        title: 'Latte art',
        photo_urls: ['https://cdn.test/latte.jpg'],
        whats_provided: ['Apron', 'Coffee beans'],
        what_to_bring: ['Water bottle'],
        duration_mins: 90,
        host_id: 'host-1',
        area: 'Tiong Bahru',
        price_per_person: 2500,
        group_pricing: true,
        users: {
          display_name: 'Mei Ling',
          avatar_url: 'https://cdn.test/mei.jpg',
          bio: 'I teach latte art in a small studio.',
          is_id_verified: true,
        },
      },
    },
    ...overrides,
  }
}

function givenSignedIn(userId = USER_ID) {
  supabase.auth.getSession.mockResolvedValue({
    data: { session: makeAuthSession({ user: { id: userId } }) },
    error: null,
  })
}

function givenBooking(booking) {
  supabase.__on('bookings', 'select', { data: booking, error: null })
}

function givenAddress(address, { arrival = null, phone = null, reviewState = null, hostRating = null } = {}) {
  supabase.rpc.mockImplementation(async (name) => {
    if (name === 'listing_address') return { data: address, error: null }
    if (name === 'listing_arrival_instructions') return { data: arrival, error: null }
    if (name === 'booking_host_contact') return { data: phone, error: null }
    if (name === 'my_review_state') return { data: reviewState, error: null }
    if (name === 'host_rating') return { data: hostRating, error: null }
    return { data: null, error: null }
  })
}

function renderDetail(route = `/bookings/${BOOKING_ID}`) {
  return renderWithRouter(
    <RequireAuth>
      <Routes>
        <Route path="/bookings/:bookingId" element={<BookingDetail />} />
        <Route path="/bookings" element={<p>bookings home</p>} />
        <Route path="/listings/:id" element={<p>listing page</p>} />
        <Route path="/u/:id" element={<p>host profile</p>} />
      </Routes>
    </RequireAuth>,
    { route, path: '*', outlivesNavigation: true },
  )
}

beforeEach(() => {
  supabase.__reset()
  givenSignedIn()
  givenAddress('12 Club Street, Singapore 069410')
  supabase.__on('reviews', 'select', (ctx) =>
    ctx.single ? { data: null, error: null } : { data: [], error: null },
  )
  supabase.__on('sessions', 'select', { data: [], error: null })
})

describe('BookingDetail', () => {
  it('has no Message link to the host while messages are switched off', async () => {
    vi.stubEnv('VITE_MESSAGES_ENABLED', '')
    givenBooking(detailBooking())
    renderDetail()

    expect(await screen.findByRole('link', { name: 'View profile' })).toHaveAttribute('href', '/u/host-1')
    expect(screen.queryByRole('link', { name: /^Message / })).not.toBeInTheDocument()
  })

  it('shows the canvas booking page for an upcoming confirmed booking', async () => {
    const booking = detailBooking()
    const startsAt = booking.sessions.starts_at
    givenBooking(booking)
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Latte art' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Your bookings' })).toHaveAttribute('href', '/bookings')
    expect(screen.getByText('Confirmed')).toHaveClass('booking-pill--confirmed')
    expect(screen.getByText(/In \d+ days/)).toHaveClass('booking-pill--soon')
    expect(screen.getByText(/with Mei Ling · Tiong Bahru · 2 guests/)).toBeInTheDocument()
    expect(screen.getByText(new RegExp(formatSessionTime(startsAt)))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Invite a friend' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Google Maps' })).not.toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith('listing_address', { listing_id: 'listing-1' })
    expect(supabase.rpc).toHaveBeenCalledWith('listing_arrival_instructions', { listing_id: 'listing-1' })
    expect(supabase.rpc).toHaveBeenCalledWith('booking_host_contact', { p_booking_id: BOOKING_ID })
    expect(screen.getByText(/12 Club Street, Singapore 069410/)).toBeInTheDocument()
    expect(screen.getByText('Only guests see the exact address.')).toBeInTheDocument()
    expect(screen.getByText('Apron')).toBeInTheDocument()
    expect(screen.getByText('Water bottle')).toBeInTheDocument()
    expect(screen.getByText('Your host, Mei Ling')).toBeInTheDocument()
    expect(screen.getByText('ID verified')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View profile' })).toHaveAttribute('href', '/u/host-1')
    expect(screen.getByRole('link', { name: 'Message Mei Ling' })).toHaveAttribute('href', `/messages/${BOOKING_ID}`)
    expect(screen.getByText('Total paid')).toBeInTheDocument()
    expect(screen.getByText(/Paid with PayNow/)).toBeInTheDocument()
    expect(screen.getByText(/Ref A1B2C3D4/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Manage booking/ })).toBeInTheDocument()
    expect(screen.getByText('Move to another date, or cancel')).toBeInTheDocument()
    expect(screen.getByText(/Need help with this booking/)).toBeInTheDocument()
    expect(
      screen
        .getAllByRole('link', { name: 'Email hello@trykai.sg' })
        .some((link) => link.getAttribute('href')?.includes('Help%20with%20booking%20A1B2C3D4')),
    ).toBe(true)
    expect(screen.queryByText(/Something not right/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Full refund if you cancel/)).not.toBeInTheDocument()
    expect(supabase.__lastCall('bookings', 'select').chain[0].args[0]).not.toMatch(/full_name/)
  })

  it('lists the add-ons the guest bought and the extras note', async () => {
    givenBooking(detailBooking())
    supabase.__on('booking_addons', 'select', {
      data: [
        {
          booking_id: BOOKING_ID,
          name: 'Premium blooms',
          quantity: 1,
          unit: 'person',
          unit_guest_cents: 1700,
        },
      ],
      error: null,
    })
    renderDetail()
    expect(await screen.findByText(/Premium blooms × 1/)).toBeInTheDocument()
    expect(screen.getByText(/Mei Ling is preparing your extras/)).toBeInTheDocument()
  })

  it('opens the manage sheet, quotes the refund, and calls cancel-booking', async () => {
    givenBooking(detailBooking())
    supabase.functions.invoke.mockResolvedValue({ data: { ok: true, refund_amount: 190 }, error: null })
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: /Manage booking/ }))
    expect(screen.getByRole('heading', { name: "Can't make it?" })).toBeInTheDocument()
    expect(screen.getByText(/If you cancel now:/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel booking' }))
    expect(screen.getByText(/The booking fee isn't refunded/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Confirm cancellation' }))
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('cancel-booking', {
      body: { booking_id: BOOKING_ID },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })

  it('moves the booking to another date from the sheet', async () => {
    const next = {
      id: 'session-2',
      starts_at: hoursFromNow(120),
      duration_mins: 90,
      spots_remaining: 3,
      status: 'open',
    }
    givenBooking(detailBooking())
    supabase.__on('sessions', 'select', { data: [next], error: null })
    supabase.functions.invoke.mockResolvedValue({ data: { ok: true, session_id: next.id }, error: null })
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: /Manage booking/ }))
    await user.click(await screen.findByRole('button', { name: new RegExp(formatSessionDay(next.starts_at)) }))
    expect(screen.getByText(/You can only move a booking once/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Move booking' }))
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('reschedule-booking', {
      body: { booking_id: BOOKING_ID, session_id: 'session-2' },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })

  it('says why moving is closed after a first move', async () => {
    givenBooking(detailBooking({ rescheduled_at: hoursFromNow(-2) }))
    const { user } = renderDetail()
    await user.click(await screen.findByRole('button', { name: /Manage booking/ }))
    expect(screen.getByText("You've already moved this booking once")).toBeInTheDocument()
  })

  it('opens Add to calendar and Get directions menus without duplicate maps links', async () => {
    givenBooking(detailBooking())
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Add to calendar' }))
    expect(screen.getByRole('menuitem', { name: 'Google Calendar' })).toHaveAttribute(
      'href',
      expect.stringContaining('calendar.google.com'),
    )
    expect(screen.getByRole('menuitem', { name: 'Apple Calendar' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Get directions' }))
    expect(screen.getAllByRole('menuitem', { name: 'Google Maps' })).toHaveLength(1)
    expect(screen.getAllByRole('menuitem', { name: 'Apple Maps' })).toHaveLength(1)
    expect(screen.queryByRole('link', { name: 'Google Maps' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Apple Maps' })).not.toBeInTheDocument()
    await user.click(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('downloads an Apple calendar file from the browser', async () => {
    givenBooking(detailBooking())
    const clicks = []
    const createObjectURL = vi.fn(() => 'blob:ics')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const realCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const node = realCreate(tag)
      if (tag === 'a') {
        node.click = () => clicks.push(node.download)
      }
      return node
    })
    const { user } = renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Add to calendar' }))
    await user.click(screen.getByRole('menuitem', { name: 'Apple Calendar' }))
    expect(clicks).toEqual(['trykai-booking.ics'])
    expect(createObjectURL).toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('copies the listing link when the share sheet is missing', async () => {
    givenBooking(detailBooking())
    const { user } = renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Invite a friend' }))
    expect(await screen.findByText(SHARE_NOTES.copied)).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toMatch(/\/listings\/listing-1$/)
  })

  it('keeps the packing list when storage is blocked', async () => {
    givenBooking(detailBooking())
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked')
      },
      setItem() {
        throw new Error('blocked')
      },
    })
    const { user } = renderDetail()
    const box = await screen.findByRole('checkbox', { name: 'Water bottle' })
    expect(box).not.toBeChecked()
    await user.click(box)
    expect(box).toBeChecked()
  })

  it('keeps When before Where on the day of the session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-31T04:00:00.000Z'))
    givenBooking(
      detailBooking({
        sessions: {
          ...detailBooking().sessions,
          starts_at: '2026-10-31T08:00:00.000Z',
        },
      }),
    )
    renderDetail()
    expect(await screen.findByText(/Today · starts in/)).toBeInTheDocument()
    const when = screen.getByRole('heading', { name: 'When' })
    const where = screen.getByRole('heading', { name: 'Where' })
    const bring = screen.getByRole('heading', { name: 'Before you go' })
    expect(when.compareDocumentPosition(where) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(where.compareDocumentPosition(bring) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('button', { name: /Manage booking/ })).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('shows How to find it and day-of Call and WhatsApp when the RPCs return them', async () => {
    givenAddress('12 Club Street, Singapore 069410', {
      arrival: 'Lift B to #04-56, ring the bell',
      phone: '+6591234567',
    })
    givenBooking(detailBooking())
    renderDetail()

    expect(await screen.findByText('How to find it')).toBeInTheDocument()
    expect(screen.getByText('Lift B to #04-56, ring the bell')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Call' })).toHaveAttribute('href', 'tel:+6591234567')
    expect(screen.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute(
      'href',
      'https://wa.me/6591234567',
    )
  })

  it('hides Call and WhatsApp when the contact RPC returns nothing', async () => {
    givenBooking(detailBooking())
    renderDetail()
    await screen.findByRole('heading', { name: 'Where' })
    expect(screen.queryByRole('link', { name: 'Call' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'WhatsApp' })).not.toBeInTheDocument()
  })

  it('shows Call and WhatsApp only once on the day of the session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-31T04:00:00.000Z'))
    givenAddress('12 Club Street, Singapore 069410', { phone: '+6591234567' })
    givenBooking(
      detailBooking({
        sessions: {
          ...detailBooking().sessions,
          starts_at: '2026-10-31T08:00:00.000Z',
        },
      }),
    )
    renderDetail()
    expect(await screen.findByText(/Today · starts in/)).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Call' })).toHaveLength(1)
    expect(screen.getAllByRole('link', { name: 'WhatsApp' })).toHaveLength(1)
    vi.useRealTimers()
  })

  it('scrolls to the review when opened from Leave a review', async () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    try {
      givenBooking(
        detailBooking({
          sessions: { ...detailBooking().sessions, starts_at: hoursFromNow(-5) },
        }),
      )
      renderDetail(`/bookings/${BOOKING_ID}#review`)
      const heading = await screen.findByRole('heading', { name: 'How was it with Mei Ling?' })
      expect(heading.closest('section')).toHaveAttribute('id', 'review')
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
      expect(scrollIntoView.mock.instances[0]).toBe(heading.closest('section'))
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('fills in the star tapped in the review email, and ignores a made-up one', async () => {
    const past = () =>
      givenBooking(detailBooking({ sessions: { ...detailBooking().sessions, starts_at: hoursFromNow(-5) } }))
    past()
    const { unmount } = renderDetail(`/bookings/${BOOKING_ID}?rating=4#review`)
    expect(await screen.findByRole('button', { name: '4 stars' })).toHaveTextContent('★')
    expect(screen.getByRole('button', { name: '5 stars' })).toHaveTextContent('☆')
    unmount()
    past()
    renderDetail(`/bookings/${BOOKING_ID}?rating=9#review`)
    expect(await screen.findByRole('button', { name: '1 star' })).toHaveTextContent('☆')
  })

  it('does not scroll without the review anchor', async () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    try {
      givenBooking(
        detailBooking({
          sessions: { ...detailBooking().sessions, starts_at: hoursFromNow(-5) },
        }),
      )
      renderDetail()
      await screen.findByRole('heading', { name: 'How was it with Mei Ling?' })
      expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('asks for a review after the session and keeps buttons short', async () => {
    givenBooking(
      detailBooking({
        sessions: {
          ...detailBooking().sessions,
          starts_at: hoursFromNow(-5),
        },
      }),
    )
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'How was it with Mei Ling?' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Post review' })).toBeInTheDocument()
    expect(screen.getByLabelText('Add photos')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Add up to 3 photos of what you made. Only photos you took, and ask before including anyone else.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See dates' })).toHaveAttribute('href', '/listings/listing-1')
    expect(screen.queryByRole('link', { name: 'Go again' })).not.toBeInTheDocument()
    // One report entry point only: the help line, not a second one in this card.
    expect(screen.getAllByRole('button', { name: 'Report it within 3 days' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /Find another time with/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Manage booking/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Something wrong with this booking/)).toBeInTheDocument()
    expect(screen.getByText('Anything TryKai should know?')).toBeInTheDocument()
  })

  it('thanks the guest while the review is waiting to go live', async () => {
    givenAddress('12 Club Street, Singapore 069410', {
      reviewState: [
        {
          can_review: false,
          i_reviewed: true,
          my_review_public: false,
          other_side_reviewed: false,
          reveal_after: hoursFromNow(72),
          deadline: hoursFromNow(72),
        },
      ],
    })
    givenBooking(
      detailBooking({
        sessions: {
          ...detailBooking().sessions,
          starts_at: hoursFromNow(-5),
        },
      }),
    )
    renderDetail()
    expect(
      await screen.findByText(
        /Thanks for your review. You can change it until it goes live: when Mei Ling reviews you too/,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Post review' })).not.toBeInTheDocument()
  })

  it('shows the hidden review with Edit, and saves the edit in place', async () => {
    const revealAfter = hoursFromNow(72)
    givenAddress('12 Club Street, Singapore 069410', {
      reviewState: [
        {
          can_review: false,
          i_reviewed: true,
          my_review_public: false,
          other_side_reviewed: false,
          reveal_after: revealAfter,
          deadline: revealAfter,
        },
      ],
    })
    const rpc = supabase.rpc.getMockImplementation()
    supabase.rpc.mockImplementation(async (name, args) =>
      name === 'edit_review' ? { data: { review_id: 'r-mine', revealed: false }, error: null } : rpc(name, args),
    )
    supabase.__on('reviews', 'select', (ctx) =>
      ctx.single
        ? { data: null, error: null }
        : {
            data: [
              {
                id: 'r-mine',
                booking_id: BOOKING_ID,
                role: 'guest',
                rating: 4,
                comment: 'Loved the pour',
                photo_paths: [],
                reveal_after: revealAfter,
                revealed_at: null,
              },
            ],
            error: null,
          },
    )
    givenBooking(
      detailBooking({
        sessions: {
          ...detailBooking().sessions,
          starts_at: hoursFromNow(-5),
        },
      }),
    )
    const { user } = renderDetail()
    expect(await screen.findByText('Loved the pour')).toBeInTheDocument()
    expect(screen.getByLabelText('4 out of 5 stars')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit review' }))
    expect(screen.getByLabelText('Comment')).toHaveValue('Loved the pour')
    await user.clear(screen.getByLabelText('Comment'))
    await user.type(screen.getByLabelText('Comment'), 'Loved the pour, will go again')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Loved the pour, will go again')).toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith(
      'edit_review',
      expect.objectContaining({ p_review_id: 'r-mine', p_comment: 'Loved the pour, will go again' }),
    )
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
  })

  it('shows the refund on a cancelled booking', async () => {
    givenBooking(
      detailBooking({
        status: 'cancelled',
        refund_amount: 190,
        stripe_refund_id: 're_1',
      }),
    )
    renderDetail()
    expect(await screen.findByText('$1.90 on its way back')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Find another time' })).toHaveAttribute(
      'href',
      '/listings/listing-1',
    )
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).not.toBeInTheDocument()
  })

  it('sends anyone who is not the guest back to bookings', async () => {
    givenBooking(detailBooking({ guest_id: 'someone-else' }))
    const { currentPath } = renderDetail()
    await waitFor(() => expect(currentPath()).toBe('/bookings'))
  })

  it('sends a missing booking back to bookings', async () => {
    givenBooking(null)
    const { currentPath } = renderDetail()
    await waitFor(() => expect(currentPath()).toBe('/bookings'))
  })
})

describe('Report a problem', () => {
  const ended = (hoursAgo) => ({
    ...detailBooking().sessions,
    starts_at: hoursFromNow(-hoursAgo - 1.5),
    duration_mins: 90,
  })
  const text = 'The host arrived forty minutes late and cut the session short.'

  it('lets the guest report within 3 days after the session ends', async () => {
    givenBooking(detailBooking({ sessions: ended(1) }))
    supabase.functions.invoke.mockResolvedValue({
      data: { ok: true, created_at: hoursFromNow(0), photos_failed: 0 },
      error: null,
    })
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Report it within 3 days' }))
    expect(screen.getByText(/Reports close .+, 3 days after the session ends\./)).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), text)
    const photo = new File(['x'], 'late.jpg', { type: 'image/jpeg' })
    await user.upload(screen.getByLabelText(/Photos \(optional\)/), photo)
    await user.click(screen.getByRole('button', { name: 'Send report' }))

    await waitFor(() => expect(screen.getByText(/You reported a problem on/)).toBeInTheDocument())
    const [name, options] = supabase.functions.invoke.mock.calls[0]
    expect(name).toBe('report-booking-problem')
    expect(options.headers).toEqual({ Authorization: 'Bearer test-access-token' })
    expect(options.body.get('booking_id')).toBe(BOOKING_ID)
    expect(options.body.get('description')).toBe(text)
    expect(options.body.getAll('photos')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Report it within 3 days' })).not.toBeInTheDocument()
  })

  it('checks the description before sending', async () => {
    givenBooking(detailBooking({ sessions: ended(1) }))
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Report it within 3 days' }))
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), 'Too short')
    await user.click(screen.getByRole('button', { name: 'Send report' }))

    expect(screen.getByText('Please tell us what happened in at least 20 characters.')).toBeInTheDocument()
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('refuses more than 3 photos before compressing', async () => {
    givenBooking(detailBooking({ sessions: ended(1) }))
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Report it within 3 days' }))
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), text)
    const photos = [1, 2, 3, 4].map((n) => new File(['x'], `${n}.jpg`, { type: 'image/jpeg' }))
    await user.upload(screen.getByLabelText(/Photos \(optional\)/), photos)
    await user.click(screen.getByRole('button', { name: 'Send report' }))

    expect(screen.getByText('Add up to 3 photos.')).toBeInTheDocument()
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('shows the server refusal and lets the guest back out', async () => {
    givenBooking(detailBooking({ sessions: ended(1) }))
    supabase.functions.invoke.mockResolvedValue({
      data: { error: "You've already reported this booking. Reply to our email to add anything." },
      error: null,
    })
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Report it within 3 days' }))
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), text)
    await user.click(screen.getByRole('button', { name: 'Send report' }))

    expect(await screen.findByText(/already reported this booking/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Never mind' }))
    expect(screen.getByRole('button', { name: 'Report it within 3 days' })).toBeInTheDocument()
  })

  it('asks for missing photos when some did not upload', async () => {
    givenBooking(detailBooking({ sessions: ended(1) }))
    supabase.functions.invoke.mockResolvedValue({
      data: { ok: true, photos_failed: 1 },
      error: null,
    })
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Report it within 3 days' }))
    await user.type(screen.getByRole('textbox', { name: 'What happened?' }), text)
    await user.click(screen.getByRole('button', { name: 'Send report' }))

    expect(
      await screen.findByText("Some photos didn't upload. Reply to our email with them."),
    ).toBeInTheDocument()
  })

  it('shows an earlier report instead of the button', async () => {
    givenBooking(detailBooking({ sessions: ended(1) }))
    supabase.__on('booking_complaints', 'select', {
      data: { created_at: hoursFromNow(-0.5) },
      error: null,
    })
    renderDetail()

    expect((await screen.findAllByText(/You reported a problem on/)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Report it within 3 days' })).not.toBeInTheDocument()
    expect(supabase.__lastCall('booking_complaints', 'select').chain[0].args[0]).toBe('created_at')
  })

  it('closes 3 days after the session ends but keeps the safety email', async () => {
    givenBooking(detailBooking({ sessions: ended(73) }))
    renderDetail()

    const mails = await screen.findAllByRole('link', { name: 'Email hello@trykai.sg' })
    expect(mails.some((link) => link.getAttribute('href')?.includes('Safety%20report'))).toBe(true)
    expect(mails.some((link) => link.getAttribute('href')?.includes('Help%20with%20booking'))).toBe(true)
    expect(screen.queryByRole('button', { name: 'Report it within 3 days' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Report a problem' })).not.toBeInTheDocument()
  })

  it('is not offered before the session starts', async () => {
    givenBooking(detailBooking())
    renderDetail()
    const mails = await screen.findAllByRole('link', { name: 'Email hello@trykai.sg' })
    expect(mails.some((link) => link.getAttribute('href')?.includes('Help%20with%20booking'))).toBe(true)
    expect(mails.some((link) => link.getAttribute('href')?.includes('Safety%20report'))).toBe(true)
    expect(screen.queryByRole('button', { name: 'Report a problem' })).not.toBeInTheDocument()
  })

  it('shows nothing on a cancelled booking', async () => {
    givenBooking(detailBooking({ status: 'cancelled', refund_amount: 190, sessions: ended(1) }))
    renderDetail()
    expect(await screen.findByText(/on its way back/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Email hello@trykai.sg' })).not.toBeInTheDocument()
    expect(supabase.__calls('booking_complaints', 'select')).toHaveLength(0)
  })
})

describe('BookingDetail · who is coming', () => {
  function companionView(overrides = {}) {
    const { total_amount, platform_fee, payment_rail, ...rest } = detailBooking()
    void total_amount
    void platform_fee
    void payment_rail
    return {
      ...rest,
      guest_id: undefined,
      is_companion: true,
      booker_display_name: 'Kai',
      ...overrides,
    }
  }

  function givenRpc(handlers) {
    supabase.rpc.mockImplementation(async (name, args) => {
      if (name in handlers) return handlers[name](args)
      if (name === 'listing_address') return { data: '12 Club Street, Singapore 069410', error: null }
      return { data: null, error: null }
    })
  }

  it('shows a friend a read-only booking with no prices or manage options', async () => {
    givenBooking(null)
    givenRpc({ companion_booking: () => ({ data: companionView(), error: null }) })
    renderDetail()

    expect(await screen.findByText('Booked by Kai')).toBeInTheDocument()
    expect(screen.getByText('12 Club Street, Singapore 069410')).toBeInTheDocument()
    expect(screen.getByText('Need to change something? Ask Kai, who booked it.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave this booking' })).toBeInTheDocument()
    expect(screen.queryByText('Total paid')).not.toBeInTheDocument()
    expect(screen.queryByText('Manage booking')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: "Who's coming" })).not.toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('my_review_state', expect.anything())
  })

  it('lets a friend leave before the session', async () => {
    const assign = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } })
    try {
      givenBooking(null)
      givenRpc({
        companion_booking: () => ({ data: companionView(), error: null }),
        leave_booking_seat: () => ({ data: null, error: null }),
      })
      const { user } = renderDetail()

      await user.click(await screen.findByRole('button', { name: 'Leave this booking' }))

      await waitFor(() => expect(assign).toHaveBeenCalledWith('/bookings'))
      expect(supabase.rpc).toHaveBeenCalledWith('leave_booking_seat', { p_booking_id: BOOKING_ID })
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('shows an error when leaving fails', async () => {
    givenBooking(null)
    givenRpc({
      companion_booking: () => ({ data: companionView(), error: null }),
      leave_booking_seat: () => ({ data: null, error: { message: 'started' } }),
    })
    const { user } = renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Leave this booking' }))

    expect(await screen.findByText("Couldn't leave this booking. Try again.")).toBeInTheDocument()
  })

  it('tells a friend when the booker cancelled', async () => {
    givenBooking(null)
    givenRpc({ companion_booking: () => ({ data: companionView({ status: 'cancelled' }), error: null }) })
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Kai cancelled this booking' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Leave this booking' })).not.toBeInTheDocument()
  })

  it('sends someone who is neither the guest nor a friend back to bookings', async () => {
    givenBooking(null)
    givenRpc({ companion_booking: () => ({ data: null, error: null }) })
    renderDetail()

    expect(await screen.findByText('bookings home')).toBeInTheDocument()
  })

  it("shows the booker who's coming on a group booking", async () => {
    givenBooking(detailBooking({ guests_count: 3 }))
    givenRpc({
      booking_companions: () => ({
        data: [{ user_id: 'friend-1', display_name: 'Sam', avatar_url: null }],
        error: null,
      }),
    })
    renderDetail()

    expect(await screen.findByRole('heading', { name: "Who's coming" })).toBeInTheDocument()
    expect(screen.getByText('2 of 3 seats')).toBeInTheDocument()
    expect(screen.getByText('Sam')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send your friends their seat' })).toBeInTheDocument()
  })

  it('has no Who is coming card on a booking for one', async () => {
    givenBooking(detailBooking({ guests_count: 1 }))
    givenRpc({})
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'When' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: "Who's coming" })).not.toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('booking_companions', expect.anything())
  })
})

describe('BookingDetail · consistent cards', () => {
  it('titles Where like every other card', async () => {
    givenBooking(detailBooking())
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'Where', level: 2 })).toHaveClass('booking-card__title')
    expect(screen.getByRole('heading', { name: 'When', level: 2 })).toHaveClass('booking-card__title')
  })

  it('offers Add to calendar and the packing list only before the session', async () => {
    givenBooking(detailBooking())
    renderDetail()
    expect(await screen.findByRole('button', { name: 'Add to calendar' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Before you go' })).toBeInTheDocument()
  })

  it('drops When, Where and the packing list after the session', async () => {
    givenAddress('12 Club Street, Singapore 069410', {
      arrival: 'Lift B to #04-56, ring the bell',
      phone: '+6591234567',
    })
    givenBooking(detailBooking({ sessions: { ...detailBooking().sessions, starts_at: hoursFromNow(-5) } }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'How was it with Mei Ling?' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'When' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invite a friend' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Where' })).not.toBeInTheDocument()
    expect(screen.queryByText('12 Club Street, Singapore 069410')).not.toBeInTheDocument()
    expect(screen.queryByText('Lift B to #04-56, ring the bell')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Call' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Before you go' })).not.toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('listing_address', expect.anything())
    expect(supabase.rpc).not.toHaveBeenCalledWith('booking_host_contact', expect.anything())
  })

  it('drops Add to calendar and the packing list on a cancelled booking', async () => {
    givenBooking(detailBooking({ status: 'cancelled', refund_amount: 200, stripe_refund_id: 're_1' }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'When' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Before you go' })).not.toBeInTheDocument()
  })
})

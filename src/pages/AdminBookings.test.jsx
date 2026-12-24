import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import AdminBookings from './AdminBookings'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'
import { makeAuthSession } from '../test/fixtures'

vi.mock('../lib/supabase')

function makeBooking(overrides = {}) {
  return {
    id: 'booking-1',
    reference: 'BOOKING1',
    status: 'confirmed',
    booked_at: '2026-11-24T02:00:00.000Z',
    cancelled_at: null,
    cancelled_by: null,
    guests_count: 2,
    paid_cents: 6800,
    fee_cents: 800,
    refund_cents: 0,
    payment_rail: 'card',
    guest: { name: 'Mei', email: 'mei@example.com' },
    friends: ['Jun'],
    listing: { id: 'listing-1', title: 'Bead charms' },
    host: { name: 'Malene' },
    session: { starts_at: '2026-11-29T06:00:00.000Z', duration_mins: 120 },
    ...overrides,
  }
}

function givenBookings(result) {
  supabase.functions.invoke.mockImplementation(async (name, options) => {
    if (name === 'admin-bookings' && options?.body?.action === 'list') return { data: result, error: null }
    return { data: null, error: null }
  })
}

function renderPage() {
  return renderWithRouter(<AdminBookings />, { route: '/admin/bookings', path: '/admin/bookings' })
}

beforeEach(() => {
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({
    data: { session: makeAuthSession({ user: { id: 'admin-1' } }) },
    error: null,
  })
})

describe('AdminBookings', () => {
  it('shows who booked which class, when, with whom', async () => {
    const booking = makeBooking()
    givenBookings({ upcoming: [booking], recent: [booking] })
    renderPage()

    expect(await screen.findByText('Bead charms')).toBeInTheDocument()
    const card = screen.getByText('Bead charms').closest('article')
    expect(within(card).getByText('Mei')).toBeInTheDocument()
    expect(within(card).getByText(/mei@example\.com · 2 guests \(with Jun\)/)).toBeInTheDocument()
    expect(within(card).getByText(/Sun, 29 Nov.*2 hr · with Malene/)).toBeInTheDocument()
    expect(within(card).getByText(/Confirmed · Paid S\$68/)).toBeInTheDocument()
    expect(screen.getByText(/1 upcoming booking, 2 guests/)).toBeInTheDocument()
  })

  it('switches to latest bookings, including cancellations', async () => {
    const cancelled = makeBooking({
      id: 'booking-2',
      status: 'cancelled',
      cancelled_by: 'guest',
      refund_cents: 6000,
      listing: { id: 'listing-2', title: 'Latte art' },
    })
    givenBookings({ upcoming: [], recent: [cancelled] })
    renderPage()

    expect(await screen.findByText('No upcoming bookings yet.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Latest bookings' }))
    const card = screen.getByText('Latte art').closest('article')
    expect(within(card).getByText(/Cancelled by guest, refunded S\$60/)).toBeInTheDocument()
  })

  it('shows the error when the function refuses', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Not authorised' }, error: null })
    renderPage()
    expect(await screen.findByText('Not authorised')).toBeInTheDocument()
  })

  describe('Guests', () => {
    const mei = {
      id: 'guest-1',
      name: 'Mei',
      email: 'mei@example.com',
      label: 'likely_organic',
      needs_tag: true,
      relation: null,
      relation_is_auto: false,
      heard_from: null,
      link: 'instagram',
      link_is_ours: false,
      bookings: 2,
      seats: 1,
      first_booked_at: '2026-12-10T02:00:00.000Z',
      first_listing: 'Latte art',
    }
    const calls = []

    function givenGuests(replies) {
      calls.length = 0
      supabase.functions.invoke.mockImplementation(async (_name, { body }) => {
        calls.push(body)
        if (body.action === 'list') return { data: { upcoming: [], recent: [] }, error: null }
        return { data: replies.shift(), error: null }
      })
    }

    async function openGuests() {
      renderPage()
      fireEvent.click(screen.getByRole('button', { name: 'Guests' }))
    }

    it('shows how each guest came and tags them in one tap', async () => {
      givenGuests([
        { guests: [mei], organic_bookings: 0, to_tag: 1 },
        {
          guests: [{ ...mei, label: 'organic', needs_tag: false, relation: 'stranger' }],
          organic_bookings: 1,
          to_tag: 0,
        },
        { guests: [mei], organic_bookings: 0, to_tag: 1 },
      ])
      await openGuests()

      expect(await screen.findByText('Likely organic')).toBeInTheDocument()
      expect(screen.getByText('0 organic bookings')).toBeInTheDocument()
      expect(screen.getByText(/1 guest to tag/)).toBeInTheDocument()
      expect(screen.getByText("Came from Instagram (could be a host's link)")).toBeInTheDocument()
      expect(screen.getByText("2 bookings · 1 seat on a friend's booking · first: Latte art")).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: "Don't know them" }))
      expect(await screen.findByText('1 organic booking')).toBeInTheDocument()
      expect(screen.getByText(/Everyone is tagged/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: "Don't know them" })).toHaveAttribute('aria-pressed', 'true')
      expect(calls).toContainEqual({ action: 'tag', user_id: 'guest-1', relation: 'stranger' })

      fireEvent.click(screen.getByRole('button', { name: "Don't know them" }))
      expect(await screen.findByText('Likely organic')).toBeInTheDocument()
      expect(calls).toContainEqual({ action: 'tag', user_id: 'guest-1', relation: null })
    })

    it('shows their own answer over the link, and an empty list', async () => {
      givenGuests([
        {
          guests: [
            { ...mei, label: 'word_of_mouth', needs_tag: false, heard_from: 'friend' },
            { ...mei, id: 'guest-2', name: 'Jun', email: null, link: null, label: 'unsorted' },
          ],
          organic_bookings: 0,
          to_tag: 1,
        },
      ])
      await openGuests()
      expect(await screen.findByText('Said: a friend')).toBeInTheDocument()
      expect(screen.queryByText(/Came from/)).not.toBeInTheDocument()
    })

    it('says so when it cannot load', async () => {
      givenGuests([{ error: 'Not authorised' }])
      await openGuests()
      expect(await screen.findByText('Not authorised')).toBeInTheDocument()
    })
  })
})

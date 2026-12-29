import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ListingDetail from './ListingDetail'
import BackButton, { BackSlotProvider } from '../components/BackButton'
import { supabase } from '../lib/supabase'
import { currentAttribution, track } from '../lib/analytics'
import { renderWithRouter } from '../test/render'
import { hoursFromNow, makeAuthSession, makeListing, makeReview, makeSession } from '../test/fixtures'
import { monthBounds } from '../lib/sessionCalendar'

vi.mock('../lib/supabase')
vi.mock('../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  currentAttribution: vi.fn(() => null),
  track: vi.fn(),
}))

// clearMocks keeps return values, so put the "no source" default back each time.
beforeEach(() => {
  currentAttribution.mockReturnValue(null)
})

const stripe = vi.hoisted(() => ({
  instance: {
    confirmPayment: vi.fn(async () => ({ error: null })),
    confirmPayNowPayment: vi.fn(async () => ({ error: null })),
    retrievePaymentIntent: vi.fn(async () => ({ error: null })),
  },
  loadStripe: vi.fn(),
}))

vi.mock('@stripe/stripe-js', () => ({
  loadStripe: (...args) => {
    stripe.loadStripe(...args)
    return Promise.resolve(stripe.instance)
  },
}))

vi.mock('@stripe/react-stripe-js', async () => {
  const { createElement } = await import('react')
  return {
    Elements: ({ children }) =>
      createElement('div', { 'data-testid': 'stripe-elements' }, children),
    PaymentElement: () => createElement('div', { 'data-testid': 'payment-element' }),
    useStripe: () => stripe.instance,
    useElements: () => ({}),
  }
})

function givenListing(listing = makeListing()) {
  supabase.__on('listings', 'select', { data: listing, error: null })
}

function givenSessions(sessions) {
  const handler = (call) => {
    let rows = sessions.filter((session) =>
      call.filters.every((filter) => {
        const value = session[filter.column]
        if (filter.method === 'eq') return value === filter.value
        if (filter.method === 'gt') return value > filter.value
        if (filter.method === 'gte') return value >= filter.value
        if (filter.method === 'lt') return value < filter.value
        return true
      })
    )

    const order = call.chain.findLast((step) => step.method === 'order')
    if (order) {
      const [column, options] = order.args
      const direction = options?.ascending === false ? -1 : 1
      rows.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * direction)
    }

    const limit = call.chain.findLast((step) => step.method === 'limit')
    if (limit) rows = rows.slice(0, limit.args[0])
    return { data: call.single ? (rows[0] ?? null) : rows, error: null }
  }
  supabase.__on('sessions', 'select', handler)
  return handler
}

let listingReviewRows = []
let hostRatingRow = { average: null, review_count: 0 }

function givenReviews(reviews) {
  listingReviewRows = reviews ?? []
  const previous = supabase.rpc.getMockImplementation()
  supabase.rpc.mockImplementation(async (name, args) => {
    if (name === 'reviews_for_listing') {
      const listingId = args?.p_listing_id
      const rows = listingReviewRows.filter((review) => {
        const reviewListingId = review.bookings?.sessions?.listing_id
        return reviewListingId == null || reviewListingId === listingId
      })
      return { data: rows, error: null }
    }
    if (name === 'host_rating') {
      return hostRatingRow.review_count
        ? { data: [hostRatingRow], error: null }
        : { data: [], error: null }
    }
    if (typeof previous === 'function') return previous(name, args)
    return { data: null, error: null }
  })
}

function givenHostReviews(reviews) {
  const list = reviews ?? []
  if (!list.length) {
    hostRatingRow = { average: null, review_count: 0 }
  } else {
    const sum = list.reduce((total, row) => total + Number(row.rating || 0), 0)
    hostRatingRow = { average: sum / list.length, review_count: list.length }
  }
  givenReviews(listingReviewRows)
}

function givenSignedIn(session = makeAuthSession()) {
  supabase.auth.getSession.mockResolvedValue({ data: { session }, error: null })
}

function paynowRail() {
  return screen.getByRole('radio', { name: /PayNow/ })
}

function cardRail() {
  return screen.getByRole('radio', { name: /^Card/ })
}

function continueToPayment() {
  return screen.getByRole('button', { name: /^Pay \$[\d,.]+ (with PayNow|by card)$/ })
}

function renderPage(route = '/listings/listing-1') {
  return renderWithRouter(
    <BackSlotProvider>
      <BackButton />
      <ListingDetail />
    </BackSlotProvider>,
    {
      route,
      path: '/listings/:id',
    }
  )
}

beforeEach(() => {
  listingReviewRows = []
  hostRatingRow = { average: null, review_count: 0 }
  supabase.__reset()
  stripe.instance.confirmPayment.mockReset()
  stripe.instance.confirmPayment.mockResolvedValue({
    error: null,
    paymentIntent: { status: 'succeeded' },
  })
})

describe('ListingDetail loading and failure', () => {
  it('shows a loading message first', () => {
    givenListing()
    renderPage()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows the error and a way back when the listing cannot be loaded', async () => {
    supabase.__on('listings', 'select', { data: null, error: { message: 'No rows found' } })
    renderPage()

    expect(await screen.findByText('Something went wrong loading this page. Please refresh.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Back to browse/ })).toHaveAttribute('href', '/')
  })

  it('only loads listings that are still active', async () => {
    givenListing()
    renderPage()
    await screen.findByRole('heading', { name: 'Learn latte art with me', level: 1 })

    expect(supabase.__lastCall('listings', 'select').filters).toContainEqual({
      method: 'eq',
      column: 'is_active',
      value: true,
    })
    const listingSelect = supabase.__lastCall('listings', 'select').chain[0].args[0]
    expect(listingSelect).toMatch(/users!host_id/)
    expect(listingSelect).toMatch(/display_name/)
    expect(listingSelect).not.toMatch(/full_name/)
    expect(listingSelect).not.toMatch(/full_address/)
  })
})

describe('ListingDetail content', () => {
  it('renders the listing headline details', async () => {
    givenListing(makeListing({ title: 'Latte art', category: 'Food', area: 'Tiong Bahru' }))
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Latte art', level: 1 })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Latte art · TryKai'))
    expect(screen.getByText('Food')).toBeInTheDocument()
    expect(screen.getByText('Tiong Bahru')).toBeInTheDocument()
    expect(screen.getByText('Pull your first rosetta in ninety minutes.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '⚑ Report' })).not.toBeInTheDocument()
    // Report lives in the rows at the end of the page, not on the photo.
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument()
    expect(document.querySelector('.page-back__actions .ui-overflow')).not.toBeInTheDocument()
    const report = screen.getByRole('link', { name: 'Report this listing' })
    expect(report.getAttribute('href')).toContain('mailto:hello@trykai.sg')
    expect(decodeURIComponent(report.getAttribute('href'))).toContain('Report: listing Latte art')
    expect(decodeURIComponent(report.getAttribute('href'))).toContain('listing-1')
  })

  it('does not reveal the address to a signed-out visitor', async () => {
    givenListing(makeListing({ area: 'Tiong Bahru', full_address: '12 Coffee Road' }))
    renderPage()

    expect(await screen.findByText('Tiong Bahru')).toBeInTheDocument()
    expect(document.querySelector('.detail-area')).toHaveTextContent('Tiong Bahru')
    expect(screen.queryByText('12 Coffee Road')).not.toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('listing_address', expect.anything())
  })

  it('does not reveal the address to a signed-in guest without a confirmed booking', async () => {
    givenSignedIn()
    givenListing(makeListing({ area: 'Tiong Bahru' }))
    supabase.rpc.mockImplementation(async (name) => {
      if (name === 'listing_address') return { data: null, error: null }
      return { data: null, error: null }
    })
    renderPage()

    expect(await screen.findByText('Tiong Bahru')).toBeInTheDocument()
    expect(document.querySelector('.detail-area')).toHaveTextContent('Tiong Bahru')
    expect(screen.queryByText('12 Coffee Road')).not.toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith('listing_address', { listing_id: 'listing-1' })
  })

  it('reveals the address to a guest after listing_address returns it', async () => {
    givenSignedIn()
    givenListing(makeListing({ area: 'Tiong Bahru' }))
    supabase.rpc.mockImplementation(async (name) => {
      if (name === 'listing_address') return { data: '12 Coffee Road', error: null }
      return { data: null, error: null }
    })
    renderPage()

    expect(await screen.findAllByText('12 Coffee Road')).not.toHaveLength(0)
    expect(document.querySelector('.detail-area')).toHaveTextContent('12 Coffee Road')
    expect(document.querySelector('.detail-location__title')).toHaveTextContent('12 Coffee Road')
    expect(screen.queryByText('Tiong Bahru')).not.toBeInTheDocument()
    expect(screen.queryByText('Exact address after booking')).not.toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith('listing_address', { listing_id: 'listing-1' })
  })

  it('does not render a bare 0 in place of the planning area', async () => {
    givenListing(makeListing({ area: 0 }))
    renderPage()

    await screen.findByRole('heading', { name: 'Learn latte art with me', level: 1 })
    expect(document.querySelector('.detail-area')).not.toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('hides Report on your own listing', async () => {
    givenListing()
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    await screen.findByRole('heading', { name: 'Learn latte art with me', level: 1 })
    expect(screen.queryByRole('link', { name: '⚑ Report' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Report this listing' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /a question$/ })).not.toBeInTheDocument()
  })

  it('tells the host only they can see their listing while it is in review', async () => {
    givenListing(makeListing({ review_status: 'pending' }))
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    expect(await screen.findByText('Only you can see this for now')).toBeInTheDocument()
    expect(supabase.__lastCall('listings', 'select').chain[0].args[0]).toMatch(/review_status/)
  })

  it('sends the host to fix a listing the team sent back', async () => {
    givenListing(makeListing({ review_status: 'changes_requested' }))
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    expect(
      await screen.findByText('One thing to change before guests can see this')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'edit your listing' })).toHaveAttribute(
      'href',
      '/edit-listing/listing-1'
    )
  })

  it('shows no review notice on an approved listing', async () => {
    givenListing(makeListing({ review_status: 'approved' }))
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    await screen.findByRole('heading', { name: 'Learn latte art with me', level: 1 })
    expect(screen.queryByText('Only you can see this for now')).not.toBeInTheDocument()
  })

  it('tells a guest the general area and that the exact address comes after booking', async () => {
    givenListing(makeListing({ area: 'Bedok' }))
    renderPage()

    expect(await screen.findByText('Bedok, Singapore')).toBeInTheDocument()
    expect(
      screen.getByText('Exact address sent once your booking is confirmed.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/^East region\./)).not.toBeInTheDocument()
    expect(screen.queryByText('Exact address after booking')).not.toBeInTheDocument()
    expect(document.querySelectorAll('.detail-location__icon')).toHaveLength(1)
    expect(screen.queryByRole('link', { name: 'Open in Google Maps' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Cancellation: full refund/ }),
    ).not.toBeInTheDocument()
  })

  it('gives a confirmed guest the exact address with a map link', async () => {
    givenListing()
    givenSignedIn()
    supabase.rpc.mockImplementation(async (name) =>
      name === 'listing_address'
        ? { data: '1 Tiong Bahru Road', error: null }
        : { data: [], error: null }
    )
    renderPage()

    const map = await screen.findByRole('link', { name: 'Open in Google Maps' })
    expect(map).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=1%20Tiong%20Bahru%20Road'
    )
    expect(screen.queryByText('Exact address after booking')).not.toBeInTheDocument()
  })

  it('shows the card all-in total, not the raw lesson price', async () => {
    givenListing(makeListing({ price_per_person: 4500 }))
    renderPage()

    expect((await screen.findAllByText(/\$51/)).length).toBeGreaterThan(0)
    expect(screen.queryByText('$45')).not.toBeInTheDocument()
  })

  it('names the host by display name and links to their profile', async () => {
    givenListing(
      makeListing({
        users: { display_name: 'Latte Queen', full_name: 'Mei Ling Tan', avatar_url: null },
      })
    )
    renderPage()

    expect(await screen.findByRole('link', { name: 'Latte Queen' })).toHaveAttribute(
      'href',
      '/u/host-1'
    )
    expect(screen.queryByText('Mei Ling Tan')).not.toBeInTheDocument()
  })

  it('shows the first two lines of the host bio under Hosted by, even when signed out', async () => {
    givenListing(
      makeListing({
        users: {
          display_name: 'Mei',
          full_name: 'Mei Ling',
          bio: 'I pull rosettas.\nAlso pour-overs.\nAnd cortados.',
          avatar_url: null,
        },
      }),
    )
    renderPage()

    await screen.findByRole('link', { name: 'Mei' })
    expect(document.querySelector('.detail-host__bio').textContent).toBe(
      'I pull rosettas.\nAlso pour-overs.… more',
    )
    const more = screen.getByRole('button', { name: '… more' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: '… more' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: "View Mei's profile" })).toHaveAttribute(
      'href',
      '/u/host-1',
    )
    expect(screen.getByRole('link', { name: 'Ask Mei a question' })).toHaveAttribute(
      'href',
      '/messages/ask?listing=listing-1',
    )
    expect(screen.queryByRole('button', { name: "View Mei's photo" })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /More about/ })).not.toBeInTheDocument()
    expect(supabase.auth.getSession).toHaveBeenCalled()
  })

  it('has no Ask a question link while messages are switched off', async () => {
    vi.stubEnv('VITE_MESSAGES_ENABLED', '')
    givenListing(makeListing({ users: { display_name: 'Mei', full_name: 'Mei Ling', avatar_url: null } }))
    renderPage()

    expect(await screen.findByRole('link', { name: "View Mei's profile" })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Ask Mei a question' })).not.toBeInTheDocument()
  })

  it('expands the host bio in place and collapses with Less', async () => {
    givenListing(
      makeListing({
        users: {
          display_name: 'Mei',
          full_name: 'Mei Ling',
          bio: 'I pull rosettas.\nAlso pour-overs.\nAnd cortados.',
          avatar_url: null,
        },
      }),
    )
    const { user } = renderPage()

    await screen.findByRole('link', { name: 'Mei' })
    await user.click(screen.getByRole('button', { name: '… more' }))

    expect(document.querySelector('.detail-host__bio').textContent).toBe(
      'I pull rosettas.\nAlso pour-overs.\nAnd cortados.Less',
    )
    expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true')

    await user.click(screen.getByRole('button', { name: 'Less' }))
    expect(screen.getByRole('button', { name: '… more' })).toHaveAttribute('aria-expanded', 'false')
    expect(document.querySelector('.detail-host__bio').textContent).toBe(
      'I pull rosettas.\nAlso pour-overs.… more',
    )
  })

  it('keeps a short host bio without a more link', async () => {
    givenListing(
      makeListing({
        users: {
          display_name: 'Mei',
          full_name: 'Mei Ling',
          bio: 'I pull rosettas.',
          avatar_url: null,
        },
      }),
    )
    renderPage()

    await screen.findByRole('link', { name: 'Mei' })
    expect(document.querySelector('.detail-host__bio').textContent).toBe('I pull rosettas.')
    expect(screen.queryByRole('link', { name: '… more' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '… more' })).not.toBeInTheDocument()
  })

  it('hides the host About when there is no bio', async () => {
    givenListing()
    renderPage()

    await screen.findByRole('link', { name: 'Mei' })
    expect(document.querySelector('.detail-host__bio')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '… more' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '… more' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /More about/ })).not.toBeInTheDocument()
  })

  it('shows the shared ID verified badge when the host is approved', async () => {
    givenListing()
    supabase.__once('users', 'select', {
      data: { is_id_verified: true },
      error: null,
    })
    renderPage()

    expect(await screen.findByText('ID verified')).toBeInTheDocument()
    expect(document.querySelector('.verified-badge .ui-icon')).toBeInTheDocument()
  })

  it('shows Anonymous when display_name is missing', async () => {
    givenListing(makeListing({ users: { avatar_url: null } }))
    renderPage()

    expect(await screen.findByRole('link', { name: 'Anonymous' })).toHaveAttribute(
      'href',
      '/u/host-1'
    )
    expect(document.querySelector('.detail-host__avatar')).toHaveTextContent('?')
    expect(screen.queryByRole('button', { name: "View Anonymous's photo" })).not.toBeInTheDocument()
  })

  it('opens the host photo in a viewer and leaves initials inert', async () => {
    givenListing(
      makeListing({
        users: { display_name: 'Mei', avatar_url: 'https://cdn.test/mei.jpg' },
      }),
    )
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: "View Mei's photo" }))
    expect(screen.getByRole('dialog', { name: "Mei's photo" })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: "Mei's photo 1" })).toHaveAttribute(
      'src',
      'https://cdn.test/mei.jpg',
    )
    expect(screen.getByRole('link', { name: 'Mei' })).toHaveAttribute('href', '/u/host-1')
  })

  it('falls back to Anonymous when the host profile is missing', async () => {
    givenListing(makeListing({ users: null }))
    renderPage()

    expect(await screen.findByRole('link', { name: 'Anonymous' })).toHaveAttribute('href', '/u/host-1')
  })

  it('averages the host reviews to one decimal place', async () => {
    givenListing()
    givenReviews([makeReview({ id: 'r1', rating: 5 }), makeReview({ id: 'r2', rating: 4 })])
    givenHostReviews([
      makeReview({ id: 'r1', rating: 5 }),
      makeReview({ id: 'r2', rating: 4 }),
      makeReview({ id: 'r-other', rating: 4 }),
    ])
    renderPage()

    await screen.findByRole('heading', { name: 'Reviews (2)' })
    expect(document.querySelector('.detail-host__rating').textContent.replace(/\s+/g, ' ').trim()).toBe(
      '★ 4.3 · 3 reviews'
    )
    expect(document.querySelector('.detail-host__star')).toHaveAttribute('aria-hidden', 'true')
  })

  it('shows the rating once when all the host reviews are on this listing', async () => {
    givenListing()
    givenReviews([makeReview({ id: 'r1', rating: 5 }), makeReview({ id: 'r2', rating: 4 })])
    givenHostReviews([makeReview({ id: 'r1', rating: 5 }), makeReview({ id: 'r2', rating: 4 })])
    renderPage()

    await screen.findByRole('heading', { name: 'Reviews (2)' })
    expect(document.querySelector('.detail-host__rating')).not.toBeInTheDocument()
    const rating = screen.getByRole('link', { name: '4.5 · 2 reviews' })
    expect(rating).toHaveAttribute('href', '#reviews')
    expect(document.getElementById('reviews')).toHaveTextContent('Reviews (2)')
  })

  it('rates the host from every listing, not only this one', async () => {
    givenListing()
    givenReviews([makeReview({ id: 'r1', rating: 5 })])
    givenHostReviews([
      makeReview({ id: 'r1', rating: 5 }),
      makeReview({ id: 'r-other', rating: 1 }),
    ])
    renderPage()

    await screen.findByRole('heading', { name: 'Reviews (1)' })
    expect(document.querySelector('.detail-host__rating').textContent.replace(/\s+/g, ' ').trim()).toBe(
      '★ 3.0 · 2 reviews'
    )
    expect(document.querySelector('.detail-host__star')).toHaveAttribute('aria-hidden', 'true')
  })

  it('loads the host average by reviewee_id and listing reviews through the RPC', async () => {
    givenListing()
    givenReviews([makeReview()])
    givenHostReviews([makeReview()])
    renderPage()

    await screen.findByRole('heading', { name: 'Learn latte art with me', level: 1 })
    expect(supabase.rpc).toHaveBeenCalledWith('reviews_for_listing', { p_listing_id: 'listing-1' })
    expect(supabase.rpc).toHaveBeenCalledWith('host_rating', { p_host_id: 'host-1' })
    expect(supabase.__calls('reviews', 'select')).toEqual([])
  })

  it('still shows listing reviews to a signed-out visitor', async () => {
    givenListing()
    givenReviews([makeReview({ comment: 'Great latte class', users: { full_name: 'Arun' } })])
    renderPage()

    expect(await screen.findByText('Great latte class')).toBeInTheDocument()
    expect(screen.getByText('Arun')).toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith('reviews_for_listing', { p_listing_id: 'listing-1' })
  })

  it('shows review photos from photo_paths and a quiet Report link', async () => {
    givenListing()
    givenReviews([
      makeReview({
        photo_paths: ['user-1/a.jpg'],
        users: { full_name: 'Arun' },
      }),
    ])
    renderPage()

    const thumb = await screen.findByRole('button', { name: 'View review photo 1 of 1' })
    expect(thumb.querySelector('img')).toHaveAttribute(
      'src',
      'https://cdn.test/review-photos/user-1/a.jpg',
    )
    expect(screen.getByRole('link', { name: 'Report' })).toHaveAttribute(
      'href',
      expect.stringContaining('review-1'),
    )
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument()
  })

  it('hides reviews whose booking belongs to another listing', async () => {
    givenListing()
    givenReviews([
      makeReview({
        id: 'r1',
        rating: 5,
        bookings: { sessions: { listing_id: 'listing-1' } },
      }),
      makeReview({
        id: 'r2',
        rating: 1,
        comment: 'Wrong listing',
        bookings: { sessions: { listing_id: 'listing-other' } },
      }),
    ])
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Reviews (1)' })).toBeInTheDocument()
    expect(screen.queryByText('Wrong listing')).not.toBeInTheDocument()
  })

  it('wraps user-written listing and booking copy with one overflow-wrap rule', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8')
    expect([...css.matchAll(/overflow-wrap:\s*break-word/g)]).toHaveLength(1)
    expect(css).not.toMatch(/overflow-wrap:\s*anywhere/)
    expect(css).toMatch(
      /\.detail-title,\s*\n\.detail-description,\s*\n\.detail-area,\s*\n\.detail-list li,\s*\n\.review-card__comment,\s*\n\.ui-card__title,\s*\n\.dashboard-card__title,\s*\n\.dashboard-card__meta,\s*\n\.profile-about__body,\s*\n\.detail-host__bio,\s*\n\.profile-header__name/
    )
    expect(css).toMatch(/\.detail-host__more \{[\s\S]*?display:\s*inline/)
    expect(css).toMatch(/\.detail-host \{[\s\S]*?align-items:\s*flex-start/)
  })

  it('hides the host rating when the host has no reviews', async () => {
    givenListing()
    givenReviews([])
    givenHostReviews([])
    renderPage()

    await screen.findByRole('link', { name: 'Mei' })
    expect(document.querySelector('.detail-host__rating')).not.toBeInTheDocument()
    expect(screen.getByText('No reviews yet.')).toBeInTheDocument()
    expect(screen.queryByText(/· \d+ reviews?/)).not.toBeInTheDocument()
  })

  it('lists what the host provides', async () => {
    givenListing(makeListing({ whats_provided: ['Materials', 'Food & drinks'] }))
    renderPage()

    await screen.findByRole('heading', { name: "What's provided" })
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Materials',
      'Food & drinks',
    ])
  })

  it('omits the provided section when the list is empty', async () => {
    givenListing(makeListing({ whats_provided: [] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('heading', { name: "What's provided" })).not.toBeInTheDocument()
  })

  it('pairs what to bring with what is provided, with bullets instead of checks', async () => {
    givenListing(
      makeListing({ whats_provided: ['Materials'], what_to_bring: ['Water bottle', 'Notebook and pen'] }),
    )
    renderPage()

    const bring = (await screen.findByRole('heading', { name: 'What to bring' })).closest('section')
    const provided = screen.getByRole('heading', { name: "What's provided" }).closest('section')
    expect(bring.parentElement).toHaveClass('detail-pair')
    expect(provided.parentElement).toBe(bring.parentElement)
    expect(within(bring).getByText('Water bottle')).toBeInTheDocument()
    expect(within(bring).getByText('Notebook and pen')).toBeInTheDocument()
    expect(bring.querySelectorAll('.detail-list__dot')).toHaveLength(2)
    expect(bring.querySelector('.ui-icon')).not.toBeInTheDocument()
  })

  it('shows what to bring on its own when nothing is provided', async () => {
    givenListing(makeListing({ whats_provided: [], what_to_bring: ['Water bottle'] }))
    renderPage()

    await screen.findByRole('heading', { name: 'What to bring' })
    expect(screen.queryByRole('heading', { name: "What's provided" })).not.toBeInTheDocument()
  })

  it('leaves out the pair when there is nothing to provide or bring', async () => {
    givenListing(makeListing({ whats_provided: [], what_to_bring: [] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('.detail-pair')).not.toBeInTheDocument()
  })

  it('omits the bring section when the list is empty', async () => {
    givenListing(makeListing({ what_to_bring: [] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('heading', { name: 'What to bring' })).not.toBeInTheDocument()
  })

  it('renders every photo in the gallery', async () => {
    givenListing(makeListing({ photo_urls: ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByRole('img', { name: 'Learn latte art with me 1' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Learn latte art with me 2' })).toBeInTheDocument()
  })

  it('tells the CSS how many photos to lay out', async () => {
    givenListing(makeListing({ photo_urls: ['a.jpg', 'b.jpg', 'c.jpg'] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('.detail-gallery__scroller')).toHaveAttribute(
      'data-photo-count',
      '3'
    )
  })

  it('shows one swipe position dot per photo, the first one active', async () => {
    givenListing(makeListing({ photo_urls: ['a.jpg', 'b.jpg', 'c.jpg'] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    const dots = document.querySelectorAll('.detail-gallery__dot')
    expect(dots).toHaveLength(3)
    expect(dots[0].className).toContain('detail-gallery__dot--active')
    expect(dots[1].className).not.toContain('detail-gallery__dot--active')
  })

  it('omits the dots when there is nothing to swipe between', async () => {
    givenListing(makeListing({ photo_urls: ['a.jpg'] }))
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('.detail-gallery__dots')).not.toBeInTheDocument()
  })

  it('keeps the desktop mosaic at five and offers Show all when there are more', async () => {
    givenListing(
      makeListing({
        photo_urls: ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `https://cdn.test/${name}.jpg`),
      }),
    )
    const { user } = renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('.detail-gallery__scroller')).toHaveAttribute(
      'data-photo-count',
      '5',
    )
    expect(screen.getByRole('button', { name: 'Show all 6 photos' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Show all 6 photos' }))
    const dialog = screen.getByRole('dialog', { name: 'Learn latte art with me photos' })
    expect(within(dialog).getByRole('img')).toHaveAttribute('src', 'https://cdn.test/a.jpg')
    expect(within(dialog).getByText('1 / 6')).toBeInTheDocument()
  })

  it('omits Show all when the mosaic already shows every photo', async () => {
    givenListing(
      makeListing({
        photo_urls: ['a', 'b', 'c', 'd', 'e'].map((name) => `https://cdn.test/${name}.jpg`),
      }),
    )
    renderPage()

    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument()
  })

  it('opens the clicked gallery photo in the lightbox', async () => {
    givenListing(makeListing({ photo_urls: ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'] }))
    const { user } = renderPage()

    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'View photo 2 of 2' }))

    const dialog = screen.getByRole('dialog', { name: 'Learn latte art with me photos' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByRole('img')).toHaveAttribute('src', 'https://cdn.test/b.jpg')
    expect(within(dialog).getByText('2 / 2')).toBeInTheDocument()
  })

  it('offers only close when the listing has a single photo', async () => {
    givenListing(makeListing({ photo_urls: ['https://cdn.test/a.jpg'] }))
    const { user } = renderPage()

    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'View photo 1 of 1' }))

    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Next photo' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Previous photo' })).not.toBeInTheDocument()
  })

  it('keeps the host high, above the description and the reviews', async () => {
    givenListing()
    givenReviews([makeReview({ id: 'r1', rating: 5 })])
    renderPage()

    await screen.findByRole('link', { name: 'Mei' })
    const order = [...document.querySelectorAll('.detail-host, .detail-section__title')].map(
      (node) => (node.className.includes('detail-host') ? 'host' : node.textContent)
    )
    expect(order).toEqual([
      'host',
      'About this experience',
      "What's provided",
      "Where you'll be",
      'Reviews (1)',
    ])
  })
})

describe('ListingDetail sessions', () => {
  it('shows the listing error when the session range cannot be loaded', async () => {
    givenListing()
    supabase.__on('sessions', 'select', { data: null, error: { message: 'range failed' } })
    renderPage()

    expect(await screen.findByText('Something went wrong loading this page. Please refresh.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Back to browse/ })).toBeInTheDocument()
  })

  it('says when there is nothing to book', async () => {
    givenListing()
    givenSessions([])
    renderPage()

    expect(await screen.findByText('No dates yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send request' })).toBeInTheDocument()
    expect(screen.queryByText('Pick a date, then a time')).not.toBeInTheDocument()
  })

  it('opens guest cancellation rules from a muted line under the book area', async () => {
    givenListing()
    givenSessions([makeSession()])
    const { user } = renderPage()

    await screen.findByRole('button', { name: 'Book' })
    expect(screen.queryByRole('button', { name: /Cancellation Policy/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Refund minus the booking fee if you cancel 48\+ hours before/)).toBeInTheDocument()
    expect(screen.queryByText(/Full refund if you cancel/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancellation policy' }))

    expect(screen.getByText(/Guest cancels 48\+ hours before session:/)).toBeInTheDocument()
    expect(screen.getByText('If the host cancels, you get a full refund')).toBeInTheDocument()
    expect(screen.queryByText(/host receives a strike/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Listing is automatically deactivated/)).not.toBeInTheDocument()
  })

  it('shows the start and end time and remaining spots for each session', async () => {
    givenListing()
    givenSessions([makeSession({ duration_mins: 90, spots_remaining: 3 })])
    renderPage()

    expect(await screen.findByText('3 spots left')).toBeInTheDocument()
    expect(screen.getByText(/^\d{1,2}:\d{2}( am| pm)? – \d{1,2}:\d{2} (am|pm)$/)).toBeInTheDocument()
    expect(screen.getByText('Pick a date, then a time')).toBeInTheDocument()
  })

  it('uses the singular when only one spot is left', async () => {
    givenListing()
    givenSessions([makeSession({ spots_remaining: 1 })])
    renderPage()

    expect(await screen.findByText(/1 spot left/)).toBeInTheDocument()
  })

  it('disables booking on a sold-out session', async () => {
    givenListing()
    givenSessions([makeSession({ spots_remaining: 0 })])
    renderPage()

    expect(await screen.findByRole('button', { name: 'Book' })).toBeDisabled()
  })

  it('only offers sessions that are open and still in the future', async () => {
    givenListing()
    givenSessions([makeSession()])
    renderPage()
    await screen.findByRole('button', { name: 'Book' })

    const call = supabase.__lastCall('sessions', 'select')
    expect(call.filters).toContainEqual({ method: 'eq', column: 'status', value: 'open' })
    expect(call.filters.some((filter) => filter.method === 'gt' && filter.column === 'starts_at'))
      .toBe(true)
  })

  it('opens on the soonest day and lists only that day’s times', async () => {
    givenListing()
    givenSessions([
      makeSession({
        id: 'late',
        starts_at: '2099-10-09T15:00:00.000Z',
        duration_mins: 45,
        spots_remaining: 1,
      }),
      makeSession({
        id: 'morning',
        starts_at: '2099-10-09T03:00:00.000Z',
        duration_mins: 33,
        spots_remaining: 2,
      }),
      makeSession({
        id: 'other-day',
        starts_at: '2099-10-27T03:00:00.000Z',
        duration_mins: 111,
        spots_remaining: 4,
      }),
      makeSession({ id: 'past', starts_at: '2000-01-01T00:00:00.000Z' }),
      makeSession({ id: 'full', starts_at: '2099-10-09T05:00:00.000Z', status: 'full' }),
    ])
    renderPage()

    expect(await screen.findByRole('heading', { name: /9 Oct · 2 sessions/ })).toBeInTheDocument()
    expect(screen.getByText('11:00 – 11:33 am')).toBeInTheDocument()
    expect(screen.getByText('2 spots left')).toBeInTheDocument()
    expect(screen.getByText('11:00 – 11:45 pm')).toBeInTheDocument()
    expect(screen.queryByText('11:00 am – 12:51 pm')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /9 October, 2 sessions/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeDisabled()
  })

  it('shows another day’s times when that date is chosen', async () => {
    givenListing()
    givenSessions([
      makeSession({ id: 'ninth', starts_at: '2099-10-09T03:00:00.000Z', duration_mins: 33 }),
      makeSession({ id: 'twenty-seventh', starts_at: '2099-10-27T03:00:00.000Z', duration_mins: 111 }),
    ])
    const { user } = renderPage()
    await screen.findByRole('heading', { name: /9 Oct · 1 session/ })

    await user.click(screen.getByRole('button', { name: /27 October, 1 session/ }))

    expect(screen.getByRole('heading', { name: /27 Oct · 1 session/ })).toBeInTheDocument()
    expect(screen.getByText('11:00 am – 12:51 pm')).toBeInTheDocument()
    expect(screen.queryByText('11:00 – 11:33 am')).not.toBeInTheDocument()
  })

  it('loads each month once, bounded by Singapore midnights', async () => {
    givenListing()
    givenSessions([
      makeSession({ id: 'october', starts_at: '2099-10-09T03:00:00.000Z', duration_mins: 33 }),
      makeSession({ id: 'november', starts_at: '2099-11-02T03:00:00.000Z', duration_mins: 60 }),
    ])
    const { user } = renderPage()
    await screen.findByRole('heading', { name: /9 Oct · 1 session/ })

    const october = monthBounds('2099-10')
    const firstMonth = supabase.__calls('sessions', 'select').find((call) =>
      call.filters.some((filter) => filter.method === 'gte')
    )
    expect(firstMonth.filters).toContainEqual({
      method: 'gte',
      column: 'starts_at',
      value: october.startIso,
    })
    expect(firstMonth.filters).toContainEqual({
      method: 'lt',
      column: 'starts_at',
      value: october.endIso,
    })

    await user.click(screen.getByRole('button', { name: 'Next month' }))
    expect(await screen.findByRole('heading', { name: /2 Nov · 1 session/ })).toBeInTheDocument()
    expect(screen.getByText('11:00 am – 12:00 pm')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(await screen.findByRole('heading', { name: /9 Oct · 1 session/ })).toBeInTheDocument()

    const ranged = supabase
      .__calls('sessions', 'select')
      .filter((call) => call.filters.some((filter) => filter.method === 'gte'))
    expect(ranged.map((call) => call.filters.find((filter) => filter.method === 'gte').value)).toEqual([
      october.startIso,
      monthBounds('2099-11').startIso,
    ])
  })

  it('asks for one month even when a listing has a thousand sessions', async () => {
    const sessions = []
    for (let i = 0; i < 1000; i += 1) {
      const month = i < 500 ? 9 : 10
      sessions.push(
        makeSession({
          id: `bulk-${i}`,
          starts_at: new Date(Date.UTC(2099, month, (i % 28) + 1, i % 12)).toISOString(),
        })
      )
    }
    givenListing()
    givenSessions(sessions)
    renderPage()

    const books = await screen.findAllByRole('button', { name: 'Book' })
    expect(books.length).toBeLessThan(40)
    expect(screen.getByRole('heading', { name: /1 Oct · \d+ sessions/ })).toBeInTheDocument()

    const ranged = supabase
      .__calls('sessions', 'select')
      .filter((call) => call.filters.some((filter) => filter.method === 'gte'))
    expect(ranged).toHaveLength(1)
    expect(ranged[0].filters).toContainEqual({
      method: 'gte',
      column: 'starts_at',
      value: monthBounds('2099-10').startIso,
    })
    const bounded = supabase.__calls('sessions', 'select').filter((call) =>
      call.chain.some((step) => step.method === 'limit')
    )
    expect(bounded).toHaveLength(3)
  })

  it('says when a month between the first and last session has nothing', async () => {
    givenListing()
    givenSessions([
      makeSession({ id: 'october', starts_at: '2099-10-09T03:00:00.000Z' }),
      makeSession({ id: 'december', starts_at: '2099-12-02T03:00:00.000Z', duration_mins: 40 }),
    ])
    const { user } = renderPage()
    await screen.findByRole('heading', { name: /9 Oct · 1 session/ })

    await user.click(screen.getByRole('button', { name: 'Next month' }))

    expect(await screen.findByText('No sessions in November 2099.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Book' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next month' }))

    expect(await screen.findByRole('heading', { name: /2 Dec · 1 session/ })).toBeInTheDocument()
    expect(screen.getByText('11:00 – 11:40 am')).toBeInTheDocument()
  })

  it('keeps the listing on screen when a month fails to load', async () => {
    givenListing()
    supabase.__on('sessions', 'select', (call) => {
      if (call.filters.some((filter) => filter.method === 'gte')) {
        return { data: null, error: { message: 'sessions unavailable' } }
      }
      return {
        data: [makeSession({ starts_at: '2099-10-09T03:00:00.000Z' })],
        error: null,
      }
    })
    renderPage()

    expect(await screen.findByText('Something went wrong loading this page. Please refresh.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Learn latte art with me' })).toBeInTheDocument()
  })

  it('hides the calendar while checking out and brings it back on cancel', async () => {
    givenListing()
    givenSessions([makeSession({ id: 'session-7', starts_at: '2099-10-09T03:00:00.000Z' })])
    givenSignedIn()
    const { user } = renderPage()

    expect(await screen.findByRole('group', { name: 'October 2099' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Book' }))

    expect(screen.queryByRole('group', { name: 'October 2099' })).not.toBeInTheDocument()
    expect(screen.getByText(/9 Oct/)).toBeInTheDocument()
    expect(screen.getByText(/11:00 am · 1\.5 hr/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('group', { name: 'October 2099' })).toBeInTheDocument()
  })
})

describe('ListingDetail booking', () => {
  beforeEach(() => {
    givenListing()
    givenSessions([makeSession({ id: 'session-7', starts_at: hoursFromNow(72) })])
  })

  it('sends a signed-out guest to log in and remembers the listing', async () => {
    const { user, currentPath, currentState } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))

    await waitFor(() => expect(currentPath()).toBe('/login'))
    expect(currentState().from.pathname).toBe('/listings/listing-1')
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('offers PayNow at a sliding percentage off the advertised card total before creating a PaymentIntent', async () => {
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))

    expect(supabase.functions.invoke).not.toHaveBeenCalled()
    const paynow = screen.getByRole('radio', { name: /PayNow/ })
    const card = screen.getByRole('radio', { name: /^Card/ })
    expect(paynow.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(paynow).toHaveClass('payment-rail--paynow')
    // The rows carry no prices: PayNow shows what it saves, the total shows once.
    expect(paynow).toHaveTextContent('PayNowSave $1.53')
    expect(paynow).not.toHaveTextContent('%')
    expect(paynow).not.toHaveTextContent('$49.47')
    expect(paynow).not.toHaveTextContent('Scan the QR')
    expect(paynow).toHaveAttribute('aria-checked', 'true')
    expect(card).toHaveTextContent('Credit or debit card')
    expect(card).not.toHaveTextContent('$51')
    expect(document.querySelector('.checkout-total__amount')).toHaveTextContent('$49.47')
    expect(continueToPayment()).toHaveTextContent('Pay $49.47 with PayNow')
    expect(screen.queryByText('Show price breakdown')).toBeInTheDocument()
    expect(document.querySelector('.price-breakdown')).not.toBeInTheDocument()
    expect(screen.getAllByRole('heading', { name: 'Confirm and pay' })).toHaveLength(1)
    expect(screen.queryByText('Pick a date, then a time')).not.toBeInTheDocument()
    expect(document.querySelector('.detail-booking-card__note')).not.toBeInTheDocument()
    expect(
      screen.getByText(/^Refund minus the booking fee if you cancel 48\+ hours before\./),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Full refund if you cancel/)).not.toBeInTheDocument()
    expect(screen.queryByText(/passed an ID check before listing/)).not.toBeInTheDocument()
  })

  it('steps the PayNow saving from 3% to 2% when the basket passes $60', async () => {
    givenListing(makeListing({ price_per_person: 4500 }))
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 4 })])
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(paynowRail()).toHaveTextContent('Save $1.53')

    await user.click(screen.getByRole('button', { name: 'Add a friend and save $6' }))
    await user.click(cardRail())
    expect(continueToPayment()).toHaveTextContent('Pay $96 by card')
    expect(paynowRail()).toHaveTextContent('Save $1.92')
  })

  describe('the PayNow QR step', () => {
    const QR_INTENT = {
      status: 'requires_action',
      next_action: {
        paynow_display_qr_code: { data: 'paynow-text', image_url_png: 'https://stripe.test/qr.png' },
      },
    }

    async function openPayNow({ abandon = { data: { abandoned: true }, error: null } } = {}) {
      givenSignedIn()
      supabase.functions.invoke.mockImplementation(async (name) =>
        name === 'abandon-checkout'
          ? abandon
          : {
              data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 4947 },
              error: null,
            },
      )
      const utils = renderPage()
      await utils.user.click(await screen.findByRole('button', { name: 'Book' }))
      await utils.user.click(continueToPayment())
      return utils
    }

    beforeEach(() => {
      stripe.instance.confirmPayNowPayment.mockReset()
      stripe.instance.confirmPayNowPayment.mockResolvedValue({ paymentIntent: QR_INTENT })
      stripe.instance.retrievePaymentIntent.mockReset()
      stripe.instance.retrievePaymentIntent.mockResolvedValue({ paymentIntent: QR_INTENT })
    })

    it('shows the QR straight after the pay button, without the Stripe form', async () => {
      await openPayNow()

      expect(await screen.findByRole('img', { name: 'PayNow QR code' })).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Pay $49.47 with PayNow' })).toBeInTheDocument()
      expect(screen.queryByTestId('payment-element')).not.toBeInTheDocument()
      expect(stripe.instance.confirmPayment).not.toHaveBeenCalled()
    })

    it('goes to the dashboard once Stripe says it is paid', async () => {
      stripe.instance.confirmPayNowPayment.mockResolvedValue({ paymentIntent: { status: 'succeeded' } })
      const { currentPath, currentSearch } = await openPayNow()

      await waitFor(() => expect(currentPath()).toBe('/dashboard'))
      expect(currentSearch()).toBe('?booking=booking-1&payment=succeeded')
    })

    it('closes the PayNow payment, then goes back to checkout with card picked', async () => {
      const { user } = await openPayNow()
      await user.click(await screen.findByRole('button', { name: 'Pay by card instead' }))

      await waitFor(() => expect(continueToPayment()).toHaveTextContent('by card'))
      expect(supabase.functions.invoke).toHaveBeenCalledWith(
        'abandon-checkout',
        expect.objectContaining({ body: { booking_id: 'booking-1' } }),
      )
    })

    it('never offers a card payment when the PayNow one already went through', async () => {
      const { user, currentPath, currentSearch } = await openPayNow({
        abandon: { data: { abandoned: false, reason: 'payment_succeeded' }, error: null },
      })
      await user.click(await screen.findByRole('button', { name: 'Pay by card instead' }))

      await waitFor(() => expect(currentPath()).toBe('/dashboard'))
      expect(currentSearch()).toBe('?booking=booking-1&payment=processing')
    })

    it('stays on the QR when the PayNow payment could not be closed', async () => {
      const { user } = await openPayNow({ abandon: { data: null, error: new Error('offline') } })
      await user.click(await screen.findByRole('button', { name: 'Pay by card instead' }))

      expect(await screen.findByText("That didn't work. Please try again.")).toBeInTheDocument()
      expect(screen.getByRole('img', { name: 'PayNow QR code' })).toBeInTheDocument()
    })

    it('closes the booking when the checkout timed out, and starts again', async () => {
      stripe.instance.confirmPayNowPayment.mockResolvedValue({
        error: { payment_intent: { status: 'canceled' } },
      })
      const { user } = await openPayNow()

      expect(await screen.findByText(/This checkout timed out/)).toBeInTheDocument()
      expect(supabase.functions.invoke).toHaveBeenCalledWith('abandon-checkout', expect.anything())
      await user.click(screen.getByRole('button', { name: 'Start again' }))
      expect(continueToPayment()).toBeInTheDocument()
    })
  })

  it('disables PayNow when the session is more than 80 days away', async () => {
    givenSessions([makeSession({ id: 'session-7', starts_at: hoursFromNow(81 * 24) })])
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))

    const paynow = screen.getByRole('radio', { name: /PayNow/ })
    expect(paynow).toBeDisabled()
    expect(
      screen.getByText('PayNow is available for sessions within 80 days. Please pay by card.')
    ).toBeInTheDocument()
    expect(screen.queryByText(/take a screenshot of it instead/)).not.toBeInTheDocument()
    expect(document.querySelector('.detail-booking-card__price')).toHaveTextContent('$51')
    expect(paynow).not.toHaveTextContent('Save')
    expect(continueToPayment()).toHaveTextContent('Pay $51 by card')
    expect(screen.getByRole('radio', { name: /^Card/ })).toHaveAttribute('aria-checked', 'true')
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('keeps PayNow available on the 80-day boundary', async () => {
    givenSessions([makeSession({ id: 'session-7', starts_at: hoursFromNow(80 * 24) })])
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))

    expect(screen.getByRole('radio', { name: /PayNow/ })).toBeEnabled()
    expect(
      screen.queryByText('PayNow is available for sessions within 80 days. Please pay by card.')
    ).not.toBeInTheDocument()
  })

  it('switches to card when the server rejects PayNow as too far ahead', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: {
        error: 'PayNow is available for sessions within 80 days. Please pay by card.',
        code: 'paynow_too_far_ahead',
      },
      error: { message: 'Edge Function returned a non-2xx status code' },
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(paynowRail()).toHaveAttribute('aria-checked', 'true')
    await user.click(continueToPayment())

    expect(
      await screen.findByText('PayNow is available for sessions within 80 days. Please pay by card.')
    ).toBeInTheDocument()
    expect(screen.queryByText('Edge Function returned a non-2xx status code')).not.toBeInTheDocument()
    expect(document.querySelector('.detail-booking-card__price')).toHaveTextContent('$51')
    expect(screen.getByRole('radio', { name: /^Card/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /PayNow/ })).toBeDisabled()
  })

  it('asks the edge function for a card payment intent after the guest picks a rail', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 5100 },
      error: null,
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(supabase.functions.invoke).not.toHaveBeenCalled()

    await user.click(cardRail())
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
    await user.click(continueToPayment())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledOnce())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('create-payment-intent', {
      body: {
        session_id: 'session-7',
        guests_count: 1,
        payment_rail: 'card',
        addons: [],
        addon_note: null,
      },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })

  it('opens Confirm and pay for the chosen time when a guest comes back from log in', async () => {
    givenSignedIn()
    renderPage('/listings/listing-1?book=session-7')

    expect(await screen.findByRole('button', { name: /^Pay \$[\d,.]+ (with PayNow|by card)$/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Confirm and pay/i })).toBeInTheDocument()
  })

  it('still opens Confirm and pay when the first read after log in hits the token clock skew', async () => {
    givenSignedIn()
    const rows = givenSessions([makeSession({ id: 'session-7', starts_at: hoursFromNow(72) })])
    let failed = 0
    supabase.__on('sessions', 'select', (call) => {
      if (call.single && failed < 2) {
        failed += 1
        return { data: null, error: { message: 'JWT issued at future' } }
      }
      return rows(call)
    })
    renderPage('/listings/listing-1?book=session-7')

    expect(await screen.findByRole('heading', { name: /Confirm and pay/i }, { timeout: 4000 })).toBeInTheDocument()
  })

  it('waits for the page to finish loading before opening Confirm and pay', async () => {
    givenSignedIn()
    let releaseAddress
    const defaultRpc = supabase.rpc.getMockImplementation()
    supabase.rpc.mockImplementation((name, args) =>
      name === 'listing_address'
        ? new Promise((resolve) => {
            releaseAddress = () => resolve({ data: null, error: null })
          })
        : defaultRpc(name, args),
    )
    renderPage('/listings/listing-1?book=session-7')

    await waitFor(() => expect(releaseAddress).toBeTypeOf('function'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    releaseAddress()

    expect(await screen.findByRole('heading', { name: /Confirm and pay/i })).toBeInTheDocument()
  })

  it('ignores a ?book= time that is not on this listing', async () => {
    givenSignedIn()
    renderPage('/listings/listing-1?book=someone-elses')

    expect(await screen.findByRole('button', { name: 'Book' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Confirm and pay/i })).not.toBeInTheDocument()
  })

  it('keeps the Pay button price in one piece, comma and all', async () => {
    givenListing(makeListing({ price_per_person: 12000000 }))
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    const label = continueToPayment().querySelector('.checkout-pay__label')
    expect(label).toHaveTextContent(/^Pay \$134,400 by card$/)
  })

  describe('promo codes', () => {
    const XMAS = {
      code: 'XMAS',
      kind: 'fixed',
      percent_off: null,
      amount_off_cents: 200,
      max_off_cents: null,
      min_spend_cents: null,
    }

    function givenPromoResponses({ check, pay }) {
      supabase.functions.invoke.mockImplementation(async (name) => {
        if (name === 'check-promo-code') return check
        if (name === 'create-payment-intent') return pay
        return { data: null, error: null }
      })
    }

    async function applyCode(user, code) {
      await user.click(screen.getByRole('button', { name: 'Add a promo code' }))
      await user.type(screen.getByLabelText('Promo code'), code)
      await user.click(screen.getByRole('button', { name: 'Apply' }))
    }

    it('takes the code off the total and sends it with the payment', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: { data: { promo: XMAS }, error: null },
        pay: { data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 4900 }, error: null },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await user.click(cardRail())
      await applyCode(user, 'xmas')

      await screen.findByRole('button', { name: 'Remove' })
      expect(document.querySelector('.checkout-promo--applied')).toHaveTextContent('XMAS · $2 off')
      // The full $2 applies, so no line explaining a smaller saving.
      expect(screen.queryByText(/Codes come off the booking fee/)).not.toBeInTheDocument()
      expect(document.querySelector('.checkout-total__was')).toHaveTextContent('Was $51')
      expect(document.querySelector('.checkout-total__amount')).toHaveTextContent('$49')
      expect(continueToPayment()).toHaveTextContent('Pay $49 by card')
      expect(screen.queryByRole('button', { name: 'Add a promo code' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Show price breakdown' }))
      expect(screen.getByText('Promo XMAS')).toBeInTheDocument()

      await user.click(continueToPayment())
      await waitFor(() =>
        expect(supabase.functions.invoke).toHaveBeenCalledWith(
          'create-payment-intent',
          expect.objectContaining({ body: expect.objectContaining({ promo_code: 'XMAS' }) }),
        ),
      )
    })

    it('shows why a code was refused, and checks the format first', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: {
          data: { error: "That code doesn't exist. Check the spelling?", code: 'promo_unavailable' },
          error: { message: 'Edge Function returned a non-2xx status code' },
        },
        pay: { data: null, error: null },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await applyCode(user, 'x')
      expect(screen.getByText('Codes are 3 to 20 letters or numbers.')).toBeInTheDocument()

      await user.clear(screen.getByLabelText('Promo code'))
      await user.type(screen.getByLabelText('Promo code'), 'OLD1')
      await user.click(screen.getByRole('button', { name: 'Apply' }))
      expect(await screen.findByText("That code doesn't exist. Check the spelling?")).toBeInTheDocument()
    })

    it('drops the code if the server refuses it at pay', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: { data: { promo: XMAS }, error: null },
        pay: {
          data: { error: 'That code has been fully claimed.', code: 'promo_unavailable' },
          error: { message: 'Edge Function returned a non-2xx status code' },
        },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await user.click(cardRail())
      await applyCode(user, 'XMAS')
      await screen.findByRole('button', { name: 'Remove' })
      await user.click(continueToPayment())

      expect(await screen.findByText('That code has been fully claimed.')).toBeInTheDocument()
      expect(continueToPayment()).toHaveTextContent('Pay $51 by card')
    })

    it('says when a code takes nothing off this booking, and can be removed', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: { data: { promo: { ...XMAS, min_spend_cents: 10000 } }, error: null },
        pay: { data: null, error: null },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await applyCode(user, 'XMAS')
      expect(await screen.findByText(/Works on bookings from/)).toHaveTextContent('$100')

      await user.click(screen.getByRole('button', { name: 'Remove' }))
      expect(screen.queryByText(/Works on bookings from/)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Add a promo code' })).toBeInTheDocument()
    })

    it('says what a code really takes off when the booking fee caps it', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: { data: { promo: { ...XMAS, code: 'WELCOME10', amount_off_cents: 1000 } }, error: null },
        pay: { data: null, error: null },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await user.click(cardRail())
      await applyCode(user, 'WELCOME10')

      await screen.findByRole('button', { name: 'Remove' })
      expect(document.querySelector('.checkout-promo--applied')).toHaveTextContent('WELCOME10 · $3.89 off')
      expect(
        screen.getByText(/Codes come off the booking fee/),
      ).toHaveTextContent('Codes come off the booking fee, so $3.89 of the $10 applies here.')
      expect(continueToPayment()).toHaveTextContent('Pay $47.11 by card')
    })

    it('keeps the PayNow saving the same with a code, and takes the code off after it', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: { data: { promo: XMAS }, error: null },
        pay: { data: null, error: null },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await user.click(paynowRail())
      expect(paynowRail()).toHaveTextContent('Save $1.53')
      await applyCode(user, 'XMAS')
      await screen.findByRole('button', { name: 'Remove' })

      expect(paynowRail()).toHaveTextContent('Save $1.53')
      expect(continueToPayment()).toHaveTextContent('Pay $47.47 with PayNow')
      await user.click(screen.getByRole('button', { name: 'Show price breakdown' }))
      const rows = [...document.querySelectorAll('#price-breakdown .price-breakdown__row')].map((row) => row.textContent)
      expect(rows).toEqual(['$51 × 1 guest$51', 'PayNow saving (3%)−$1.53', 'Promo XMAS−$2'])
    })

    it('keeps Apply grey until there is a code, and Cancel closes the field', async () => {
      givenSignedIn()
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await user.click(screen.getByRole('button', { name: 'Add a promo code' }))
      expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled()
      await user.type(screen.getByLabelText('Promo code'), 'xm')
      expect(screen.getByLabelText('Promo code')).toHaveValue('XM')
      expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled()

      await user.click(screen.getByRole('button', { name: 'Apply' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Codes are 3 to 20 letters or numbers.')
      expect(screen.getByLabelText('Promo code')).toHaveAttribute('aria-invalid', 'true')

      await user.click(screen.getByRole('button', { name: 'Cancel promo code' }))
      expect(screen.queryByLabelText('Promo code')).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Add a promo code' }))
      expect(screen.getByLabelText('Promo code')).toHaveValue('')
    })

    it('says plainly when a code has no room to take anything off', async () => {
      givenSignedIn()
      givenPromoResponses({
        check: { data: { promo: { ...XMAS, amount_off_cents: null } }, error: null },
        pay: { data: null, error: null },
      })
      const { user } = renderPage()

      await user.click(await screen.findByRole('button', { name: 'Book' }))
      await applyCode(user, 'XMAS')
      expect(await screen.findByText("This code doesn't take anything off this booking.")).toBeInTheDocument()
    })
  })

  it('tracks the funnel and sends the first-touch source with the payment intent', async () => {
    currentAttribution.mockReturnValue({ source: 'instagram', medium: 'story', campaign: null })
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 5100 },
      error: null,
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledOnce())
    expect(supabase.functions.invoke.mock.calls[0][1].body.attribution).toEqual({
      source: 'instagram',
      medium: 'story',
      campaign: null,
    })
    const events = track.mock.calls.map(([name]) => name)
    expect(events).toEqual(
      expect.arrayContaining(['listing_viewed', 'checkout_started', 'payment_method_chosen']),
    )
    expect(track).toHaveBeenCalledWith(
      'payment_method_chosen',
      expect.objectContaining({ rail: 'card', guests: 1, total_cents: 5100 }),
    )
  })

  it('opens the payment panel with the amount returned by the server', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 5100 },
      error: null,
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByTestId('stripe-elements')).toBeInTheDocument()
    expect(screen.getByText('Total: $51')).toBeInTheDocument()
    expect(screen.getByTestId('payment-element')).toBeInTheDocument()
  })

  it('refuses to show the payment form when the server total differs from the page', async () => {
    givenSignedIn()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 9000 },
      error: null,
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByText('The price has changed. Please refresh.')).toBeInTheDocument()
    expect(screen.queryByTestId('stripe-elements')).not.toBeInTheDocument()
    expect(log).toHaveBeenCalledWith('checkout price mismatch', {
      shown: 5100,
      server: 9000,
    })
    expect(supabase.functions.invoke).toHaveBeenCalledWith('abandon-checkout', {
      body: { booking_id: 'booking-1' },
      headers: { Authorization: 'Bearer test-access-token' },
    })
    log.mockRestore()
  })

  it('reports a transport failure from the edge function', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByText('Failed to fetch')).toBeInTheDocument()
    expect(screen.queryByTestId('stripe-elements')).not.toBeInTheDocument()
  })

  it('shows Stripe’s actual error when create-payment-intent returns non-2xx', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: null,
      error: {
        message: 'Edge Function returned a non-2xx status code',
        context: {
          json: async () => ({ error: 'This host cannot take bookings yet.' }),
        },
      },
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByText('This host cannot take bookings yet.')).toBeInTheDocument()
  })

  it('switches the booking total to the PayNow price when that rail is chosen', async () => {
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(paynowRail()).toHaveAttribute('aria-checked', 'true')
    const total = () => document.querySelector('.checkout-total__amount')
    expect(document.querySelector('.detail-booking-card__price')).toHaveTextContent('$49.47')
    expect(total()).toHaveTextContent('$49.47')
    expect(continueToPayment()).toHaveTextContent('Pay $49.47 with PayNow')

    await user.click(cardRail())
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
    expect(document.querySelector('.detail-booking-card__price')).toHaveTextContent('$51')
    expect(total()).toHaveTextContent('$51')
    expect(continueToPayment()).toHaveTextContent('Pay $51 by card')

    await user.click(paynowRail())
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
    expect(total()).toHaveTextContent('$49.47')
    expect(paynowRail()).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Total, all in')).toBeInTheDocument()
    expect(screen.queryByText(/Booking fee included/)).not.toBeInTheDocument()

    // The breakdown opens on demand and shows the PayNow saving.
    const toggle = screen.getByRole('button', { name: 'Show price breakdown' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveTextContent('Hide price breakdown')
    const breakdown = document.getElementById('price-breakdown')
    expect(breakdown).toHaveTextContent('$51 × 1 guest')
    expect(within(breakdown).getByText('PayNow saving (3%)')).toBeInTheDocument()
    expect(within(breakdown).getByText('Booking fee included. Nothing extra at the door.')).toBeInTheDocument()
    await user.click(toggle)
    expect(document.getElementById('price-breakdown')).not.toBeInTheDocument()
  })

  it('reports a business error returned in the response body', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Not enough spots' }, error: null })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByText('Not enough spots')).toBeInTheDocument()
  })

  it('reports a response that carries no client secret', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({ data: { total_amount: 4500 }, error: null })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByText('Failed to start payment. Please try again.')).toBeInTheDocument()
  })

  it('asks the edge function for a PayNow intent when that rail is chosen', async () => {
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 4947 },
      error: null,
    })
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(paynowRail()).toHaveAttribute('aria-checked', 'true')
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
    await user.click(continueToPayment())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledOnce())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('create-payment-intent', {
      body: {
        session_id: 'session-7',
        guests_count: 1,
        payment_rail: 'paynow',
        addons: [],
        addon_note: null,
      },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })

  it('does not let a host book their own listing', async () => {
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    expect(await screen.findByRole('button', { name: 'Book' })).toBeDisabled()
    expect(
      screen.getByText('This is your own listing. Hosts cannot book their own sessions.')
    ).toBeInTheDocument()
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('offers a guest "Suggest a time" under the dates, but not the host', async () => {
    givenSignedIn(makeAuthSession({ user: { id: 'user-1' } }))
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: /None of these work\? Suggest a time/ }))
    expect(screen.getByText('Suggest a time')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send request' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Never mind' }))
    expect(screen.queryByRole('button', { name: 'Send request' })).not.toBeInTheDocument()
  })

  it('brings "Suggest a time" back when a ?book= return finds no such time', async () => {
    givenSignedIn(makeAuthSession({ user: { id: 'user-1' } }))
    renderPage('/listings/listing-1?book=gone-session')

    expect(await screen.findByRole('button', { name: /None of these work\? Suggest a time/ })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Confirm and pay/i })).not.toBeInTheDocument()
  })

  it('does not offer the host a date request on their own listing', async () => {
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    expect(await screen.findByRole('button', { name: 'Book' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Suggest a time/ })).not.toBeInTheDocument()
  })

  it('still lets a different signed-in guest book', async () => {
    givenSignedIn(makeAuthSession({ user: { id: 'user-1' } }))
    renderPage()

    expect(await screen.findByRole('button', { name: 'Book' })).toBeEnabled()
    expect(
      screen.queryByText('This is your own listing. Hosts cannot book their own sessions.')
    ).not.toBeInTheDocument()
  })

  it('shows the date request flow to guests when the host cannot take payments', async () => {
    givenListing(
      makeListing({
        users: { display_name: 'Mei', avatar_url: null, stripe_payouts_enabled: false },
      }),
    )
    givenSessions([makeSession()])
    givenSignedIn()
    renderPage()

    expect(await screen.findByText('No dates yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send request' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Book' })).not.toBeInTheDocument()
    expect(screen.queryByText('Pick a date, then a time')).not.toBeInTheDocument()
    expect(screen.queryByText(/still setting up payouts/)).not.toBeInTheDocument()
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('keeps dates for the host and points them to payout setup', async () => {
    givenListing(
      makeListing({
        users: { display_name: 'Mei', avatar_url: null, stripe_payouts_enabled: false },
      }),
    )
    givenSessions([makeSession()])
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    renderPage()

    expect(await screen.findByRole('button', { name: 'Book' })).toBeDisabled()
    expect(screen.getByText(/Guests can't book until your payouts are set up/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Set up payouts' })).toHaveAttribute(
      'href',
      '/u/host-1?tab=hosting',
    )
    expect(screen.queryByText(/still setting up payouts/)).not.toBeInTheDocument()
  })

  it('shows an $8 rail total without a thousands separator', async () => {
    givenListing(makeListing({ price_per_person: 550 }))
    givenSignedIn()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    expect(document.querySelector('.checkout-total__amount')).toHaveTextContent('$8')
    expect(document.querySelector('.checkout-total__amount .price__group')).toBeNull()
  })

  it('renders a $9,999 rail total with the comma in the body font', async () => {
    givenListing(makeListing({ price_per_person: 892768 }))
    givenSignedIn()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    expect(document.querySelector('.checkout-total__amount')).toHaveTextContent('$9,999')
    expect(document.querySelector('.checkout-total__amount .price__group')).toHaveTextContent(',')
  })

  it('hides the next-tier button when group pricing is off', async () => {
    givenListing(makeListing({ price_per_person: 2500, group_pricing: false }))
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 4 })])
    givenSignedIn()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(screen.queryByRole('button', { name: /Add 1 more/ })).not.toBeInTheDocument()
  })

  it('hides the next-tier button when only one seat remains', async () => {
    givenListing(makeListing({ price_per_person: 2500 }))
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 1 })])
    givenSignedIn()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(screen.queryByRole('button', { name: /Add 1 more/ })).not.toBeInTheDocument()
  })

  it('says the group price is applied once a friend joins, and updates the total', async () => {
    givenListing(makeListing({ price_per_person: 2500 }))
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 4 })])
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())

    expect(screen.queryByText(/per person/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add a friend and save $2' })).toBeInTheDocument()
    expect(continueToPayment()).toHaveTextContent('Pay $28 by card')

    await user.click(screen.getByRole('button', { name: 'Add a friend and save $2' }))
    expect(screen.getByText('Group price applied, you save $2')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add a friend/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add 1 more/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'More guests' }))
    await user.click(screen.getByRole('button', { name: 'More guests' }))
    expect(screen.getByText('Group price applied, you save $16')).toBeInTheDocument()
    expect(continueToPayment()).toHaveTextContent('Pay $96 by card')
    await user.click(paynowRail())
    expect(continueToPayment()).toHaveTextContent('Pay $94.08 with PayNow')
  })

  it('shows spots left under Guests only when the session is nearly full', async () => {
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 2 })])
    givenSignedIn()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(screen.getByText(/2 spots left in this session/)).toBeInTheDocument()
  })

  it('leaves out the spots line when there is plenty of room', async () => {
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 8 })])
    givenSignedIn()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(screen.queryByText(/in this session/)).not.toBeInTheDocument()
  })

  it('tells guests a friend saves before they pick a session', async () => {
    givenListing(makeListing({ price_per_person: 1500 }))
    givenSessions([makeSession({ id: 'session-7', spots_remaining: 4 })])
    renderPage()
    const friend = await screen.findByText('Bring a friend, save $4.')
    // the bring-a-friend fee waiver ended at launch, so no promise of a skipped fee
    expect(screen.getByText(/Booking together costs less than booking alone/)).toBeInTheDocument()
    expect(screen.queryByText(/Their seat skips/)).not.toBeInTheDocument()
    // Under "Pick a date, then a time", which is the section title on phones.
    expect(
      screen.getByText('Pick a date, then a time').compareDocumentPosition(friend) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('sends the chosen guest count to create-payment-intent', async () => {
    givenListing()
    givenSessions([makeSession({ id: 'session-7', starts_at: hoursFromNow(72), spots_remaining: 3 })])
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 9600 },
      error: null,
    })
    const { user } = renderPage()

    await screen.findByText(/spots left/)
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(screen.getByRole('button', { name: 'More guests' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledOnce())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('create-payment-intent', {
      body: {
        session_id: 'session-7',
        guests_count: 2,
        payment_rail: 'card',
        addons: [],
        addon_note: null,
      },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })

  it('links the booking terms and cancellation policy below the pay button', async () => {
    givenSignedIn()
    const { user } = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Book' }))

    const terms = screen.getByRole('link', { name: 'Booking terms' })
    expect(terms).toHaveAttribute('href', '/terms#part-3-booking')
    expect(screen.getByRole('link', { name: 'Cancellation Policy' })).toHaveAttribute(
      'href',
      '/cancellation-policy',
    )
    expect(
      continueToPayment().compareDocumentPosition(terms) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('ListingDetail checkout', () => {
  async function openCheckout() {
    givenListing()
    givenSessions([makeSession({ id: 'session-7' })])
    givenSignedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 5100 },
      error: null,
    })
    const utils = renderPage()
    await screen.findByText(/spots left/)
    await utils.user.click(await screen.findByRole('button', { name: 'Book' }))
    await utils.user.click(cardRail())
    await utils.user.click(continueToPayment())
    await screen.findByTestId('stripe-elements')
    return utils
  }

  it('shows a waiting state while the payment intent is created, including PayNow', async () => {
    givenListing()
    givenSessions([makeSession({ id: 'session-7' })])
    givenSignedIn()
    let release
    supabase.functions.invoke.mockImplementation((name) => {
      if (name !== 'create-payment-intent') return Promise.resolve({ data: null, error: null })
      return new Promise((resolve) => {
        release = () =>
          resolve({
            data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 5100 },
            error: null,
          })
      })
    })
    const { user } = renderPage()
    await screen.findByText(/spots left/)
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(cardRail())
    await user.click(continueToPayment())

    expect(await screen.findByRole('button', { name: 'Getting your payment ready' })).toBeDisabled()
    expect(cardRail()).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Confirm and pay' })).toBeInTheDocument()
    release()
    await screen.findByTestId('stripe-elements')
  })

  it('shows a waiting state while Stripe confirms the payment', async () => {
    let release
    stripe.instance.confirmPayment.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ error: null, paymentIntent: { status: 'succeeded' } })
        })
    )
    const { user } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    expect(await screen.findByRole('heading', { name: 'Confirming your payment' })).toBeInTheDocument()
    expect(screen.getByText(/Your payment goes through Stripe/)).toBeInTheDocument()
    release()
  })

  it('keeps PaymentElement mounted while confirmPayment is pending', async () => {
    let release
    stripe.instance.confirmPayment.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ error: null, paymentIntent: { status: 'succeeded' } })
        })
    )
    const { user } = await openCheckout()
    const paymentElement = screen.getByTestId('payment-element')

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    expect(await screen.findByRole('heading', { name: 'Confirming your payment' })).toBeInTheDocument()
    expect(screen.getByTestId('payment-element')).toBe(paymentElement)
    expect(screen.getByRole('button', { name: /^Pay \$/, hidden: true })).toBeDisabled()
    release()
  })

  it('keeps the same PaymentElement after a decline and shows the error', async () => {
    let release
    stripe.instance.confirmPayment.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ error: { message: 'Your card was declined.' } })
        })
    )
    const { user } = await openCheckout()
    const paymentElement = screen.getByTestId('payment-element')

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))
    expect(await screen.findByRole('heading', { name: 'Confirming your payment' })).toBeInTheDocument()
    expect(screen.getByTestId('payment-element')).toBe(paymentElement)

    release()

    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Confirming your payment' })).not.toBeInTheDocument()
    expect(screen.getByTestId('payment-element')).toBe(paymentElement)
  })

  it('confirms the payment without leaving the page when possible', async () => {
    const { user } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    expect(stripe.instance.confirmPayment).toHaveBeenCalledOnce()
    expect(stripe.instance.confirmPayment.mock.calls[0][0]).toMatchObject({
      redirect: 'if_required',
      confirmParams: {
        return_url: expect.stringContaining('/dashboard?booking=booking-1'),
      },
    })
  })

  it('sends the guest to the dashboard to wait for the webhook', async () => {
    const { user, currentPath, currentSearch } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    await waitFor(() => expect(currentPath()).toBe('/dashboard'))
    expect(currentSearch()).toBe('?booking=booking-1&payment=succeeded')
  })

  it('closes the unpaid checkout when the guest backs out', async () => {
    const { user } = await openCheckout()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByTestId('stripe-elements')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(supabase.functions.invoke).toHaveBeenCalledWith('abandon-checkout', {
        body: { booking_id: 'booking-1' },
        headers: { Authorization: 'Bearer test-access-token' },
      }),
    )
    expect(supabase.functions.invoke).not.toHaveBeenCalledWith(
      'cancel-booking',
      expect.anything(),
    )
  })

  it('stays on the listing when the guest cancels the payment', async () => {
    stripe.instance.confirmPayment.mockResolvedValue({
      error: null,
      paymentIntent: { status: 'canceled' },
    })
    const { user, currentPath } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    expect(
      await screen.findByText('Payment was not completed. You have not been charged.')
    ).toBeInTheDocument()
    expect(currentPath()).toBe('/listings/listing-1')
  })

  it('keeps the guest on the page and shows why the card was declined', async () => {
    stripe.instance.confirmPayment.mockResolvedValue({ error: { message: 'Your card was declined.' } })
    const { user, currentPath } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument()
    expect(currentPath()).toBe('/listings/listing-1')
  })

  it('leaves the booking open after a decline, so another card on the same form pays for it', async () => {
    stripe.instance.confirmPayment.mockResolvedValueOnce({
      error: { message: 'Your card was declined.', payment_intent: { status: 'requires_payment_method' } },
    })
    const { user, currentPath } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))
    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument()
    expect(supabase.functions.invoke).not.toHaveBeenCalledWith('abandon-checkout', expect.anything())

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))
    await waitFor(() => expect(currentPath()).toBe('/dashboard'))
    expect(stripe.instance.confirmPayment).toHaveBeenCalledTimes(2)
  })

  it('says a checkout left open too long timed out, and closes it', async () => {
    stripe.instance.confirmPayment.mockResolvedValue({
      error: {
        message: 'You cannot confirm this PaymentIntent because it has a status of canceled.',
        payment_intent: { status: 'canceled' },
      },
    })
    const { user } = await openCheckout()

    await user.click(screen.getByRole('button', { name: /^Pay \$/ }))

    expect(
      await screen.findByText('This checkout timed out. You have not been charged. Tap Cancel and book again.'),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(supabase.functions.invoke).toHaveBeenCalledWith(
        'abandon-checkout',
        expect.objectContaining({ body: { booking_id: 'booking-1' } }),
      ),
    )
  })

  it('closes the payment panel when the guest backs out', async () => {
    const { user } = await openCheckout()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByTestId('stripe-elements')).not.toBeInTheDocument()
    expect(stripe.instance.confirmPayment).not.toHaveBeenCalled()
  })
})

const BLOOMS = {
  id: 'addon-blooms',
  name: 'Premium blooms',
  description: 'A better bunch',
  price_cents: 1500,
  unit: 'person',
  session_limit: 4,
  photo_url: null,
  position: 0,
  is_active: true,
}

const WRAP = {
  id: 'addon-wrap',
  name: 'Gift wrap',
  description: '',
  price_cents: 800,
  unit: 'booking',
  session_limit: null,
  photo_url: null,
  position: 1,
  is_active: true,
}

function givenAddons(addons, remaining = []) {
  supabase.__on('listing_addons', 'select', { data: addons, error: null })
  const reviews = supabase.rpc.getMockImplementation()
  supabase.rpc.mockImplementation(async (name, args) => {
    if (name === 'session_addon_remaining') return { data: remaining, error: null }
    if (typeof reviews === 'function') return reviews(name, args)
    return { data: null, error: null }
  })
}

describe('ListingDetail add-ons', () => {
  beforeEach(() => {
    givenListing(makeListing({ users: { display_name: 'Mei', stripe_payouts_enabled: true } }))
    givenSessions([makeSession({ id: 'session-7', starts_at: hoursFromNow(72), spots_remaining: 4 })])
    givenReviews([])
    givenSignedIn()
  })

  it('hides Add a little extra when the listing has no add-ons', async () => {
    givenAddons([])
    renderPage()
    await screen.findByText(/spots left/)
    expect(screen.queryByRole('heading', { name: 'Add a little extra' })).not.toBeInTheDocument()
  })

  it('lists add-ons like a menu after the dates', async () => {
    givenAddons([BLOOMS, { ...WRAP, photo_url: 'https://cdn.example/wrap.jpg' }])
    renderPage()
    const section = (
      await screen.findByRole('heading', { name: 'Add a little extra' })
    ).closest('section')
    expect(within(section).getByText('Optional. Pick any of these when you book.')).toBeInTheDocument()
    // After the booking card in the page, so on phones the dates come first.
    expect(
      document.getElementById('booking').compareDocumentPosition(section) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    const [blooms, wrap] = within(section).getAllByRole('listitem')
    expect(within(blooms).getByText('Premium blooms')).toBeInTheDocument()
    expect(within(blooms).getByText('+$17')).toBeInTheDocument()
    expect(within(blooms).getByText('per person')).toBeInTheDocument()
    expect(within(blooms).getByText('A better bunch')).toBeInTheDocument()
    expect(within(blooms).getByText('4 per session')).toBeInTheDocument()
    // No photo: an icon tile picked from the name, never an empty or spinning one.
    expect(blooms.querySelector('.extras-menu__thumb--empty svg')).toBeInTheDocument()

    expect(within(wrap).getByText('+$9')).toBeInTheDocument()
    expect(within(wrap).getByText('once per group')).toBeInTheDocument()
    expect(within(wrap).queryByText(/per session/)).not.toBeInTheDocument()
    expect(wrap.querySelector('img.extras-menu__thumb')).toHaveAttribute(
      'src',
      expect.stringContaining('wrap.jpg'),
    )
  })

  const extrasRow = () => screen.getByRole('button', { name: /^Make it extra/ })

  it('draws the same add-on icon on the page and in the checkout panel', async () => {
    givenAddons([BLOOMS, WRAP])
    const { user } = renderPage()
    const section = (
      await screen.findByRole('heading', { name: 'Add a little extra' })
    ).closest('section')
    const pageIcons = [...section.querySelectorAll('.extras-menu__thumb--empty svg')].map(
      (svg) => svg.innerHTML,
    )
    expect(pageIcons).toHaveLength(2)

    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(extrasRow())
    const panel = screen.getByRole('dialog', { name: 'Make it extra' })
    const panelIcons = [...panel.querySelectorAll('.extras-card__thumb--empty svg')].map(
      (svg) => svg.innerHTML,
    )
    expect(panelIcons).toEqual(pageIcons)
  })

  it('shows the extras as one row that opens a panel', async () => {
    givenAddons([BLOOMS, WRAP], [{ addon_id: 'addon-blooms', remaining: 2 }])
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))

    expect(extrasRow()).toHaveTextContent('Optional · Premium blooms, Gift wrap')
    expect(extrasRow()).toHaveTextContent('from $9')
    expect(extrasRow()).toHaveAttribute('aria-haspopup', 'dialog')
    expect(screen.queryByRole('button', { name: 'More Premium blooms' })).not.toBeInTheDocument()

    await user.click(extrasRow())
    const panel = screen.getByRole('dialog', { name: 'Make it extra' })
    expect(panel.parentElement.parentElement).toBe(document.body)
    expect(screen.getByRole('button', { name: 'Close extras' })).toHaveFocus()
    expect(within(panel).getByText('2 left this session')).toBeInTheDocument()
    expect(within(panel).getByText('$17 per person')).toBeInTheDocument()
    expect(within(panel).getByText('$9 once per group')).toBeInTheDocument()

    await user.click(within(panel).getByRole('button', { name: 'Add Premium blooms' }))
    expect(within(panel).getByText('For how many of you?')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'More Premium blooms' })).toBeDisabled()
    await user.click(within(panel).getByRole('button', { name: 'Add Gift wrap' }))
    expect(within(panel).getByRole('button', { name: 'Add Gift wrap' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(panel).getByRole('button', { name: /^Add to booking · \+\$26$/ })).toBeInTheDocument()
    // Nothing reaches the checkout until the guest confirms.
    expect(extrasRow()).toHaveTextContent('from $9')

    await user.click(within(panel).getByRole('button', { name: /^Add to booking/ }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(extrasRow()).toHaveTextContent('Premium blooms × 1, Gift wrap × 1')
    expect(extrasRow()).toHaveTextContent('+$26')
    expect(extrasRow()).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Show price breakdown' }))
    expect(screen.getByText('Premium blooms × 1')).toBeInTheDocument()
    expect(screen.getByText('Gift wrap × 1')).toBeInTheDocument()
  })

  it('drops what was picked in the panel when it is closed without adding', async () => {
    givenAddons([BLOOMS])
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(extrasRow())
    await user.click(screen.getByRole('button', { name: 'Add Premium blooms' }))
    // The stepper replaces Add, so focus moves into it rather than falling out of the panel.
    expect(screen.getByRole('button', { name: 'Fewer Premium blooms' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(extrasRow()).toHaveTextContent('from $17')

    await user.click(extrasRow())
    await user.click(screen.getByRole('button', { name: 'Close extras' }))
    expect(extrasRow()).not.toHaveTextContent('×')
  })

  it('takes a per-person add-on back to zero and says Done with nothing picked', async () => {
    givenAddons([BLOOMS])
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(extrasRow())
    await user.click(screen.getByRole('button', { name: 'Add Premium blooms' }))
    await user.click(screen.getByRole('button', { name: 'Fewer Premium blooms' }))
    expect(screen.getByRole('button', { name: 'Add Premium blooms' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(extrasRow()).toHaveTextContent('from $17')
  })

  it('closes the panel when the backdrop is clicked', async () => {
    givenAddons([BLOOMS])
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(extrasRow())
    await user.click(document.querySelector('.extras-sheet'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('clamps a per-person add-on when the guest count drops', async () => {
    givenAddons([BLOOMS])
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(screen.getByRole('button', { name: 'More guests' }))
    await user.click(extrasRow())
    await user.click(screen.getByRole('button', { name: 'Add Premium blooms' }))
    await user.click(screen.getByRole('button', { name: 'More Premium blooms' }))
    await user.click(screen.getByRole('button', { name: /^Add to booking/ }))
    expect(extrasRow()).toHaveTextContent('Premium blooms × 2')

    await user.click(screen.getByRole('button', { name: 'Fewer guests' }))
    expect(extrasRow()).toHaveTextContent('Premium blooms × 1')
  })

  it('opens the note for the host from a link', async () => {
    givenAddons([])
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(screen.queryByLabelText(/Note for Mei/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add a note for Mei' }))
    expect(screen.getByLabelText(/Note for Mei/)).toHaveFocus()
    expect(screen.getByText('Mei sees this with your booking.')).toBeInTheDocument()

    await user.type(screen.getByLabelText(/Note for Mei/), 'Left-handed')
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.queryByLabelText(/Note for Mei/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add a note for Mei' }))
    expect(screen.getByLabelText(/Note for Mei/)).toHaveValue('')
  })

  it('sends picked add-ons and the note with the combined total', async () => {
    givenAddons([BLOOMS])
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 6800 },
      error: null,
    })
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    await user.click(screen.getByRole('button', { name: /^Make it extra/ }))
    await user.click(screen.getByRole('button', { name: 'Add Premium blooms' }))
    await user.click(screen.getByRole('button', { name: /^Add to booking/ }))
    await user.click(screen.getByRole('button', { name: 'Add a note for Mei' }))
    await user.type(screen.getByLabelText(/Note for Mei/), 'For Alex')
    await user.click(cardRail())
    await user.click(continueToPayment())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledOnce())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('create-payment-intent', {
      body: {
        session_id: 'session-7',
        guests_count: 1,
        payment_rail: 'card',
        addons: [{ id: 'addon-blooms', quantity: 1 }],
        addon_note: 'For Alex',
      },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })

  it('always sends a note even when no add-ons are picked', async () => {
    givenAddons([])
    supabase.functions.invoke.mockResolvedValue({
      data: { clientSecret: 'cs_test_1', booking_id: 'booking-1', total_amount: 5100 },
      error: null,
    })
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Book' }))
    expect(screen.queryByRole('heading', { name: 'Add a little extra' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Make it extra/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add a note for Mei' }))
    expect(screen.getByText('Mei sees this with your booking.')).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Note for Mei/), 'Running late')
    await user.click(cardRail())
    await user.click(continueToPayment())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledOnce())
    expect(supabase.functions.invoke).toHaveBeenCalledWith('create-payment-intent', {
      body: {
        session_id: 'session-7',
        guests_count: 1,
        payment_rail: 'card',
        addons: [],
        addon_note: 'Running late',
      },
      headers: { Authorization: 'Bearer test-access-token' },
    })
  })
})

describe('ListingDetail booking cutoff', () => {
  it('retries the listing without booking_cutoff_hours when the column is missing', async () => {
    let selects = 0
    supabase.__on('listings', 'select', () => {
      selects += 1
      if (selects === 1) {
        return { data: null, error: { message: 'column listings.booking_cutoff_hours does not exist' } }
      }
      return { data: makeListing({ users: { stripe_payouts_enabled: true } }), error: null }
    })
    givenSessions([makeSession()])
    givenReviews([])
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Learn latte art with me', level: 1 })).toBeInTheDocument()
    expect(selects).toBeGreaterThanOrEqual(2)
  })

  it('hides a session inside the cutoff from guests and shows the next one they can book', async () => {
    givenListing(makeListing({ booking_cutoff_hours: 48, users: { stripe_payouts_enabled: true } }))
    givenSessions([
      makeSession({ id: 'session-soon', starts_at: hoursFromNow(24), spots_remaining: 8 }),
      makeSession({ id: 'session-later', starts_at: hoursFromNow(72), spots_remaining: 4 }),
    ])
    givenReviews([])
    renderPage()

    expect(await screen.findByRole('button', { name: 'Book' })).toBeEnabled()
    expect(screen.getAllByRole('button', { name: 'Book' })).toHaveLength(1)
    expect(screen.queryByText('Booking closed')).not.toBeInTheDocument()
    expect(screen.queryByText('8 spots')).not.toBeInTheDocument()
  })

  it('opens on next month when the only date left this month is inside the cutoff', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T09:00:00Z'))
    try {
      givenListing(makeListing({ booking_cutoff_hours: 48, users: { stripe_payouts_enabled: true } }))
      givenSessions([
        makeSession({ id: 'session-soon', starts_at: hoursFromNow(24), spots_remaining: 8 }),
        makeSession({ id: 'session-later', starts_at: hoursFromNow(72), spots_remaining: 4 }),
      ])
      givenReviews([])
      renderPage()

      expect(await screen.findByRole('button', { name: 'Book' })).toBeEnabled()
      expect(screen.getByText('January 2027')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('still shows the host their own session inside the cutoff as Booking closed', async () => {
    givenSignedIn(makeAuthSession({ user: { id: 'host-1' } }))
    givenListing(makeListing({ booking_cutoff_hours: 3, users: { stripe_payouts_enabled: true } }))
    givenSessions([makeSession({ id: 'session-soon', starts_at: hoursFromNow(2), spots_remaining: 4 })])
    givenReviews([])
    renderPage()

    expect(await screen.findByText('Booking closed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Book' })).not.toBeInTheDocument()
  })
})

describe('ListingDetail session types', () => {
  const TYPES = [
    { id: 't1', listing_id: 'listing-1', name: 'Hand-tied bouquet', description: 'Take one home.', photo_url: null, position: 0, is_active: true },
    { id: 't2', listing_id: 'listing-1', name: 'Table centrepiece', description: '', photo_url: null, position: 1, is_active: true },
    { id: 't3', listing_id: 'listing-1', name: 'Old wreath', description: '', photo_url: null, position: 2, is_active: false },
  ]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T02:00:00Z'))
    givenListing(makeListing({ users: { display_name: 'Mei', stripe_payouts_enabled: true } }))
    givenSessions([
      makeSession({ id: 's1', starts_at: hoursFromNow(48), spots_remaining: 4, type_id: 't1' }),
      makeSession({ id: 's2', starts_at: hoursFromNow(50), spots_remaining: 4, type_id: 't2' }),
      makeSession({ id: 's3', starts_at: hoursFromNow(52), spots_remaining: 4, type_id: 't3' }),
    ])
    givenReviews([])
    supabase.__on('listing_session_types', 'select', { data: TYPES, error: null })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const classNames = () => [...document.querySelectorAll('.session-card__type')].map((node) => node.textContent)

  it('shows the classes as cards and books them on the same calendar as any listing', async () => {
    renderPage()
    expect(await screen.findByRole('heading', { name: "Pick what you'll make" })).toBeInTheDocument()
    expect(screen.getByText('2 classes · same price')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Hand-tied bouquet' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Old wreath' })).not.toBeInTheDocument()
    expect(screen.queryByText('Pick a date, then a time')).not.toBeInTheDocument()
    expect(screen.getByText('Same price for every class.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "What you'll make: Any of 2 classes" })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: 'Thu, 12 Nov · 3 sessions' })).toBeInTheDocument()
    expect(document.querySelector('.detail-calendar')).toBeInTheDocument()
    expect(screen.getByText('November 2026')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /12 Nov.*3 sessions/ })).toHaveAttribute('aria-pressed', 'true')
    // Removed classes still name their dates, and every time has its own Book.
    expect(classNames()).toEqual(['Hand-tied bouquet', 'Table centrepiece', 'Old wreath'])
    expect(screen.getAllByRole('button', { name: 'Book' })).toHaveLength(3)
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  })

  it('opens on the next month that has dates, never an empty one', async () => {
    givenSessions([makeSession({ id: 's9', starts_at: hoursFromNow(24 * 30), spots_remaining: 4, type_id: 't2' })])
    renderPage()

    expect(await screen.findByText('December 2026')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Book' })).toBeInTheDocument()
    expect(screen.queryByText(/No .*sessions in/)).not.toBeInTheDocument()
  })

  const times = () => document.querySelectorAll('.session-card').length
  const classField = () => screen.getByRole('button', { name: /^What you'll make/ })

  it("keeps the class cards and the What you'll make field as one choice", async () => {
    const { user } = renderPage()
    await waitFor(() => expect(classNames()).toHaveLength(3))

    await user.click(classField())
    const list = screen.getByRole('dialog', { name: "What you'll make" })
    expect(within(list).getByRole('button', { name: /^Any class/ })).toHaveAttribute('aria-pressed', 'true')
    expect(within(list).getByRole('button', { name: /^Table centrepiece/ })).toHaveTextContent('1 date · next Thu 12 Nov')
    await user.click(within(list).getByRole('button', { name: /^Table centrepiece/ }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(classField()).toHaveAccessibleName("What you'll make: Table centrepiece")
    expect(classField()).toHaveFocus()
    // A picked class isn't repeated on its times.
    expect(times()).toBe(1)
    expect(classNames()).toEqual([])
    expect(screen.getByRole('button', { name: 'Showing Table centrepiece dates' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await user.click(screen.getByRole('button', { name: 'Show every class' }))
    expect(times()).toBe(3)
    expect(classField()).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'See Hand-tied bouquet dates' }))
    expect(times()).toBe(1)
    expect(classField()).toHaveAccessibleName("What you'll make: Hand-tied bouquet")
  })

  it('closes the list with Escape or a tap outside, keeping the choice', async () => {
    const { user } = renderPage()
    await waitFor(() => expect(classNames()).toHaveLength(3))

    await user.click(classField())
    expect(screen.getByRole('dialog', { name: "What you'll make" })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(classField()).toHaveFocus()

    await user.click(classField())
    await user.click(document.querySelector('.pick-backdrop'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(classField())
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(times()).toBe(3)
  })

  it("jumps to a class's next month when this month has none of its dates", async () => {
    givenSessions([
      makeSession({ id: 's1', starts_at: hoursFromNow(48), spots_remaining: 4, type_id: 't1' }),
      makeSession({ id: 's2', starts_at: hoursFromNow(24 * 30), spots_remaining: 4, type_id: 't2' }),
    ])
    const { user } = renderPage()
    expect(await screen.findByText('November 2026')).toBeInTheDocument()
    await waitFor(() => expect(classNames()).toEqual(['Hand-tied bouquet']))

    await user.click(classField())
    await user.click(screen.getByRole('button', { name: /^Table centrepiece/ }))
    expect(await screen.findByText('December 2026')).toBeInTheDocument()
    await waitFor(() => expect(times()).toBe(1))
  })

  it("books one of the day's times from its own Book button", async () => {
    givenSignedIn()
    const { user } = renderPage()
    await waitFor(() => expect(classNames()).toHaveLength(3))

    await user.click(screen.getAllByRole('button', { name: 'Book' })[1])
    expect(await screen.findByRole('button', { name: 'Add a note for Mei' })).toBeInTheDocument()
  })

  it('reads sessions without type_id before 00056', async () => {
    supabase.__on('listing_session_types', 'select', {
      data: null,
      error: { code: 'PGRST205', message: "Could not find the table 'public.listing_session_types'" },
    })
    let first = true
    const rows = [makeSession({ id: 's1', starts_at: hoursFromNow(48), spots_remaining: 4 })]
    supabase.__on('sessions', 'select', (call) => {
      const columns = call.chain.find((step) => step.method === 'select')?.args[0] ?? ''
      if (columns.includes('type_id') && first) {
        first = false
        return { data: null, error: { code: '42703', message: 'column sessions.type_id does not exist' } }
      }
      return { data: rows, error: null }
    })
    renderPage()
    expect(await screen.findByRole('button', { name: 'Book' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: "Pick what you'll make" })).not.toBeInTheDocument()
  })
})

describe('ListingDetail with several places and classes (00059)', () => {
  const PLACES = [
    { id: 'loc-a', listing_id: 'listing-1', label: 'Thomson studio', area: 'Bishan', position: 0, is_active: true },
    { id: 'loc-b', listing_id: 'listing-1', label: 'Bedok North studio', area: 'Bedok', position: 1, is_active: true },
  ]
  const TYPES = [
    { id: 't1', listing_id: 'listing-1', name: 'Wheel-thrown mug', description: '', photo_url: null, position: 0, is_active: true },
    { id: 't2', listing_id: 'listing-1', name: 'Hand-built plate', description: '', photo_url: null, position: 1, is_active: true },
  ]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T02:00:00Z'))
    givenListing(makeListing({ users: { display_name: 'Rachel', stripe_payouts_enabled: true } }))
    givenSessions([
      makeSession({ id: 's1', starts_at: hoursFromNow(48), spots_remaining: 4, type_id: 't1', location_id: 'loc-a' }),
      makeSession({ id: 's2', starts_at: hoursFromNow(50), spots_remaining: 4, type_id: 't1', location_id: 'loc-b' }),
      makeSession({ id: 's3', starts_at: hoursFromNow(52), spots_remaining: 1, type_id: 't2', location_id: 'loc-b' }),
    ])
    givenReviews([])
    supabase.__on('listing_session_types', 'select', { data: TYPES, error: null })
    supabase.__on('listing_locations', 'select', { data: PLACES, error: null })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const times = () => document.querySelectorAll('.session-card').length
  const placeLines = () => [...document.querySelectorAll('.session-card__place')].map((node) => node.textContent)
  const whereField = () => screen.getByRole('button', { name: /^Where:/ })
  const classField = () => screen.getByRole('button', { name: /^What you'll make:/ })

  it('opens Confirm and pay for the chosen time after log in, on a listing with classes and places', async () => {
    givenSignedIn()
    renderPage('/listings/listing-1?book=s3')
    expect(await screen.findByRole('heading', { name: /Confirm and pay/i }, { timeout: 3000 })).toBeInTheDocument()
  })

  it('starts on every place and class, each time naming both', async () => {
    renderPage()
    expect(await screen.findByRole('button', { name: 'Where: Any place · Bishan or Bedok' })).toBeInTheDocument()
    expect(classField()).toHaveAccessibleName("What you'll make: Any of 2 classes")
    expect(screen.getByText('Same price at every place and class.')).toBeInTheDocument()
    await waitFor(() => expect(times()).toBe(3))
    expect(placeLines()).toEqual(['Thomson studio · Bishan', 'Bedok North studio · Bedok', 'Bedok North studio · Bedok'])
    expect(screen.getByText('10:00 – 11:30 am')).toBeInTheDocument()
  })

  it('greys classes that run elsewhere, and picking one shows every place again', async () => {
    const { user } = renderPage()
    await waitFor(() => expect(times()).toBe(3))

    await user.click(whereField())
    const places = screen.getByRole('dialog', { name: 'Where' })
    expect(within(places).getByRole('button', { name: /^Any place/ })).toHaveTextContent('3 dates · next Thu 12 Nov')
    expect(within(places).getByRole('button', { name: /^Bedok North studio/ })).toHaveTextContent(
      'Bedok · 2 dates · next Thu 12 Nov',
    )
    expect(within(places).getByText("Same price at every place. You get the exact address once you've booked.")).toBeInTheDocument()
    await user.click(within(places).getByRole('button', { name: /^Thomson studio/ }))

    expect(whereField()).toHaveAccessibleName('Where: Thomson studio, Bishan')
    expect(times()).toBe(1)
    expect(placeLines()).toEqual([])
    expect([...document.querySelectorAll('.session-card__type')].map((node) => node.textContent)).toEqual([
      'Wheel-thrown mug',
    ])

    await user.click(classField())
    const classes = screen.getByRole('dialog', { name: "What you'll make" })
    expect(within(classes).getByText('Classes at Bishan')).toBeInTheDocument()
    const plate = within(classes).getByRole('button', { name: /^Hand-built plate/ })
    expect(plate).toHaveClass('pick-option--greyed')
    expect(plate).toHaveTextContent('Only at Bedok')
    expect(
      within(classes).getByText("Greyed classes don't run at Bishan. Picking one shows every place again."),
    ).toBeInTheDocument()
    await user.click(plate)

    expect(whereField()).toHaveAccessibleName('Where: Any place · Bishan or Bedok')
    expect(classField()).toHaveAccessibleName("What you'll make: Hand-built plate")
    expect(times()).toBe(1)
    expect(placeLines()).toEqual(['Bedok North studio · Bedok'])

    await user.click(whereField())
    const again = screen.getByRole('dialog', { name: 'Where' })
    expect(within(again).getByRole('button', { name: /^Thomson studio/ })).toHaveTextContent('No Hand-built plate here')
    expect(
      within(again).getByText("Greyed places don't run Hand-built plate. Picking one shows every class again."),
    ).toBeInTheDocument()
    await user.click(within(again).getByRole('button', { name: /^Thomson studio/ }))
    expect(classField()).toHaveAccessibleName("What you'll make: Any of 2 classes")
    expect(times()).toBe(1)
  })

  it('fills the same fields from the class cards and the places list', async () => {
    const { user } = renderPage()
    await waitFor(() => expect(times()).toBe(3))
    expect(screen.getByText('2 dates · next Thu 12 Nov · Bishan and Bedok')).toBeInTheDocument()
    expect(screen.getByText('1 date · next Thu 12 Nov · Bedok only')).toBeInTheDocument()
    expect(screen.getByText('Bedok · 2 dates · next Thu 12 Nov')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'See dates at Bedok North studio · Bedok' }))
    expect(whereField()).toHaveAccessibleName('Where: Bedok North studio, Bedok')
    expect(screen.getByRole('button', { name: 'Showing dates at Bedok North studio · Bedok' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(times()).toBe(2)

    await user.click(screen.getByRole('button', { name: 'Show every place' }))
    expect(times()).toBe(3)
    expect(whereField()).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'See Hand-built plate dates' }))
    expect(classField()).toHaveAccessibleName("What you'll make: Hand-built plate")
    expect(times()).toBe(1)
  })
})

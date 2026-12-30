import userEvent from '@testing-library/user-event'
import { screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminListings from './AdminListings'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'
import { makeAuthSession } from '../test/fixtures'

vi.mock('../lib/supabase')

function makeListing(overrides = {}) {
  return {
    id: 'listing-1',
    title: 'Latte art for beginners',
    description: 'Pour hearts and tulips on your own flat white.',
    category: 'Food',
    area: 'Tiong Bahru',
    price_per_person: 4500,
    duration_mins: 90,
    photo_urls: ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'],
    whats_provided: ['Milk', 'Espresso'],
    what_to_bring: ['Apron'],
    review_status: 'pending',
    review_note: null,
    review_requested_at: '2026-10-23T02:00:00.000Z',
    host: {
      id: 'host-1',
      name: 'Mei Ling',
      email: 'mei@example.com',
      verification_method: 'singpass',
      verified_name: 'TAN MEI LING',
      teaching_plan: null,
    },
    ...overrides,
  }
}

function givenQueue(listings, { reviewResult } = {}) {
  supabase.functions.invoke.mockImplementation(async (name, options) => {
    if (name !== 'admin-listings') return { data: null, error: null }
    if (options?.body?.action === 'list') return { data: { listings }, error: null }
    if (options?.body?.action === 'review') return reviewResult ?? { data: { ok: true }, error: null }
    return { data: null, error: null }
  })
}

function reviewCalls() {
  return supabase.functions.invoke.mock.calls.filter(([, options]) => options?.body?.action === 'review')
}

function renderPage() {
  return renderWithRouter(<AdminListings />, { route: '/admin/listings', path: '/admin/listings' })
}

function cardFor(title) {
  return screen.getByText(title).closest('article')
}

beforeEach(() => {
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({
    data: { session: makeAuthSession({ user: { id: 'admin-1' } }) },
    error: null,
  })
})

describe('Listings at the same time (00078)', () => {
  it('switches a host on and says how many dates came back', async () => {
    const calls = []
    supabase.functions.invoke.mockImplementation(async (_name, { body }) => {
      calls.push(body)
      if (body.action === 'list') return { data: { listings: [] }, error: null }
      if (body.action === 'parallel_hosts') {
        return { data: { hosts: [{ id: 'h1', name: 'Two Brands', listings: ['Beads', 'Charms'], on: false }] }, error: null }
      }
      return { data: { ok: true, on: body.on, changed: 3 }, error: null }
    })
    const user = userEvent.setup()
    renderPage()
    const toggle = await screen.findByRole('switch', { name: 'Two Brands can run listings at the same time' })
    expect(toggle).not.toBeChecked()
    expect(screen.getByText('Beads · Charms')).toBeInTheDocument()
    await user.click(toggle)
    expect(await screen.findByText('Two Brands can run listings at the same time. 3 dates came back.')).toBeInTheDocument()
    expect(toggle).toBeChecked()
    expect(calls).toContainEqual({ action: 'set_parallel', host_id: 'h1', on: true })
  })

  it('stays off when it could not save', async () => {
    supabase.functions.invoke.mockImplementation(async (_name, { body }) => {
      if (body.action === 'list') return { data: { listings: [] }, error: null }
      if (body.action === 'parallel_hosts') {
        return { data: { hosts: [{ id: 'h1', name: 'Two Brands', listings: ['Beads', 'Charms'], on: false }] }, error: null }
      }
      return { data: { error: 'host not found' }, error: null }
    })
    const user = userEvent.setup()
    renderPage()
    const toggle = await screen.findByRole('switch', { name: /Two Brands/ })
    await user.click(toggle)
    expect(await screen.findByText('host not found')).toBeInTheDocument()
    expect(toggle).not.toBeChecked()
  })
})

describe('AdminListings', () => {
  it('does not claim the queue is empty when it failed to load', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Unauthorized' }, error: null })
    renderPage()

    expect(await screen.findByText('Unauthorized')).toBeInTheDocument()
    expect(screen.queryByText('Nothing waiting for review.')).not.toBeInTheDocument()
  })

  it('shows everything a reviewer needs on one card', async () => {
    givenQueue([makeListing()])
    renderPage()

    expect(await screen.findByText('Latte art for beginners')).toBeInTheDocument()
    const card = cardFor('Latte art for beginners')
    expect(within(card).getByText('Food · Tiong Bahru · S$45 per person · 1.5 hr')).toBeInTheDocument()
    expect(within(card).getByText('Pour hearts and tulips on your own flat white.')).toBeInTheDocument()
    expect(within(card).getByText('Provided: Milk, Espresso')).toBeInTheDocument()
    expect(within(card).getByText('What to bring: Apron')).toBeInTheDocument()
    expect(within(card).queryByText('Add-ons')).not.toBeInTheDocument()
    expect(within(card).getByText(/Singpass: TAN MEI LING/)).toBeInTheDocument()
    expect(within(card).getAllByRole('img')).toHaveLength(2)
    const [, options] = supabase.functions.invoke.mock.calls[0]
    expect(options.headers.Authorization).toMatch(/^Bearer /)
  })

  it('shows active add-ons with host and guest prices', async () => {
    givenQueue([
      makeListing({
        addons: [
          {
            name: 'Take-home kit',
            description: 'Your own set of tools.',
            price_cents: 1500,
            unit: 'person',
            photo_url: 'https://cdn.test/kit.jpg',
          },
          {
            name: 'Birthday surprise',
            description: '',
            price_cents: 800,
            unit: 'booking',
            photo_url: null,
          },
        ],
      }),
    ])
    renderPage()

    await screen.findByText('Latte art for beginners')
    const card = cardFor('Latte art for beginners')
    expect(within(card).getByText('Add-ons')).toBeInTheDocument()
    expect(within(card).getByText('Take-home kit')).toBeInTheDocument()
    expect(within(card).getByText('Your own set of tools.')).toBeInTheDocument()
    expect(within(card).getByText(/Per person · host S\$15 · guests S\$17/)).toBeInTheDocument()
    expect(within(card).getByText('Birthday surprise')).toBeInTheDocument()
    expect(within(card).getByText(/Per booking · host S\$8 · guests S\$9/)).toBeInTheDocument()
    expect(card.querySelector('.listing-review__addon-photo')).toHaveAttribute(
      'src',
      'https://cdn.test/kit.jpg',
    )
  })

  it('says when nothing is waiting', async () => {
    givenQueue([])
    renderPage()

    expect(await screen.findByText('Nothing waiting for review.')).toBeInTheDocument()
  })

  it('shows an upload-verified host and what they said they would teach', async () => {
    givenQueue([
      makeListing({
        photo_urls: [],
        whats_provided: [],
        host: { ...makeListing().host, verification_method: 'manual', teaching_plan: 'Coffee' },
      }),
    ])
    renderPage()

    await screen.findByText('Latte art for beginners')
    const card = cardFor('Latte art for beginners')
    expect(within(card).getByText(/Verified by ID upload/)).toBeInTheDocument()
    expect(within(card).getByText('Coffee')).toBeInTheDocument()
    expect(within(card).getByText('No photos')).toBeInTheDocument()
  })

  it('approves a listing and takes it off the queue', async () => {
    givenQueue([makeListing()])
    const { user } = renderPage()
    await screen.findByText('Latte art for beginners')

    await user.click(screen.getByRole('button', { name: 'Approve and go live' }))

    expect(
      await screen.findByText('"Latte art for beginners" is live. Mei Ling has been emailed.')
    ).toBeInTheDocument()
    expect(reviewCalls()[0][1].body).toEqual({
      action: 'review',
      listing_id: 'listing-1',
      decision: 'approved',
      note: undefined,
    })
    expect(screen.queryByRole('button', { name: 'Approve and go live' })).not.toBeInTheDocument()
  })

  it('needs a note before asking for a change', async () => {
    givenQueue([makeListing()])
    const { user } = renderPage()
    await screen.findByText('Latte art for beginners')

    await user.click(screen.getByRole('button', { name: 'Ask for a change' }))

    expect(
      await screen.findByText('Write the change you need before sending "Latte art for beginners" back.')
    ).toBeInTheDocument()
    expect(reviewCalls()).toHaveLength(0)
  })

  it('sends the note to the host and moves the listing to "waiting on the host"', async () => {
    givenQueue([makeListing()])
    const { user } = renderPage()
    await screen.findByText('Latte art for beginners')

    await user.type(screen.getByLabelText(/^Change needed/), '  Add a photo of the latte  ')
    await user.click(screen.getByRole('button', { name: 'Ask for a change' }))

    await waitFor(() => expect(reviewCalls()).toHaveLength(1))
    expect(reviewCalls()[0][1].body).toMatchObject({
      decision: 'changes_requested',
      note: 'Add a photo of the latte',
    })
    expect(
      await screen.findByText('Sent "Latte art for beginners" back to Mei Ling with your note.')
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Waiting on the host' })).toBeInTheDocument()
    expect(screen.getByText('Add a photo of the latte')).toBeInTheDocument()
    expect(screen.getByText('Nothing new to review.')).toBeInTheDocument()
  })

  it('caps the note at 500 characters', async () => {
    givenQueue([makeListing()])
    renderPage()

    expect(await screen.findByLabelText(/^Change needed/)).toHaveAttribute('maxlength', '500')
  })

  it('shows the reason when a decision fails', async () => {
    givenQueue([makeListing()], { reviewResult: { data: { error: 'listing not found' }, error: null } })
    const { user } = renderPage()
    await screen.findByText('Latte art for beginners')

    await user.click(screen.getByRole('button', { name: 'Approve and go live' }))

    expect(await screen.findByText('listing not found')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve and go live' })).toBeInTheDocument()
  })

  it('shows the reason when the queue cannot load', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Not authorised' }, error: null })
    renderPage()

    expect(await screen.findByText('Not authorised')).toBeInTheDocument()
  })
})

describe('Dates that add themselves (00079)', () => {
  function givenHost(autoDates, setResult = { data: { ok: true, added: 480 }, error: null }) {
    const calls = []
    supabase.functions.invoke.mockImplementation(async (_name, { body }) => {
      calls.push(body)
      if (body.action === 'list') return { data: { listings: [] }, error: null }
      if (body.action === 'parallel_hosts') {
        return { data: { hosts: [{ id: 'h1', name: 'Two Brands', listings: ['Beads'], on: true }] }, error: null }
      }
      if (body.action === 'auto_dates') return autoDates
      if (body.action === 'set_auto_dates') return setResult
      return { data: null, error: null }
    })
    return calls
  }
  const settings = {
    on: false,
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    start_times: ['13:30', '15:30'],
    closed_dates: [],
    listings: [{ id: 'l1', title: 'Beads', last_date: '2027-01-13' }],
  }

  it('sends the days, times and closed days, and says how many dates were added', async () => {
    const calls = givenHost({ data: { hosts: { h1: settings } }, error: null })
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('Beads: open to 13 Jan')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sun' }))
    await user.type(screen.getByLabelText('Closed days'), '2999-02-06')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(screen.getByRole('button', { name: 'Turn on' }))

    expect(await screen.findByText('Two Brands: 480 dates added.')).toBeInTheDocument()
    expect(calls.find((body) => body.action === 'set_auto_dates')).toEqual({
      action: 'set_auto_dates',
      host_id: 'h1',
      on: true,
      weekdays: [1, 2, 3, 4, 5, 6],
      start_times: ['13:30', '15:30'],
      closed_dates: ['2999-02-06'],
    })
  })

  it('can be turned off, and shows why a save was refused', async () => {
    const calls = givenHost(
      { data: { hosts: { h1: { ...settings, on: true } } }, error: null },
      { data: { error: 'Those times overlap: Beads runs 120 minutes.' }, error: null },
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Those times overlap: Beads runs 120 minutes.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(calls.at(-1)).toEqual({ action: 'set_auto_dates', host_id: 'h1', on: false }))
  })

  it('stays hidden while the database does not have it yet', async () => {
    givenHost({ data: null, error: new Error('missing') })
    renderPage()
    expect(await screen.findByRole('switch')).toBeInTheDocument()
    expect(screen.queryByText(/Dates that add themselves/)).not.toBeInTheDocument()
  })
})

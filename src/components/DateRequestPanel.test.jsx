import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'
import { singaporeDateKey } from '../lib/sessionCalendar'
import { singaporeDateTime } from '../lib/sessionBatch'
import { requestTimeLabel } from '../lib/dateRequests'
import DateRequestPanel from './DateRequestPanel'

vi.mock('../lib/supabase')

const LISTING = '0b6c2f1e-8d1a-4f43-9a7e-2c5d8e9f1a2b'
const DAY = 24 * 60 * 60 * 1000

/** A Singapore date key this many days from now. */
function dayKey(days) {
  return singaporeDateKey(Date.now() + days * DAY)
}

function iso(days, time) {
  return singaporeDateTime(dayKey(days), time).toISOString()
}

function signedIn() {
  supabase.auth.getSession.mockResolvedValue({
    data: { session: { access_token: 'token', user: { id: 'guest-1' } } },
    error: null,
  })
}

function rpcReturns(map) {
  supabase.rpc.mockImplementation(async (name) => ({ data: map[name] ?? null, error: null }))
}

function renderPanel(props = {}) {
  return renderWithRouter(
    <DateRequestPanel listingId={LISTING} hostName="Mei Ling" viewerId={null} cutoffHours={3} maxGuests={6} {...props} />,
    { route: `/listings/${LISTING}`, path: '/listings/:id' },
  )
}

function fillRow(index, days, time) {
  fireEvent.change(screen.getByLabelText(`Date ${index}`), { target: { value: dayKey(days) } })
  fireEvent.change(screen.getByLabelText(`Time ${index}`), { target: { value: time } })
}

beforeEach(() => {
  supabase.__reset()
})

describe('DateRequestPanel on a listing with no dates', () => {
  it('asks for a time, with one date and time to start', () => {
    renderPanel()
    expect(screen.getByText('No dates yet')).toBeInTheDocument()
    expect(screen.getByText("Suggest a time and we'll ask Mei Ling to open it.")).toBeInTheDocument()
    expect(screen.getByLabelText('Date 1')).toHaveAttribute('min', dayKey(1))
    expect(screen.queryByLabelText('Date 2')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled()
    expect(screen.getByText("No payment yet. You'll book once Mei Ling says yes.")).toBeInTheDocument()
  })

  it('shows the keen count from 2 people', async () => {
    rpcReturns({ listing_keen_counts: [{ listing_id: LISTING, keen_count: 3 }] })
    renderPanel()
    expect(await screen.findByText('3 keen')).toBeInTheDocument()
  })

  it('sends a signed-out guest to log in first', async () => {
    const { user, currentPath } = renderPanel()
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(currentPath()).toBe('/login'))
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('needs at least one whole time before sending', async () => {
    signedIn()
    const { user } = renderPanel()
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Pick at least one time.')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Date 1'), { target: { value: dayKey(3) } })
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Add a date and a time for each option.')).toBeInTheDocument()
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('refuses a time inside 24 hours', async () => {
    signedIn()
    const { user } = renderPanel()
    fillRow(1, 0, '23:45')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText(/at least 24 hours from now/)).toBeInTheDocument()
  })

  it('takes up to 3 times, and a time can be removed', async () => {
    const { user } = renderPanel()
    await user.click(screen.getByRole('button', { name: '+ Add another time' }))
    await user.click(screen.getByRole('button', { name: '+ Add another time' }))
    expect(screen.getByLabelText('Date 3')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Add another time' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove time 2' }))
    expect(screen.queryByLabelText('Date 3')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ Add another time' })).toBeInTheDocument()
  })

  it('sends the times and group size, then shows the request', async () => {
    signedIn()
    const options = [iso(3, '10:00'), iso(5, '14:30')]
    supabase.functions.invoke.mockResolvedValue({
      data: { request: { id: 'r1', options, group_size: 2, status: 'pending' } },
      error: null,
    })
    const { user } = renderPanel()
    fillRow(1, 5, '14:30')
    await user.click(screen.getByRole('button', { name: '+ Add another time' }))
    fillRow(2, 3, '10:00')
    await user.click(screen.getByRole('button', { name: 'More people' }))
    await user.click(screen.getByRole('button', { name: 'Send request' }))

    await waitFor(() =>
      expect(supabase.functions.invoke).toHaveBeenCalledWith('date-requests', {
        body: {
          action: 'send',
          listing_id: LISTING,
          options,
          group_size: 2,
          type_id: null,
          location_id: null,
        },
        headers: { Authorization: 'Bearer token' },
      }),
    )
    expect(await screen.findByText('Request sent')).toBeInTheDocument()
    expect(screen.getByText("We'll tell you when Mei Ling replies.")).toBeInTheDocument()
    expect(screen.getByText(requestTimeLabel(options[0]))).toBeInTheDocument()
    expect(screen.getByText(requestTimeLabel(options[1]))).toBeInTheDocument()
  })

  it("shows the server's reason when it refuses", async () => {
    signedIn()
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Up to 4 people for this one.' }, error: { message: 'non-2xx' } })
    const { user } = renderPanel()
    fillRow(1, 3, '10:00')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Up to 4 people for this one.')).toBeInTheDocument()
    expect(screen.queryByText('Request sent')).not.toBeInTheDocument()
  })

  it('stops the group at the listing spots', async () => {
    const { user } = renderPanel({ maxGuests: 2 })
    await user.click(screen.getByRole('button', { name: 'More people' }))
    expect(screen.getByRole('button', { name: 'More people' })).toBeDisabled()
  })

  it('asks for the class and the place when there is a choice', async () => {
    signedIn()
    supabase.functions.invoke.mockResolvedValue({
      data: { request: { id: 'r1', options: [iso(3, '10:00')], group_size: 1, status: 'pending' } },
      error: null,
    })
    const { user } = renderPanel({
      classes: [
        { id: 'c1', name: 'Bouquet' },
        { id: 'c2', name: 'Centrepiece' },
      ],
      places: [
        { id: 'p1', name: 'Tampines' },
        { id: 'p2', name: 'Jurong East' },
      ],
    })
    fillRow(1, 3, '10:00')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Pick a class.')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Which class?'), 'c2')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Pick a place.')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Where?'), 'p1')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled())
    const body = supabase.functions.invoke.mock.calls[0][1].body
    expect(body.type_id).toBe('c2')
    expect(body.location_id).toBe('p1')
  })
})

describe('DateRequestPanel with a request already sent', () => {
  const options = [iso(4, '19:00')]

  it('shows it, lets the guest change it, and keep it as it is', async () => {
    signedIn()
    rpcReturns({ my_date_request: [{ id: 'r1', options, group_size: 3, status: 'pending' }] })
    const { user } = renderPanel({ viewerId: 'guest-1' })
    expect(await screen.findByText('Request sent')).toBeInTheDocument()
    expect(screen.getByText(requestTimeLabel(options[0]))).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Change times' }))
    expect(screen.getByLabelText('Date 1')).toHaveValue(dayKey(4))
    expect(screen.getByLabelText('Time 1')).toHaveValue('19:00')
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Update request' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Keep my request as it is' }))
    expect(screen.getByText('Request sent')).toBeInTheDocument()
  })

  it('cancels it', async () => {
    signedIn()
    rpcReturns({ my_date_request: [{ id: 'r1', options, group_size: 1, status: 'pending' }] })
    const { user } = renderPanel({ viewerId: 'guest-1' })
    await user.click(await screen.findByRole('button', { name: 'Cancel request' }))
    expect(supabase.rpc).toHaveBeenCalledWith('cancel_my_date_request', { p_listing_id: LISTING })
    expect(await screen.findByText('No dates yet')).toBeInTheDocument()
    expect(screen.getByLabelText('Date 1')).toHaveValue('')
  })

  it('keeps it when cancelling fails', async () => {
    signedIn()
    supabase.rpc.mockImplementation(async (name) =>
      name === 'cancel_my_date_request'
        ? { data: null, error: { message: 'boom' } }
        : { data: name === 'my_date_request' ? [{ id: 'r1', options, group_size: 1, status: 'pending' }] : null, error: null },
    )
    const { user } = renderPanel({ viewerId: 'guest-1' })
    await user.click(await screen.findByRole('button', { name: 'Cancel request' }))
    expect(await screen.findByText('Could not send that. Please try again.')).toBeInTheDocument()
    expect(screen.getByText('Request sent')).toBeInTheDocument()
  })

  it('says yes with a Book button that opens checkout for that date', async () => {
    signedIn()
    const when = iso(4, '19:00')
    rpcReturns({
      my_date_request: [{ id: 'r1', options, group_size: 1, status: 'accepted', accepted_starts_at: when, session_id: 's9' }],
    })
    const { user, currentSearch } = renderPanel({ viewerId: 'guest-1' })
    expect(await screen.findByText('Mei Ling said yes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: `Book ${requestTimeLabel(when)}` }))
    expect(currentSearch()).toBe('?book=s9')
  })

  it('offers other times after a decline', async () => {
    rpcReturns({ my_date_request: [{ id: 'r1', options, group_size: 1, status: 'declined' }] })
    renderPanel({ viewerId: 'guest-1' })
    expect(await screen.findByText("Mei Ling can't make those times")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send request' })).toBeInTheDocument()
  })

  it('offers other times after it expired', async () => {
    rpcReturns({ my_date_request: [{ id: 'r1', options, group_size: 1, status: 'expired' }] })
    renderPanel({ viewerId: 'guest-1' })
    expect(await screen.findByText("Mei Ling didn't get to it in time")).toBeInTheDocument()
  })
})

describe('DateRequestPanel on a listing with dates', () => {
  it('starts as a quiet link and hides the keen count', async () => {
    rpcReturns({ listing_keen_counts: [{ listing_id: LISTING, keen_count: 5 }] })
    const { user } = renderPanel({ hasDates: true })
    await user.click(screen.getByRole('button', { name: /None of these work\? Suggest a time/ }))
    expect(screen.getByText('Suggest a time')).toBeInTheDocument()
    expect(screen.queryByText('5 keen')).not.toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('listing_keen_counts', expect.anything())
  })

  it('says when the host declined, with a way to try again', async () => {
    rpcReturns({ my_date_request: [{ id: 'r1', options: [iso(4, '19:00')], group_size: 1, status: 'declined' }] })
    const { user } = renderPanel({ hasDates: true, viewerId: 'guest-1' })
    expect(await screen.findByText("Mei Ling can't make those times.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Suggest other times' }))
    expect(screen.getByRole('button', { name: 'Send request' })).toBeInTheDocument()
  })

  it('uses "the host" when the name is missing', () => {
    renderPanel({ hostName: '' })
    expect(screen.getByText("Suggest a time and we'll ask the host to open it.")).toBeInTheDocument()
  })
})

describe('DateRequestPanel when the host turned requests off', () => {
  it('says there are no dates, with no form and no keen count', async () => {
    rpcReturns({ listing_keen_counts: [{ listing_id: LISTING, keen_count: 5 }] })
    renderPanel({ acceptsRequests: false })
    expect(screen.getByText('No dates yet')).toBeInTheDocument()
    expect(screen.getByText("Mei Ling hasn't added dates yet. Check back soon.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send request' })).not.toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalledWith('listing_keen_counts', expect.anything())
  })

  it('shows nothing under the dates', () => {
    const { container } = renderPanel({ acceptsRequests: false, hasDates: true })
    expect(container.querySelector('.date-request')).toBeNull()
    expect(screen.queryByRole('button', { name: /Suggest a time/ })).not.toBeInTheDocument()
  })

  it('still shows a request already sent, which can be cancelled but not changed', async () => {
    rpcReturns({ my_date_request: [{ id: 'r1', options: [iso(4, '19:00')], group_size: 1, status: 'pending' }] })
    renderPanel({ acceptsRequests: false, hasDates: true, viewerId: 'guest-1' })
    expect(await screen.findByText('Request sent')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Change times' })).not.toBeInTheDocument()
  })
})

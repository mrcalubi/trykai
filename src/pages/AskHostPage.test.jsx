import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import AskHostPage from './AskHostPage'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'

vi.mock('../lib/supabase')

function renderPage(route = '/messages/ask?listing=l1') {
  return renderWithRouter(
    <Routes>
      <Route path="/messages/ask" element={<AskHostPage />} />
      <Route path="/messages/ask/:id" element={<p>conversation page</p>} />
      <Route path="/messages/:bookingId" element={<p>booking conversation</p>} />
    </Routes>,
    { route, outlivesNavigation: true },
  )
}

function givenInfo(data, error = null) {
  supabase.rpc.mockImplementation(async (name) =>
    name === 'inquiry_start_info' ? { data, error } : { data: null, error: null },
  )
}

beforeEach(() => {
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } }, error: null })
})

describe('AskHostPage', () => {
  it('sends a first question and opens the conversation', async () => {
    givenInfo({ listing_id: 'l1', listing_title: 'Pottery', host_name: 'Hana', can_ask: true, own_listing: false, inquiry_id: null })
    supabase.functions.invoke.mockResolvedValue({ data: { inquiry_id: 'q1', message: { id: 'm1' } }, error: null })
    const { user } = renderPage()

    expect(await screen.findByRole('heading', { name: 'Ask Hana a question' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send question' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Can I bring a friend?' }))
    expect(screen.getByLabelText('Your question')).toHaveValue('Can I bring a friend?')
    await user.click(screen.getByRole('button', { name: 'Send question' }))

    expect(await screen.findByText('conversation page')).toBeInTheDocument()
    expect(supabase.functions.invoke).toHaveBeenCalledWith('booking-messages', {
      body: { action: 'ask', listing_id: 'l1', body: 'Can I bring a friend?', image_path: null },
      headers: { Authorization: 'Bearer tok' },
    })
  })

  it('blocks contact details and shows send errors', async () => {
    givenInfo({ listing_id: 'l1', listing_title: 'Pottery', host_name: 'Hana', can_ask: true, own_listing: false })
    supabase.functions.invoke.mockResolvedValue({ data: { error: 'Try tomorrow' }, error: null })
    const { user } = renderPage()

    const box = await screen.findByLabelText('Your question')
    await user.type(box, 'my ig is @me')
    expect(screen.getByRole('alert')).toHaveTextContent(/once there's a booking/)
    expect(screen.getByRole('button', { name: 'Send question' })).toBeDisabled()
    await user.clear(box)
    await user.click(box)
    await user.paste('a'.repeat(1001))
    expect(screen.getByText('Up to 1,000 characters.')).toBeInTheDocument()
    await user.clear(box)
    await user.type(box, 'Parking?')
    await user.click(screen.getByRole('button', { name: 'Send question' }))
    expect(await screen.findByText('Try tomorrow')).toBeInTheDocument()
  })

  it('goes straight to an existing conversation', async () => {
    givenInfo({ listing_id: 'l1', can_ask: true, inquiry_id: 'q9' })
    renderPage()
    expect(await screen.findByText('conversation page')).toBeInTheDocument()
  })

  it('goes to the booking conversation once you have booked', async () => {
    givenInfo({ listing_id: 'l1', can_ask: true, inquiry_id: 'q9', inquiry_open: true, booking_id: 'b1' })
    renderPage()
    expect(await screen.findByText('booking conversation')).toBeInTheDocument()
  })

  it('offers to ask again when your earlier question closed', async () => {
    givenInfo({
      listing_id: 'l1',
      listing_title: 'Pottery',
      host_name: 'Hana',
      can_ask: true,
      own_listing: false,
      inquiry_id: 'q9',
      inquiry_open: false,
      booking_id: null,
    })
    supabase.functions.invoke.mockResolvedValue({ data: { inquiry_id: 'q9', message: { id: 'm1' } }, error: null })
    const { user } = renderPage()

    expect(await screen.findByText(/Your last question closed after 30 days/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Your question'), 'Back again!')
    await user.click(screen.getByRole('button', { name: 'Send question' }))
    expect(await screen.findByText('conversation page')).toBeInTheDocument()
  })

  it('opens the booking when the question went there', async () => {
    givenInfo({ listing_id: 'l1', listing_title: 'Pottery', host_name: 'Hana', can_ask: true, own_listing: false })
    supabase.functions.invoke.mockResolvedValue({ data: { booking_id: 'b1', message: { id: 'm1' } }, error: null })
    const { user } = renderPage()

    await user.type(await screen.findByLabelText('Your question'), 'Parking?')
    await user.click(screen.getByRole('button', { name: 'Send question' }))
    expect(await screen.findByText('booking conversation')).toBeInTheDocument()
  })

  it('explains when you cannot ask', async () => {
    givenInfo({ listing_id: 'l1', can_ask: false, own_listing: true })
    const { unmount } = renderPage()
    expect(await screen.findByText('This is your own listing.')).toBeInTheDocument()
    unmount()
    givenInfo({ listing_id: 'l1', can_ask: false, own_listing: false })
    const second = renderPage()
    expect(await screen.findByText("This listing isn't taking questions right now.")).toBeInTheDocument()
    second.unmount()
    givenInfo({ error: 'not_found' })
    renderPage('/messages/ask')
    expect(await screen.findByText("This listing isn't available.")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the listing' })).toHaveAttribute('href', '/')
  })
})

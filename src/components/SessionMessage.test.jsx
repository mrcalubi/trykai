import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SessionMessage from './SessionMessage'
import { supabase } from '../lib/supabase'

vi.mock('../lib/supabase')

beforeEach(() => {
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } }, error: null })
})

describe('SessionMessage', () => {
  it('hides with no bookings', () => {
    const { container } = render(<SessionMessage sessionId="s1" bookingCount={0} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('sends one message to every booking and says how it went', async () => {
    const user = userEvent.setup()
    supabase.functions.invoke.mockResolvedValueOnce({ data: { sent: 3, skipped: 0 }, error: null })
    render(<SessionMessage sessionId="s1" bookingCount={3} />)

    await user.click(screen.getByRole('button', { name: 'Message everyone on this session' }))
    const box = screen.getByLabelText('Message everyone on this session')
    await user.type(box, 'Running 10 min late, call 9123 4567')
    expect(screen.getByText(/keep bookings and payments on TryKai/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send to 3 bookings' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sent to all 3 bookings.')
    expect(supabase.functions.invoke).toHaveBeenCalledWith('booking-messages', {
      body: { action: 'broadcast', session_id: 's1', body: 'Running 10 min late, call 9123 4567' },
      headers: { Authorization: 'Bearer tok' },
    })

    supabase.functions.invoke.mockResolvedValueOnce({ data: { sent: 1, skipped: 1 }, error: null })
    await user.click(screen.getByRole('button', { name: 'Message everyone on this session' }))
    await user.type(screen.getByLabelText('Message everyone on this session'), 'Again')
    await user.click(screen.getByRole('button', { name: 'Send to 3 bookings' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sent to 1 of 2 bookings.')
  })

  it('handles one booking, errors and cancelling', async () => {
    const user = userEvent.setup()
    supabase.functions.invoke
      .mockResolvedValueOnce({ data: { error: 'Nope' }, error: null })
      .mockResolvedValueOnce({ data: { sent: 1, skipped: 0 }, error: null })
    render(<SessionMessage sessionId="s1" bookingCount={1} />)

    await user.click(screen.getByRole('button', { name: 'Message everyone on this session' }))
    expect(screen.getByRole('button', { name: 'Send to 1 booking' })).toBeDisabled()
    await user.type(screen.getByLabelText('Message everyone on this session'), 'Hi')
    await user.click(screen.getByRole('button', { name: 'Send to 1 booking' }))
    expect(await screen.findByText('Nope')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send to 1 booking' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sent to your guest.')

    await user.click(screen.getByRole('button', { name: 'Message everyone on this session' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Message everyone on this session')).not.toBeInTheDocument()
  })
})

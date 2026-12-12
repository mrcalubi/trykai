import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Messages from './Messages'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'

vi.mock('../lib/supabase')

beforeEach(() => {
  supabase.__reset()
})

describe('Messages inbox', () => {
  it('lists conversations with unread counts', async () => {
    supabase.rpc.mockResolvedValue({
      data: [
        {
          booking_id: 'b1',
          role: 'host',
          status: 'open',
          listing_title: 'Pottery',
          starts_at: '2026-12-19T06:00:00Z',
          other_name: 'Ben',
          last_body: 'Running   late',
          last_at: '2026-12-18T10:00:00Z',
          last_from_me: false,
          unread: 12,
        },
        {
          booking_id: 'b2',
          role: 'booker',
          status: 'closed',
          listing_title: 'Latte art',
          starts_at: '2026-12-01T06:00:00Z',
          other_name: '',
          last_body: 'Thanks!',
          last_at: '2026-12-02T10:00:00Z',
          last_from_me: true,
          unread: 0,
        },
      ],
      error: null,
    })
    renderWithRouter(<Messages />, { route: '/messages', path: '/messages' })

    const first = await screen.findByRole('link', { name: /Ben/ })
    expect(first).toHaveAttribute('href', '/messages/b1')
    expect(first).toHaveTextContent('Running late')
    expect(first).toHaveTextContent('Your guest')
    expect(screen.getByLabelText('12 unread')).toHaveTextContent('9+')
    const second = screen.getByRole('link', { name: /Latte art/ })
    expect(second).toHaveTextContent('You: Thanks!')
    expect(second).toHaveTextContent('Closed')
  })

  it('explains where conversations start when there are none', async () => {
    supabase.rpc.mockResolvedValue({ data: [], error: null })
    renderWithRouter(<Messages />, { route: '/messages', path: '/messages' })
    expect(await screen.findByText('No messages yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Hosting' })).toHaveAttribute('href', '/hosting')
  })

  it('shows a load error', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'x' } })
    renderWithRouter(<Messages />, { route: '/messages', path: '/messages' })
    expect(await screen.findByText(/Couldn't load your messages/)).toBeInTheDocument()
  })
})

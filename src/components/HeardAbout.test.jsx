import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import HeardAbout from './HeardAbout'
import { supabase } from '../lib/supabase'

vi.mock('../lib/supabase')

function givenAsk(ask, answerError = null) {
  supabase.rpc.mockImplementation(async (name) =>
    name === 'should_ask_heard_about' ? { data: ask, error: null } : { data: null, error: answerError },
  )
}

beforeEach(() => supabase.__reset())

describe('HeardAbout', () => {
  it('saves in one tap and says thanks', async () => {
    givenAsk(true)
    render(<HeardAbout bookingId="b1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Our Instagram' }))
    expect(screen.queryByText('How did you hear about us?')).not.toBeInTheDocument()
    expect(screen.getByText('Thank you, that really helps us.')).toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith('answer_heard_about', { p_booking_id: 'b1', p_answer: 'instagram' })
  })

  it('counts closing it as asked', async () => {
    givenAsk(true)
    render(<HeardAbout bookingId="b1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Close this question' }))
    expect(supabase.rpc).toHaveBeenCalledWith('answer_heard_about', { p_booking_id: 'b1', p_answer: null })
  })

  it('comes back if the answer did not save', async () => {
    givenAsk(true, { message: 'offline' })
    render(<HeardAbout bookingId="b1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Google' }))
    expect(await screen.findByRole('button', { name: 'Google' })).toBeInTheDocument()
  })

  it('shows nothing when the guest was already asked', async () => {
    givenAsk(false)
    const { container } = render(<HeardAbout bookingId="b1" />)
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})

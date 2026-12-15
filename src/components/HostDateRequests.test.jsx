import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { requestTimeLabel } from '../lib/dateRequests'
import HostDateRequests from './HostDateRequests'

const A = '2027-01-09T06:00:00.000Z'
const B = '2027-01-10T02:30:00.000Z'

function row(overrides = {}) {
  return { id: 'r1', listing_id: 'l1', guest_name: 'Mei', group_size: 2, type_id: null, location_id: null, options: [A, B], ...overrides }
}

function renderList(props = {}) {
  const onAccept = vi.fn(async () => ({}))
  const onDecline = vi.fn(async () => ({}))
  render(
    <HostDateRequests
      requests={[row()]}
      typeNameById={{ c1: 'Bouquet' }}
      locationNameById={{ p1: 'Tampines' }}
      onAccept={onAccept}
      onDecline={onDecline}
      {...props}
    />,
  )
  return { onAccept: props.onAccept ?? onAccept, onDecline: props.onDecline ?? onDecline, user: userEvent.setup() }
}

describe('HostDateRequests', () => {
  it('shows nothing without requests', () => {
    const { container } = render(<HostDateRequests requests={[]} onAccept={vi.fn()} onDecline={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('lists who asked, for how many, and each time with Accept', () => {
    renderList({ requests: [row({ type_id: 'c1', location_id: 'p1' })] })
    expect(screen.getByText('A guest asked for a date')).toBeInTheDocument()
    expect(screen.getByText('Mei · 2 people · Bouquet · Tampines')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Accept ${requestTimeLabel(A)}` })).toBeEnabled()
    expect(screen.getByRole('button', { name: `Accept ${requestTimeLabel(B)}` })).toBeEnabled()
    expect(screen.getByRole('button', { name: "Can't do any of these" })).toBeInTheDocument()
  })

  it('counts several guests and words a single time as "this"', () => {
    renderList({ requests: [row({ options: [A] }), row({ id: 'r2', guest_name: 'Jun', group_size: 1, options: [B] })] })
    expect(screen.getByText('2 guests asked for dates')).toBeInTheDocument()
    expect(screen.getByText('Jun · 1 person')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: "Can't do this" })).toHaveLength(2)
  })

  it('accepts the chosen time', async () => {
    const { onAccept, user } = renderList()
    await user.click(screen.getByRole('button', { name: `Accept ${requestTimeLabel(B)}` }))
    expect(onAccept).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), B)
  })

  it('declines', async () => {
    const { onDecline, user } = renderList()
    await user.click(screen.getByRole('button', { name: "Can't do any of these" }))
    expect(onDecline).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }))
  })

  it('shows why an accept failed, and disables the buttons while it runs', async () => {
    let finish
    const onAccept = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const { user } = renderList({ onAccept })
    await user.click(screen.getByRole('button', { name: `Accept ${requestTimeLabel(A)}` }))
    expect(screen.getByText('Opening…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Can't do any of these" })).toBeDisabled()
    finish({ error: 'Set up payouts first, so guests can book.' })
    expect(await screen.findByText('Set up payouts first, so guests can book.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Accept ${requestTimeLabel(A)}` })).toBeEnabled()
  })
})

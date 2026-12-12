import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PushToggle from './PushToggle'
import * as webPush from '../lib/webPush'

vi.mock('../lib/webPush', () => ({
  pushAvailability: vi.fn(() => 'ready'),
  currentPushSubscription: vi.fn(async () => null),
  enablePush: vi.fn(async () => ({ ok: true })),
  disablePush: vi.fn(async () => ({ ok: true })),
}))

beforeEach(() => {
  vi.clearAllMocks()
  webPush.pushAvailability.mockReturnValue('ready')
  webPush.currentPushSubscription.mockResolvedValue(null)
})

describe('PushToggle', () => {
  it('turns notifications on and off', async () => {
    const user = userEvent.setup()
    render(<PushToggle />)
    await user.click(await screen.findByRole('button', { name: 'Turn on' }))
    expect(webPush.enablePush).toHaveBeenCalled()
    expect(await screen.findByText(/New messages pop up on this device/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Turn off' }))
    expect(webPush.disablePush).toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeInTheDocument()
  })

  it('shows a failure', async () => {
    const user = userEvent.setup()
    webPush.enablePush.mockResolvedValueOnce({ error: 'Blocked' })
    render(<PushToggle />)
    await user.click(await screen.findByRole('button', { name: 'Turn on' }))
    expect(await screen.findByText('Blocked')).toBeInTheDocument()
  })

  it('starts on when this browser is already subscribed, and copes with a failed check', async () => {
    webPush.currentPushSubscription.mockResolvedValueOnce({ endpoint: 'x' })
    const { unmount } = render(<PushToggle />)
    expect(await screen.findByRole('button', { name: 'Turn off' })).toBeInTheDocument()
    unmount()
    webPush.currentPushSubscription.mockRejectedValueOnce(new Error('no'))
    render(<PushToggle />)
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeEnabled()
  })

  it('explains iPhone and blocked cases, and hides when unsupported', () => {
    webPush.pushAvailability.mockReturnValue('needs-install')
    const { unmount } = render(<PushToggle />)
    expect(screen.getByText(/add TryKai to your Home Screen/)).toBeInTheDocument()
    unmount()
    webPush.pushAvailability.mockReturnValue('blocked')
    const blocked = render(<PushToggle />)
    expect(screen.getByText(/blocked for TryKai/)).toBeInTheDocument()
    blocked.unmount()
    webPush.pushAvailability.mockReturnValue('unsupported')
    const { container } = render(<PushToggle />)
    expect(container).toBeEmptyDOMElement()
  })
})

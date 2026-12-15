import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AnnouncementBar from './AnnouncementBar'
import { supabase } from '../lib/supabase'

vi.mock('../lib/supabase')

const BASE = {
  id: 'tiktok',
  text: 'Add your TikTok to your profile',
  short: 'Add your TikTok',
  startsAt: '2026-12-16T00:00:00+08:00',
  endsAt: '2027-01-06T00:00:00+08:00',
}

function renderAt(path, announcements) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AnnouncementBar announcements={announcements} />
      <Routes>
        <Route path="*" element={null} />
        <Route path="/settings" element={<p>Settings page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

// Node's own experimental localStorage hides jsdom's (see analytics.test.js).
function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  }
}

function signIn(id = 'user-1') {
  supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id } } }, error: null })
}

describe('AnnouncementBar', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-20T04:00:00Z') })
    supabase.__reset()
    Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows nothing and reads nothing when no announcement is live', () => {
    const { container } = renderAt('/', [])
    expect(container.querySelector('.announcement-bar')).toBeNull()
    expect(supabase.auth.getSession).not.toHaveBeenCalled()
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('shows the long and phone lines on guest pages only', () => {
    renderAt('/listings/abc', [BASE])
    expect(screen.getByRole('complementary', { name: "What's new" })).toBeInTheDocument()
    expect(screen.getByText('Add your TikTok to your profile')).toBeInTheDocument()
    expect(screen.getByText('Add your TikTok')).toHaveAttribute('aria-hidden', 'true')
    expect(supabase.auth.getSession).not.toHaveBeenCalled()
  })

  it('stays away from pages it was not set for', () => {
    const { container } = renderAt('/settings', [BASE])
    expect(container.querySelector('.announcement-bar')).toBeNull()
  })

  it('expands the details and follows the link, closing it for good', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const announcement = {
      ...BASE,
      details: 'Guests can now open your TikTok from your profile.',
      link: { to: '/settings', label: 'Edit profile' },
    }
    renderAt('/', [announcement])
    const toggle = screen.getByRole('button', { name: /Add your TikTok to your profile/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/Guests can now open/)).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/Guests can now open/)).toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'Edit profile' }))
    expect(screen.getByText('Settings page')).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: "What's new" })).not.toBeInTheDocument()
    expect(window.localStorage.getItem('trykai:announcement-closed:tiktok')).toBe('1')
  })

  it('makes the whole bar the link when there are no details', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderAt('/', [{ ...BASE, link: { to: '/settings', label: 'Edit profile' } }])
    await user.click(screen.getByRole('link', { name: /Add your TikTok to your profile.*Edit profile/ }))
    expect(screen.getByText('Settings page')).toBeInTheDocument()
  })

  it('opens another site in a new tab, with a TikTok glyph', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderAt('/', [
      {
        ...BASE,
        text: 'Follow TryKai on TikTok',
        icon: 'tiktok',
        link: { href: 'https://www.tiktok.com/@trykai.sg', label: '@trykai.sg' },
      },
    ])
    const link = screen.getByRole('link', { name: /Follow TryKai on TikTok.*@trykai\.sg.*opens in a new tab/ })
    expect(link).toHaveAttribute('href', 'https://www.tiktok.com/@trykai.sg')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link.querySelector('.social-glyph')).not.toBeNull()
    link.addEventListener('click', (event) => event.preventDefault())
    await user.click(link)
    expect(screen.queryByRole('complementary', { name: "What's new" })).not.toBeInTheDocument()
  })

  it('remembers Close across visits', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const first = renderAt('/', [BASE])
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('complementary', { name: "What's new" })).not.toBeInTheDocument()
    first.unmount()

    const { container } = renderAt('/', [BASE])
    expect(container.querySelector('.announcement-bar')).toBeNull()
  })

  it('shows the next one after the first is closed', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderAt('/', [BASE, { ...BASE, id: 'next', text: 'Message your host before booking' }])
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByText('Message your host before booking')).toBeInTheDocument()
  })

  it('still shows when this browser cannot store Close', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    renderAt('/', [BASE])
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('complementary', { name: "What's new" })).not.toBeInTheDocument()
  })

  it('hides after endsAt', () => {
    vi.setSystemTime(new Date('2027-01-06T00:00:00+08:00'))
    const { container } = renderAt('/', [BASE])
    expect(container.querySelector('.announcement-bar')).toBeNull()
  })

  it('appears at startsAt in a tab left open', async () => {
    vi.setSystemTime(new Date('2026-12-15T23:59:30+08:00'))
    const { container } = renderAt('/', [BASE])
    expect(container.querySelector('.announcement-bar')).toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getByText('Add your TikTok to your profile')).toBeInTheDocument()
  })

  it('shows signed-in lines only once the session says so', async () => {
    signIn()
    renderAt('/', [{ ...BASE, audience: 'signedIn' }])
    expect(await screen.findByText('Add your TikTok to your profile')).toBeInTheDocument()
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('keeps signed-in lines from signed-out visitors', async () => {
    const { container } = renderAt('/', [{ ...BASE, audience: 'signedIn' }])
    await waitFor(() => expect(supabase.auth.getSession).toHaveBeenCalled())
    expect(container.querySelector('.announcement-bar')).toBeNull()
  })

  it('shows host lines to hosts only, reading my_account', async () => {
    signIn()
    supabase.rpc.mockResolvedValue({ data: [{ is_host: true }], error: null })
    renderAt('/', [{ ...BASE, audience: 'hosts', text: 'Add dates in bulk' }])
    expect(await screen.findByText('Add dates in bulk')).toBeInTheDocument()
    expect(supabase.rpc).toHaveBeenCalledWith('my_account')
  })

  it('falls through to an everyone line for a guest who is not a host', async () => {
    signIn()
    supabase.rpc.mockResolvedValue({ data: [{ is_host: false }], error: null })
    renderAt('/', [
      { ...BASE, id: 'hosts', audience: 'hosts', text: 'Add dates in bulk' },
      { ...BASE, id: 'all', text: 'Message your host before booking' },
    ])
    expect(await screen.findByText('Message your host before booking')).toBeInTheDocument()
    expect(screen.queryByText('Add dates in bulk')).not.toBeInTheDocument()
  })
})

import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AnnouncementBar from './AnnouncementBar'
import Footer from './Footer'

const LIST = [
  {
    id: 'tiktok',
    kind: 'update',
    date: '2026-12-15',
    title: 'Follow TryKai on TikTok',
    short: 'Follow us on TikTok',
    body: 'New sessions and hosts.',
    icon: 'tiktok',
    link: { href: 'https://www.tiktok.com/@trykai.sg', label: '@trykai.sg' },
  },
  { id: 'promo', kind: 'update', date: '2026-12-10', title: 'Promo codes', link: { to: '/settings', label: 'See' } },
  { id: 'wip', kind: 'inProgress', title: 'Messages', body: 'Chat with your host.' },
  { id: 'fix', kind: 'fix', date: '2026-12-14', title: 'TikTok links open the right account.' },
]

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

function renderAt(path, announcements = LIST, { footer = false } = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AnnouncementBar announcements={announcements} />
      <Routes>
        <Route path="*" element={null} />
        <Route path="/settings" element={<p>Settings page</p>} />
      </Routes>
      {footer ? <Footer /> : null}
    </MemoryRouter>,
  )
}

const bar = () => screen.queryByRole('complementary', { name: "What's new" })

describe('AnnouncementBar', () => {
  let user

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-20T04:00:00Z') })
    Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true })
    user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('previews the newest update with long and phone lines', () => {
    renderAt('/listings/abc')
    expect(bar()).toBeInTheDocument()
    expect(screen.getByText('Follow TryKai on TikTok')).toBeInTheDocument()
    expect(screen.getByText('Follow us on TikTok')).toHaveClass('announcement-bar__text--short')
    expect(within(bar()).getByRole('button', { name: /Follow TryKai on TikTok.*What’s new/ })).toHaveAttribute(
      'aria-haspopup',
      'dialog',
    )
    expect(document.querySelector('.announcement-bar .social-glyph')).not.toBeNull()
  })

  it('shows nothing on pages it is not for, or with no recent update', () => {
    const first = renderAt('/settings')
    expect(bar()).not.toBeInTheDocument()
    first.unmount()
    renderAt('/', LIST.slice(2))
    expect(bar()).not.toBeInTheDocument()
  })

  it('opens the card with Updates, In progress and Bug fixes', async () => {
    renderAt('/')
    await user.click(screen.getByRole('button', { name: /What’s new/ }))
    const dialog = screen.getByRole('dialog', { name: 'What’s new' })
    const headings = within(dialog).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings).toEqual(['Updates', 'In progress', 'Bug fixes'])
    expect(within(dialog).getByText('15 Dec')).toBeInTheDocument()
    expect(within(dialog).getByText('Chat with your host.')).toBeInTheDocument()
    expect(within(dialog).getByText('TikTok links open the right account.')).toBeInTheDocument()
    const tiktok = within(dialog).getByRole('link', { name: /@trykai\.sg.*opens in a new tab/ })
    expect(tiktok).toHaveAttribute('href', 'https://www.tiktok.com/@trykai.sg')
    expect(tiktok).toHaveAttribute('target', '_blank')
    expect(tiktok).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('closes the card with Escape, the close button or the backdrop, and gives focus back', async () => {
    renderAt('/')
    const opener = screen.getByRole('button', { name: /What’s new/ })
    await user.click(opener)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
    expect(document.body.style.overflow).toBe('')

    await user.click(opener)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(opener)
    await user.click(document.querySelector('.confirm-dialog-backdrop'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps Tab inside the card', async () => {
    renderAt('/')
    await user.click(screen.getByRole('button', { name: /What’s new/ }))
    const dialog = screen.getByRole('dialog')
    const close = within(dialog).getByRole('button', { name: 'Close' })
    const last = within(dialog).getByRole('link', { name: 'See' })
    await user.tab({ shift: true })
    expect(last).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
  })

  it('follows a TryKai link and closes the card', async () => {
    renderAt('/')
    await user.click(screen.getByRole('button', { name: /What’s new/ }))
    await user.click(screen.getByRole('link', { name: 'See' }))
    expect(screen.getByText('Settings page')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('counts opening the card as seen: the bar stays for this visit, gone on the next', async () => {
    const first = renderAt('/')
    await user.click(screen.getByRole('button', { name: /What’s new/ }))
    await user.keyboard('{Escape}')
    expect(bar()).toBeInTheDocument()
    expect(window.localStorage.getItem('trykai:announcement-closed:tiktok')).toBe('1')
    first.unmount()
    renderAt('/')
    expect(bar()).not.toBeInTheDocument()
  })

  it('hides the preview for good with Close', async () => {
    const first = renderAt('/')
    await user.click(within(bar()).getByRole('button', { name: 'Close' }))
    expect(bar()).not.toBeInTheDocument()
    first.unmount()
    renderAt('/')
    expect(bar()).not.toBeInTheDocument()
  })

  it('still works when this browser cannot store anything', async () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    renderAt('/')
    await user.click(within(bar()).getByRole('button', { name: 'Close' }))
    expect(bar()).not.toBeInTheDocument()
  })

  it('opens the card from the footer on any page, even with no preview', async () => {
    renderAt('/settings', LIST, { footer: true })
    expect(bar()).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'What’s new' }))
    expect(screen.getByRole('dialog', { name: 'What’s new' })).toBeInTheDocument()
  })

  it('says so when there is nothing to show', async () => {
    renderAt('/settings', [], { footer: true })
    await user.click(screen.getByRole('button', { name: 'What’s new' }))
    expect(screen.getByText('Nothing new right now.')).toBeInTheDocument()
  })

  it('previews a new update from its day in a tab left open', async () => {
    vi.setSystemTime(new Date('2026-12-24T23:59:30+08:00'))
    renderAt('/', [...LIST, { id: 'xmas', kind: 'update', date: '2026-12-25', title: 'Christmas sessions' }])
    expect(screen.getByText('Follow TryKai on TikTok')).toBeInTheDocument()
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getAllByText('Christmas sessions')[0]).toBeInTheDocument()
  })
})

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AnnouncementBar from './AnnouncementBar'
import Footer from './Footer'

const TIKTOK = {
  id: 'tiktok',
  date: '2026-12-15',
  title: 'Follow TryKai on TikTok',
  short: 'Follow us on TikTok',
  body: 'New sessions and hosts.',
  icon: 'tiktok',
  link: { href: 'https://www.tiktok.com/@trykai.sg', label: '@trykai.sg' },
}
const INSTAGRAM = {
  id: 'instagram',
  date: '2026-12-15',
  title: 'Follow TryKai on Instagram',
  short: 'Follow us on Instagram',
  icon: 'instagram',
  link: { href: 'https://www.instagram.com/trykai.sg/', label: '@trykai.sg' },
}
const PROMO = {
  id: 'promo',
  date: '2026-12-10',
  title: 'Promo codes',
  link: { to: '/settings', label: 'See' },
  bar: false,
}
const LIST = [TIKTOK, INSTAGRAM, PROMO]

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
const opener = () => within(bar()).getByRole('button', { name: /What’s new/ })
const tick = (ms) =>
  act(async () => {
    vi.advanceTimersByTime(ms)
  })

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

  it('shows the first update with its phone line, glyph and dots', () => {
    renderAt('/listings/abc')
    expect(within(bar()).getByText('Follow TryKai on TikTok')).toBeInTheDocument()
    expect(within(bar()).getByText('Follow us on TikTok')).toHaveClass('announcement-bar__text--short')
    expect(opener()).toHaveAttribute('aria-haspopup', 'dialog')
    expect(bar().querySelector('.social-glyph')).not.toBeNull()
    expect(bar().querySelectorAll('.announcement-bar__dots i')).toHaveLength(2)
    expect(screen.queryByText('Promo codes')).not.toBeInTheDocument()
  })

  it('rotates between TikTok and Instagram every 5 seconds', async () => {
    renderAt('/')
    await tick(5000)
    expect(within(bar()).getByText('Follow TryKai on Instagram')).toBeInTheDocument()
    expect(within(bar()).queryByText('Follow TryKai on TikTok')).not.toBeInTheDocument()
    expect(bar().querySelectorAll('.announcement-bar__dots i')[1]).toHaveClass('is-on')
    await tick(5000)
    expect(within(bar()).getByText('Follow TryKai on TikTok')).toBeInTheDocument()
  })

  it('pauses on hover and on keyboard focus', async () => {
    renderAt('/')
    fireEvent.mouseEnter(bar())
    await tick(15_000)
    expect(within(bar()).getByText('Follow TryKai on TikTok')).toBeInTheDocument()
    fireEvent.mouseLeave(bar())
    fireEvent.focus(opener())
    await tick(15_000)
    expect(within(bar()).getByText('Follow TryKai on TikTok')).toBeInTheDocument()
    fireEvent.blur(opener())
    await tick(5000)
    expect(within(bar()).getByText('Follow TryKai on Instagram')).toBeInTheDocument()
  })

  it('does not rotate one update, and shows no dots', async () => {
    renderAt('/', [TIKTOK])
    expect(bar().querySelector('.announcement-bar__dots')).toBeNull()
    await tick(10_000)
    expect(within(bar()).getByText('Follow TryKai on TikTok')).toBeInTheDocument()
  })

  it('shows nothing on pages it is not for, or with no recent bar update', () => {
    const first = renderAt('/settings')
    expect(bar()).not.toBeInTheDocument()
    first.unmount()
    renderAt('/', [PROMO])
    expect(bar()).not.toBeInTheDocument()
  })

  it('opens the card with every update, newest first, and no other sections', async () => {
    renderAt('/')
    await user.click(opener())
    const dialog = screen.getByRole('dialog', { name: 'What’s new' })
    expect(within(dialog).queryAllByRole('heading', { level: 3 })).toHaveLength(0)
    const titles = [...dialog.querySelectorAll('.whats-new__title')].map((node) => node.textContent)
    expect(titles).toEqual(['Follow TryKai on TikTok', 'Follow TryKai on Instagram', 'Promo codes'])
    expect(within(dialog).getAllByText('15 Dec')).toHaveLength(2)
    const instagram = within(dialog).getAllByRole('link', { name: /@trykai\.sg.*opens in a new tab/ })[1]
    expect(instagram).toHaveAttribute('href', 'https://www.instagram.com/trykai.sg/')
    expect(instagram).toHaveAttribute('target', '_blank')
    expect(instagram).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('does not rotate behind the open card', async () => {
    renderAt('/')
    await user.click(opener())
    await tick(15_000)
    expect(within(bar()).getByText('Follow TryKai on TikTok')).toBeInTheDocument()
  })

  it('closes the card with Escape, the close button or the backdrop, and gives focus back', async () => {
    renderAt('/')
    await user.click(opener())
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener()).toHaveFocus()
    expect(document.body.style.overflow).toBe('')

    await user.click(opener())
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(opener())
    await user.click(document.querySelector('.confirm-dialog-backdrop'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps Tab inside the card', async () => {
    renderAt('/')
    await user.click(opener())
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
    await user.click(opener())
    await user.click(screen.getByRole('link', { name: 'See' }))
    expect(screen.getByText('Settings page')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('counts opening the card as seen for both: the bar stays this visit, gone on the next', async () => {
    const first = renderAt('/')
    await user.click(opener())
    await user.keyboard('{Escape}')
    expect(bar()).toBeInTheDocument()
    expect(window.localStorage.getItem('trykai:announcement-closed:tiktok')).toBe('1')
    expect(window.localStorage.getItem('trykai:announcement-closed:instagram')).toBe('1')
    first.unmount()
    renderAt('/')
    expect(bar()).not.toBeInTheDocument()
  })

  it('hides the whole bar for good with Close', async () => {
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

  it('opens the card from the footer on any page, even with no bar', async () => {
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

  it('adds a new update to the bar from its day in a tab left open', async () => {
    vi.setSystemTime(new Date('2026-12-24T23:59:30+08:00'))
    renderAt('/', [{ id: 'xmas', date: '2026-12-25', title: 'Christmas sessions' }, TIKTOK])
    expect(bar().querySelector('.announcement-bar__dots')).toBeNull()
    await tick(60_000)
    expect(bar().querySelectorAll('.announcement-bar__dots i')).toHaveLength(2)
  })

  it('draws the card’s close button as a plain round icon, not a grey outset browser button', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8')
    const rule = css.match(/\.wizard__close \{([^}]*)\}/)[1]
    expect(rule).toMatch(/background: transparent;/)
    expect(rule).toMatch(/border: 0;/)
    expect(rule).toMatch(/padding: 0;/)
  })
})

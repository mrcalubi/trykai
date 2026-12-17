import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import TopNav from './TopNav'

function renderTopNav(props = {}) {
  return render(
    <MemoryRouter>
      <TopNav {...props} />
    </MemoryRouter>
  )
}

function profileLink() {
  return screen.getByRole('link', { name: 'Your profile' })
}

function accountFace() {
  return profileLink().querySelector('.ui-topnav__account')
}

describe('TopNav', () => {
  it('shows the brand mark, wordmark, menu control, and Log in when logged out', () => {
    renderTopNav()

    expect(screen.getByRole('banner')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'TryKai home' })).toHaveAttribute('href', '/')
    expect(screen.getByText('TryKai')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open menu' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
  })

  it('links the avatar to the own profile when logged in with avatarUrl', () => {
    renderTopNav({
      isLoggedIn: true,
      userId: 'user-77',
      avatarUrl: '/trykai.png',
      name: 'Mei Ling',
    })

    expect(screen.queryByRole('link', { name: 'Log in' })).not.toBeInTheDocument()
    expect(profileLink()).toHaveAttribute('href', '/u/user-77')
    expect(accountFace()).toHaveClass('ui-topnav__account--photo')
    const photo = profileLink().querySelector('img')
    expect(photo).toHaveAttribute('src', '/trykai.png')
    expect(photo).toHaveStyle({ width: '100%', height: '100%' })
    expect(photo.getAttribute('style') ?? '').not.toMatch(/36px/)
    expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('shows initials when logged in with a name but no avatarUrl', () => {
    renderTopNav({ isLoggedIn: true, userId: 'user-77', name: 'Mei Ling' })

    expect(accountFace()).toHaveClass('ui-topnav__account--initials')
    expect(profileLink()).toHaveTextContent('M')
    const face = accountFace().querySelector('.ui-avatar')
    expect(face).toHaveStyle({ width: '100%', height: '100%' })
    expect(face.getAttribute('style') ?? '').not.toMatch(/36px/)
  })

  it('draws messages, profile and menu as the same 44px circle', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../index.css'), 'utf8')
    const rule = (selector) => {
      const start = css.indexOf(`\n${selector} {`)
      return start < 0 ? '' : css.slice(start, css.indexOf('}', start))
    }
    const value = (selector, prop) =>
      rule(selector).match(new RegExp(`[\\s;{]${prop}:\\s*([^;]+);`))?.[1]
    for (const selector of ['.ui-topnav__messages', '.ui-topnav__account', '.ui-topnav__menu']) {
      expect(value(selector, 'width')).toBe('44px')
      expect(value(selector, 'height')).toBe('44px')
      expect(value(selector, 'border-radius')).toBe('50%')
    }
    // Messages is drawn like the menu button beside it.
    for (const prop of ['background', 'border']) {
      expect(value('.ui-topnav__messages', prop)).toBe(value('.ui-topnav__menu', prop))
    }
  })

  it('opens and closes the hamburger menu from the icon', async () => {
    const user = userEvent.setup()
    const onMenuClick = vi.fn()
    renderTopNav({ onMenuClick })

    const toggle = screen.getByRole('button', { name: 'Open menu' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)
    expect(onMenuClick).toHaveBeenCalledTimes(1)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAccessibleName('Close menu')
    expect(toggle).toHaveTextContent('✕')
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).toHaveClass(
      'ui-hamburger--open'
    )
    expect(screen.getByRole('link', { name: 'Log in or sign up' })).toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAccessibleName('Open menu')
    expect(toggle).not.toHaveTextContent('✕')
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).not.toHaveClass(
      'ui-hamburger--open'
    )
  })

  it('closes the menu when the backdrop is pressed', async () => {
    const user = userEvent.setup()
    renderTopNav()

    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    const menu = screen.getByLabelText('Main menu').closest('.ui-hamburger')
    expect(menu).toHaveClass('ui-hamburger--open')

    await user.click(within(menu).getByRole('button', { name: 'Close menu' }))
    expect(menu).not.toHaveClass('ui-hamburger--open')
  })

  it('closes the hamburger when Escape is pressed', async () => {
    const user = userEvent.setup()
    renderTopNav()

    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).toHaveClass(
      'ui-hamburger--open'
    )

    await user.keyboard('{Escape}')
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).not.toHaveClass(
      'ui-hamburger--open'
    )
  })

  it('closes the hamburger when the route changes', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/login']}>
        <TopNav />
      </MemoryRouter>
    )

    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).toHaveClass(
      'ui-hamburger--open'
    )

    await user.click(screen.getByRole('link', { name: 'TryKai home' }))
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).not.toHaveClass(
      'ui-hamburger--open'
    )
  })

  it('closes the hamburger when the avatar is pressed', async () => {
    const user = userEvent.setup()
    renderTopNav({ isLoggedIn: true, userId: 'user-77', name: 'Mei Ling' })

    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).toHaveClass(
      'ui-hamburger--open'
    )

    await user.click(profileLink())
    expect(screen.getByLabelText('Main menu').closest('.ui-hamburger')).not.toHaveClass(
      'ui-hamburger--open'
    )
  })

  it('compacts after scrolling past the threshold and expands again at the top', () => {
    renderTopNav()
    const bar = screen.getByRole('banner')

    expect(bar).not.toHaveClass('ui-topnav--compact')

    act(() => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 80 })
      window.dispatchEvent(new Event('scroll'))
    })
    expect(bar).toHaveClass('ui-topnav--compact')

    act(() => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
      window.dispatchEvent(new Event('scroll'))
    })
    expect(bar).not.toHaveClass('ui-topnav--compact')
  })
})

describe('TopNav messages', () => {
  it('links to messages with an unread count when signed in', () => {
    renderTopNav({ isLoggedIn: true, userId: 'u1', unreadMessages: 3 })
    const link = screen.getByRole('link', { name: 'Messages, 3 unread' })
    expect(link).toHaveAttribute('href', '/messages')
    expect(link).toHaveTextContent('3')
  })

  it('caps the badge and hides it at zero', () => {
    const { unmount } = renderTopNav({ isLoggedIn: true, userId: 'u1', unreadMessages: 14 })
    expect(screen.getByRole('link', { name: 'Messages, 14 unread' })).toHaveTextContent('9+')
    unmount()
    renderTopNav({ isLoggedIn: true, userId: 'u1' })
    expect(screen.getByRole('link', { name: 'Messages' })).not.toHaveTextContent(/\d/)
  })

  it('has no messages link when signed out', () => {
    renderTopNav()
    expect(screen.queryByRole('link', { name: /^Messages/ })).not.toBeInTheDocument()
  })

  it('has no messages link while messages are switched off', () => {
    vi.stubEnv('VITE_MESSAGES_ENABLED', '')
    renderTopNav({ isLoggedIn: true, userId: 'u1', unreadMessages: 3 })
    expect(screen.queryByRole('link', { name: /^Messages/ })).not.toBeInTheDocument()
  })
})

import { describe, expect, it } from 'vitest'
import {
  ANNOUNCEMENTS,
  announcementProblems,
  dismissKey,
  matchesAudience,
  pickAnnouncement,
  showsOnPage,
} from './announcements'

const NOW = Date.parse('2026-12-20T12:00:00+08:00')

function item(overrides = {}) {
  return {
    id: 'a',
    text: 'Add your TikTok to your profile',
    short: 'Add your TikTok',
    startsAt: '2026-12-16T00:00:00+08:00',
    endsAt: '2027-01-06T00:00:00+08:00',
    ...overrides,
  }
}

describe('announcements', () => {
  it('has no mistakes in the live list', () => {
    expect(announcementProblems(ANNOUNCEMENTS)).toEqual([])
  })

  it('shows on guest pages by default, exact home, prefixes and everywhere', () => {
    expect(showsOnPage(undefined, '/')).toBe(true)
    expect(showsOnPage(undefined, '/listings/abc')).toBe(true)
    expect(showsOnPage(undefined, '/u/abc')).toBe(true)
    expect(showsOnPage(undefined, '/settings')).toBe(false)
    expect(showsOnPage(['/'], '/settings')).toBe(false)
    expect(showsOnPage(['/settings'], '/settings')).toBe(true)
    expect(showsOnPage(['*'], '/messages/1')).toBe(true)
  })

  it('waits for the viewer before showing an audience-only line', () => {
    expect(matchesAudience(undefined, {})).toBe(true)
    expect(matchesAudience('signedIn', {})).toBe(false)
    expect(matchesAudience('signedIn', { signedIn: true })).toBe(true)
    expect(matchesAudience('signedOut', { signedIn: null })).toBe(false)
    expect(matchesAudience('signedOut', { signedIn: false })).toBe(true)
    expect(matchesAudience('hosts', { signedIn: true, isHost: null })).toBe(false)
    expect(matchesAudience('hosts', { signedIn: true, isHost: true })).toBe(true)
    expect(matchesAudience('nobody', { signedIn: true })).toBe(false)
  })

  it('picks the first live, matching, unclosed one', () => {
    const list = [
      item({ id: 'old', endsAt: '2026-12-18T00:00:00+08:00' }),
      item({ id: 'future', startsAt: '2026-12-25T00:00:00+08:00' }),
      item({ id: 'hosts', audience: 'hosts' }),
      item({ id: 'closed' }),
      item({ id: 'shown' }),
      item({ id: 'later' }),
    ]
    const picked = pickAnnouncement({
      announcements: list,
      pathname: '/',
      now: NOW,
      viewer: { signedIn: true, isHost: false },
      isClosed: (id) => id === 'closed',
    })
    expect(picked.id).toBe('shown')
    expect(pickAnnouncement({ announcements: list, pathname: '/settings', now: NOW })).toBeNull()
    expect(
      pickAnnouncement({ announcements: list, pathname: '/', now: NOW, ignoreAudience: true, isClosed: () => false }).id,
    ).toBe('hosts')
  })

  it('ends exactly at endsAt', () => {
    const list = [item()]
    expect(pickAnnouncement({ announcements: list, pathname: '/', now: Date.parse(list[0].endsAt) - 1 })).not.toBeNull()
    expect(pickAnnouncement({ announcements: list, pathname: '/', now: Date.parse(list[0].endsAt) })).toBeNull()
  })

  it('names mistakes in an entry', () => {
    const problems = announcementProblems([
      item({ id: 'dup' }),
      item({ id: 'dup' }),
      { text: 'No id', startsAt: 'soon', endsAt: '2026-12-01T00:00:00+08:00' },
      item({ id: 'backwards', endsAt: '2026-12-01T00:00:00+08:00' }),
      item({ id: 'aud', audience: 'admins' }),
      item({ id: 'link', link: { to: 'https://example.com', label: 'Go' } }),
      item({ id: 'nolabel', link: { to: '/settings' } }),
      item({ id: 'both', link: { to: '/settings', href: 'https://example.com', label: 'Go' } }),
      item({ id: 'http', link: { href: 'http://example.com', label: 'Go' } }),
      item({ id: 'long', short: undefined, text: 'This line is much too long to fit on a small phone' }),
    ])
    expect(problems).toEqual([
      'dup: id used twice',
      'entry 3: missing id',
      'entry 3: startsAt is not a date',
      'backwards: endsAt is not after startsAt',
      'aud: unknown audience "admins"',
      'link: link.to must be a path on TryKai',
      'nolabel: link needs a label and one of to or href',
      'both: link needs a label and one of to or href',
      'http: link.href must be an https:// address',
      'long: phone line is over 34 characters; add a shorter "short"',
    ])
  })

  it('keeps one closed flag per id', () => {
    expect(dismissKey('x')).toBe('trykai:announcement-closed:x')
  })
})

describe('pickAnnouncement while the viewer loads', () => {
  it('waits on a higher audience line instead of flashing a lower one', () => {
    const list = [item({ id: 'hosts', audience: 'hosts' }), item({ id: 'all' })]
    expect(pickAnnouncement({ announcements: list, pathname: '/', now: NOW, viewer: {} })).toBeNull()
    expect(
      pickAnnouncement({ announcements: list, pathname: '/', now: NOW, viewer: { signedIn: true, isHost: null } }),
    ).toBeNull()
    expect(
      pickAnnouncement({ announcements: list, pathname: '/', now: NOW, viewer: { signedIn: true, isHost: false } }).id,
    ).toBe('all')
    expect(pickAnnouncement({ announcements: list, pathname: '/', now: NOW, viewer: { signedIn: false } }).id).toBe(
      'all',
    )
  })
})

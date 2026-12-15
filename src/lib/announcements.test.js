import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ANNOUNCEMENTS,
  announcementProblems,
  dismissKey,
  OPEN_WHATS_NEW_EVENT,
  openWhatsNew,
  previewAnnouncement,
  shortDate,
  showsPreviewOn,
  whatsNewSections,
} from './announcements'

const NOW = Date.parse('2026-12-20T12:00:00+08:00')

const update = (overrides = {}) => ({ id: 'u', kind: 'update', date: '2026-12-15', title: 'Follow us on TikTok', ...overrides })

const LIST = [
  update({ id: 'old-update', date: '2026-12-01', title: 'Older update' }),
  update({ id: 'new-update', date: '2026-12-15', title: 'Newer update' }),
  update({ id: 'future-update', date: '2026-12-25', title: 'Not out yet' }),
  { id: 'wip', kind: 'inProgress', title: 'Messages' },
  { id: 'fix-a', kind: 'fix', date: '2026-12-10', title: 'Fixed A' },
  { id: 'fix-b', kind: 'fix', date: '2026-12-14', title: 'Fixed B' },
]

describe('announcements', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('has no mistakes in the live list', () => {
    expect(announcementProblems(ANNOUNCEMENTS)).toEqual([])
  })

  it('groups the card into Updates, In progress and Bug fixes, newest first, nothing early', () => {
    const sections = whatsNewSections(LIST, NOW)
    expect(sections.map((section) => section.title)).toEqual(['Updates', 'In progress', 'Bug fixes'])
    expect(sections[0].items.map((item) => item.id)).toEqual(['new-update', 'old-update'])
    expect(sections[1].items.map((item) => item.id)).toEqual(['wip'])
    expect(sections[2].items.map((item) => item.id)).toEqual(['fix-b', 'fix-a'])
  })

  it('leaves empty sections out', () => {
    expect(whatsNewSections([{ id: 'wip', kind: 'inProgress', title: 'Messages' }], NOW).map((s) => s.kind)).toEqual([
      'inProgress',
    ])
    expect(whatsNewSections([], NOW)).toEqual([])
  })

  it('previews the newest update on guest pages for 21 days, unless closed', () => {
    expect(previewAnnouncement({ announcements: LIST, pathname: '/', now: NOW }).id).toBe('new-update')
    expect(previewAnnouncement({ announcements: LIST, pathname: '/listings/abc', now: NOW }).id).toBe('new-update')
    expect(previewAnnouncement({ announcements: LIST, pathname: '/settings', now: NOW })).toBeNull()
    expect(
      previewAnnouncement({ announcements: LIST, pathname: '/', now: NOW, isClosed: (id) => id === 'new-update' }),
    ).toBeNull()
    const lastMoment = Date.parse('2027-01-05T00:00:00+08:00') - 1
    const released = LIST.filter((item) => item.id !== 'future-update')
    expect(previewAnnouncement({ announcements: released, pathname: '/', now: lastMoment }).id).toBe('new-update')
    expect(previewAnnouncement({ announcements: released, pathname: '/', now: lastMoment + 1 })).toBeNull()
    expect(previewAnnouncement({ announcements: [LIST[3], LIST[4]], pathname: '/', now: NOW })).toBeNull()
  })

  it('shows a future update from its Singapore day', () => {
    const christmas = Date.parse('2026-12-25T00:00:00+08:00')
    expect(previewAnnouncement({ announcements: LIST, pathname: '/', now: christmas - 1 }).id).toBe('new-update')
    expect(previewAnnouncement({ announcements: LIST, pathname: '/', now: christmas }).id).toBe('future-update')
  })

  it('matches pages exactly for home and by prefix otherwise', () => {
    expect(showsPreviewOn('/')).toBe(true)
    expect(showsPreviewOn('/u/abc')).toBe(true)
    expect(showsPreviewOn('/login')).toBe(false)
  })

  it('formats dates as a short Singapore day', () => {
    expect(shortDate('2026-12-15')).toBe('15 Dec')
    expect(shortDate('soon')).toBe('')
  })

  it('opens the card through a window event', () => {
    const listener = vi.fn()
    window.addEventListener(OPEN_WHATS_NEW_EVENT, listener)
    openWhatsNew()
    window.removeEventListener(OPEN_WHATS_NEW_EVENT, listener)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('names mistakes in an entry', () => {
    const problems = announcementProblems([
      update({ id: 'dup' }),
      update({ id: 'dup' }),
      { kind: 'fix', date: '2026-12-01', title: 'No id' },
      update({ id: 'kind', kind: 'feature' }),
      update({ id: 'nodate', date: undefined }),
      { id: 'wip', kind: 'inProgress', title: 'Fine without a date' },
      update({ id: 'notitle', title: '' }),
      update({ id: 'link', link: { to: 'https://example.com', label: 'Go' } }),
      update({ id: 'nolabel', link: { to: '/settings' } }),
      update({ id: 'both', link: { to: '/settings', href: 'https://example.com', label: 'Go' } }),
      update({ id: 'http', link: { href: 'http://example.com', label: 'Go' } }),
      update({ id: 'long', title: 'This line is much too long to fit on a small phone' }),
      { id: 'longfix', kind: 'fix', date: '2026-12-01', title: 'Bug fix lines can be as long as they need to be.' },
    ])
    expect(problems).toEqual([
      'dup: id used twice',
      'entry 3: missing id',
      'kind: kind must be one of update, inProgress, fix',
      'nodate: date must be YYYY-MM-DD',
      'notitle: missing title',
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

import { describe, expect, it, vi } from 'vitest'
import {
  ANNOUNCEMENTS,
  announcementProblems,
  dismissKey,
  featureOn,
  OPEN_WHATS_NEW_EVENT,
  openWhatsNew,
  previewAnnouncements,
  shortDate,
  showsPreviewOn,
  whatsNewItems,
} from './announcements'

const NOW = Date.parse('2026-12-20T12:00:00+08:00')

const update = (overrides = {}) => ({ id: 'u', date: '2026-12-15', title: 'Follow us on TikTok', ...overrides })

const LIST = [
  update({ id: 'tiktok', date: '2026-12-15' }),
  update({ id: 'instagram', date: '2026-12-15', title: 'Follow us on Instagram' }),
  update({ id: 'quiet', date: '2026-12-12', bar: false }),
  update({ id: 'old', date: '2026-11-01' }),
  update({ id: 'future', date: '2026-12-25' }),
]

const ids = (items) => items.map((item) => item.id)

describe('announcements', () => {
  it('has no mistakes in the live list', () => {
    expect(announcementProblems(ANNOUNCEMENTS)).toEqual([])
  })

  it('rotates Messages (where it is on), date requests, TikTok and Instagram in the bar today', () => {
    const today = Date.parse('2026-12-18T12:00:00+08:00')
    expect(ids(previewAnnouncements({ pathname: '/', now: today, features: { messages: () => false } }))).toEqual([
      '2026-12-suggest-a-time',
      '2026-12-follow-tiktok',
      '2026-12-follow-instagram',
    ])
    expect(ids(previewAnnouncements({ pathname: '/', now: today, features: { messages: () => true } }))).toEqual([
      '2026-12-messages',
      '2026-12-suggest-a-time',
      '2026-12-follow-tiktok',
      '2026-12-follow-instagram',
    ])
  })

  it('lists every update that is out in the card, newest first, same day in list order', () => {
    expect(ids(whatsNewItems(LIST, NOW))).toEqual(['tiktok', 'instagram', 'quiet', 'old'])
    expect(whatsNewItems([], NOW)).toEqual([])
  })

  it('rotates recent bar updates on guest pages, leaving out bar: false, old and closed ones', () => {
    expect(ids(previewAnnouncements({ announcements: LIST, pathname: '/', now: NOW }))).toEqual(['tiktok', 'instagram'])
    expect(ids(previewAnnouncements({ announcements: LIST, pathname: '/u/abc', now: NOW }))).toEqual([
      'tiktok',
      'instagram',
    ])
    expect(previewAnnouncements({ announcements: LIST, pathname: '/settings', now: NOW })).toEqual([])
    expect(
      ids(previewAnnouncements({ announcements: LIST, pathname: '/', now: NOW, isClosed: (id) => id === 'tiktok' })),
    ).toEqual(['instagram'])
  })

  it('keeps an update in the bar for 21 days from its Singapore day', () => {
    const end = Date.parse('2027-01-05T00:00:00+08:00')
    const list = [update({ id: 'tiktok' })]
    expect(ids(previewAnnouncements({ announcements: list, pathname: '/', now: end - 1 }))).toEqual(['tiktok'])
    expect(previewAnnouncements({ announcements: list, pathname: '/', now: end })).toEqual([])
  })

  it('shows a future update from its day', () => {
    const christmas = Date.parse('2026-12-25T00:00:00+08:00')
    expect(ids(whatsNewItems(LIST, christmas - 1))).not.toContain('future')
    expect(ids(whatsNewItems(LIST, christmas))[0]).toBe('future')
  })

  it('matches pages exactly for home and by prefix otherwise', () => {
    expect(showsPreviewOn('/')).toBe(true)
    expect(showsPreviewOn('/listings/abc')).toBe(true)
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
      { date: '2026-12-01', title: 'No id' },
      update({ id: 'nodate', date: undefined }),
      update({ id: 'baddate', date: '15 Dec' }),
      update({ id: 'notitle', title: '' }),
      update({ id: 'link', link: { to: 'https://example.com', label: 'Go' } }),
      update({ id: 'nolabel', link: { to: '/settings' } }),
      update({ id: 'both', link: { to: '/settings', href: 'https://example.com', label: 'Go' } }),
      update({ id: 'http', link: { href: 'http://example.com', label: 'Go' } }),
      update({ id: 'long', title: 'This line is much too long to fit on a small phone' }),
      update({ id: 'short-ok', title: 'This line is much too long to fit on a small phone', short: 'Fits' }),
      update({ id: 'needs', needs: 'video-calls' }),
    ])
    expect(problems).toEqual([
      'dup: id used twice',
      'entry 3: missing id',
      'nodate: date must be YYYY-MM-DD',
      'baddate: date must be YYYY-MM-DD',
      'notitle: missing title',
      'link: link.to must be a path on TryKai',
      'nolabel: link needs a label and one of to or href',
      'both: link needs a label and one of to or href',
      'http: link.href must be an https:// address',
      'long: phone line is over 34 characters; add a shorter "short"',
      'needs: needs must be one of messages',
    ])
  })

  it('shows an update that needs a feature only where that switch is on', () => {
    const list = [update({ id: 'chat', date: '2026-12-18', needs: 'messages' }), update({ id: 'plain' })]
    const off = { messages: () => false }
    const on = { messages: () => true }
    expect(ids(whatsNewItems(list, NOW, off))).toEqual(['plain'])
    expect(ids(whatsNewItems(list, NOW, on))).toEqual(['chat', 'plain'])
    expect(ids(previewAnnouncements({ announcements: list, pathname: '/', now: NOW, features: off }))).toEqual(['plain'])
    expect(featureOn(undefined, off)).toBe(true)
    expect(featureOn('messages', on)).toBe(true)
    expect(featureOn('unknown', on)).toBe(false)
  })

  it('follows the real messages switch by default', () => {
    vi.stubEnv('VITE_MESSAGES_ENABLED', '')
    expect(featureOn('messages')).toBe(false)
    vi.stubEnv('VITE_MESSAGES_ENABLED', 'true')
    expect(featureOn('messages')).toBe(true)
    vi.unstubAllEnvs()
  })

  it('keeps one closed flag per id', () => {
    expect(dismissKey('x')).toBe('trykai:announcement-closed:x')
  })
})

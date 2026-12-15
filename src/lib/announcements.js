import { TRYKAI_SOCIALS } from './socials'

/**
 * Update announcements: one short line under the nav (AnnouncementBar,
 * DECISIONS.md, 15 December 2026). Add an entry here and deploy; no migration.
 *
 * Rules of thumb:
 * - Only for something a user can now do. Small fixes are not announced.
 * - Lead with the action: "Add your TikTok to your profile", not "We've
 *   updated profiles". `short` must fit a 360px phone (about 30 characters).
 * - Two to three weeks between `startsAt` and `endsAt`. One live at a time:
 *   if two overlap, the first one in the list wins.
 * - Never reuse an `id`: closing hides that id for good on that browser.
 *   Changing the copy of a live announcement? Give it a new id only if people
 *   who closed it should see it again.
 *
 * Fields:
 *   id        unique, e.g. '2026-12-tiktok-profile'
 *   text      the line on tablets and desktops
 *   short     the line on phones (optional; falls back to `text`)
 *   icon      an Icon name, or 'tiktok' / 'instagram' (optional; defaults to 'sparkle')
 *   details   one or two sentences shown when the bar is tapped (optional)
 *   link      { to: '/settings', label: 'Edit profile' } for a TryKai page, or
 *             { href: 'https://…', label: '@trykai.sg' } for another site, which
 *             opens in a new tab (optional)
 *   startsAt  ISO time with +08:00; shown from then
 *   endsAt    ISO time with +08:00; hidden from then
 *   pages     path prefixes it shows on (optional; defaults to GUEST_PAGES).
 *             '/' means the home page only; ['*'] means every page.
 *   audience  'everyone' (default), 'signedIn', 'signedOut' or 'hosts'
 *
 * Example:
 *   {
 *     id: '2026-12-tiktok-profile',
 *     text: 'Add your TikTok to your profile',
 *     short: 'Add your TikTok',
 *     details: 'Guests can now open your TikTok from your profile, next to Instagram.',
 *     link: { to: '/settings', label: 'Edit profile' },
 *     startsAt: '2026-12-16T00:00:00+08:00',
 *     endsAt: '2027-01-06T00:00:00+08:00',
 *     audience: 'signedIn',
 *   }
 */
export const ANNOUNCEMENTS = [
  // Newest first. Leave past ones here for a while as a record, or delete them.
  {
    id: '2026-12-follow-tiktok',
    text: 'Follow TryKai on TikTok',
    short: 'Follow us on TikTok',
    icon: 'tiktok',
    link: { href: TRYKAI_SOCIALS.tiktok, label: '@trykai.sg' },
    startsAt: '2026-12-15T00:00:00+08:00',
    endsAt: '2027-01-05T00:00:00+08:00',
  },
]

/** Browse, listing and profile pages: where the launch banner used to show. */
export const GUEST_PAGES = ['/', '/listings/', '/u/']

export const AUDIENCES = ['everyone', 'signedIn', 'signedOut', 'hosts']

const DISMISS_PREFIX = 'trykai:announcement-closed:'

export function dismissKey(id) {
  return `${DISMISS_PREFIX}${id}`
}

export function showsOnPage(pages, pathname) {
  const list = pages && pages.length ? pages : GUEST_PAGES
  return list.some((page) => {
    if (page === '*') return true
    if (page === '/') return pathname === '/'
    return pathname === page || pathname.startsWith(page)
  })
}

function isLive(item, now) {
  const start = Date.parse(item.startsAt)
  const end = Date.parse(item.endsAt)
  if (Number.isNaN(start) || Number.isNaN(end)) return false
  return now >= start && now < end
}

/**
 * Whether this viewer may see it. `viewer` is { signedIn, isHost } with
 * `null` for a value still loading: an audience that depends on it waits,
 * so the bar never shows to the wrong person and then vanishes.
 */
export function matchesAudience(audience = 'everyone', viewer = {}) {
  const { signedIn = null, isHost = null } = viewer
  switch (audience) {
    case 'everyone':
      return true
    case 'signedIn':
      return signedIn === true
    case 'signedOut':
      return signedIn === false
    case 'hosts':
      return signedIn === true && isHost === true
    default:
      return false
  }
}

/** True when this audience needs `isHost`, so the bar only reads it then. */
export function needsHostCheck(audience) {
  return audience === 'hosts'
}

/**
 * The announcement to show, or null. `isClosed(id)` says whether this browser
 * closed it before. `ignoreAudience` finds the first one live on this page
 * for anybody, so the bar knows whether it needs to read the session.
 */
export function pickAnnouncement({
  announcements = ANNOUNCEMENTS,
  pathname,
  now = Date.now(),
  viewer = {},
  isClosed = () => false,
  ignoreAudience = false,
}) {
  for (const item of announcements) {
    if (!item?.id || !item.text || !isLive(item, now) || !showsOnPage(item.pages, pathname) || isClosed(item.id)) continue
    if (ignoreAudience) return item
    // Still loading who this is: wait rather than show a lower one first.
    if (audienceUnknown(item.audience, viewer)) return null
    if (matchesAudience(item.audience, viewer)) return item
  }
  return null
}

function audienceUnknown(audience = 'everyone', { signedIn = null, isHost = null } = {}) {
  if (audience === 'everyone' || !AUDIENCES.includes(audience)) return false
  if (signedIn === null) return true
  return audience === 'hosts' && signedIn === true && isHost === null
}

/**
 * Mistakes in the list, as readable strings. Run by the test suite so a bad
 * entry fails CI instead of quietly never showing.
 */
export function announcementProblems(announcements = ANNOUNCEMENTS) {
  const problems = []
  const seen = new Set()
  announcements.forEach((item, i) => {
    const name = item?.id || `entry ${i + 1}`
    if (!item?.id) problems.push(`${name}: missing id`)
    else if (seen.has(item.id)) problems.push(`${name}: id used twice`)
    seen.add(item?.id)
    if (!item?.text) problems.push(`${name}: missing text`)
    const start = Date.parse(item?.startsAt)
    const end = Date.parse(item?.endsAt)
    if (Number.isNaN(start)) problems.push(`${name}: startsAt is not a date`)
    if (Number.isNaN(end)) problems.push(`${name}: endsAt is not a date`)
    if (!Number.isNaN(start) && !Number.isNaN(end) && end <= start) problems.push(`${name}: endsAt is not after startsAt`)
    if (item?.audience && !AUDIENCES.includes(item.audience)) problems.push(`${name}: unknown audience "${item.audience}"`)
    if (item?.link) {
      const { to, href, label } = item.link
      if (!label || Boolean(to) === Boolean(href)) problems.push(`${name}: link needs a label and one of to or href`)
      if (to && !to.startsWith('/')) problems.push(`${name}: link.to must be a path on TryKai`)
      if (href && !href.startsWith('https://')) problems.push(`${name}: link.href must be an https:// address`)
    }
    if ((item?.short ?? item?.text ?? '').length > 34) problems.push(`${name}: phone line is over 34 characters; add a shorter "short"`)
  })
  return problems
}

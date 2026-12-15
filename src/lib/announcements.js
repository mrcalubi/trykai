import { TRYKAI_SOCIALS } from './socials'

/**
 * What's new (DECISIONS.md, 15 and 16 December 2026). One list, three
 * sections in the card: Updates, In progress, Bug fixes. The newest Update
 * is previewed in the bar under the nav for PREVIEW_DAYS; tapping the bar,
 * or "What's new" in the footer, opens the card. Add an entry and deploy;
 * no migration.
 *
 * Rules of thumb:
 * - Updates: something a user can now do. Lead with the action ("Follow
 *   TryKai on TikTok", not "We've updated our socials").
 * - In progress: only what is really being built and safe to say out loud.
 *   Move it to Updates (new id) when it ships.
 * - Bug fixes: one line a guest or host would notice. Internal fixes stay out.
 * - Never reuse an `id`: closing the bar hides that id for good on a browser.
 * - The bar's phone line (`short`, else `title`) must fit a 360px phone:
 *   34 characters at most.
 *
 * Fields:
 *   id      unique, e.g. '2026-12-follow-tiktok'
 *   kind    'update', 'inProgress' or 'fix'
 *   date    'YYYY-MM-DD', Singapore day it shipped. Required for updates and
 *           fixes; not shown before that day. In progress items have none.
 *   title   one line
 *   body    a sentence or two under the title (optional)
 *   short   the bar's line on phones, updates only (optional)
 *   icon    an Icon name, or 'tiktok' / 'instagram', for the bar (optional)
 *   link    { to: '/settings', label: 'Edit profile' } for a TryKai page, or
 *           { href: 'https://…', label: '@trykai.sg' } for another site,
 *           opened in a new tab (optional; shown in the card)
 */
export const ANNOUNCEMENTS = [
  // Newest first within each kind. Prune old ones every so often.
  {
    id: '2026-12-follow-tiktok',
    kind: 'update',
    date: '2026-12-15',
    title: 'Follow TryKai on TikTok',
    short: 'Follow us on TikTok',
    body: 'New sessions, hosts and behind-the-scenes clips.',
    icon: 'tiktok',
    link: { href: TRYKAI_SOCIALS.tiktok, label: '@trykai.sg' },
  },
  {
    id: '2026-12-promo-codes',
    kind: 'update',
    date: '2026-12-10',
    title: 'Promo codes at checkout',
    body: 'Got a code? Tap "Add a promo code" under the total and the discount comes off before you pay.',
  },
  {
    id: 'in-progress-messages',
    kind: 'inProgress',
    title: 'Messages',
    body: 'Ask a host a question before you book, and chat about your booking in one place.',
  },
  {
    id: '2026-12-fix-tiktok-link',
    kind: 'fix',
    date: '2026-12-14',
    title: 'TikTok links in our footer and emails now open the right account.',
  },
  {
    id: '2026-12-fix-promo-abandoned',
    kind: 'fix',
    date: '2026-12-14',
    title: 'A promo code from a checkout you left can be used again straight away.',
  },
  {
    id: '2026-12-fix-login-checkout',
    kind: 'fix',
    date: '2026-12-10',
    title: 'Logging in while booking keeps the time you picked and takes you back to checkout.',
  },
]

export const SECTIONS = [
  { kind: 'update', title: 'Updates' },
  { kind: 'inProgress', title: 'In progress' },
  { kind: 'fix', title: 'Bug fixes' },
]

/** How long the newest update stays in the bar. */
export const PREVIEW_DAYS = 21
/** Browse, listing and profile pages: where the bar shows. */
export const PREVIEW_PAGES = ['/', '/listings/', '/u/']
/** Footer and bar both open the card through this window event. */
export const OPEN_WHATS_NEW_EVENT = 'trykai:open-whats-new'

const KINDS = SECTIONS.map((section) => section.kind)
const DISMISS_PREFIX = 'trykai:announcement-closed:'
const DAY_MS = 86_400_000

export function dismissKey(id) {
  return `${DISMISS_PREFIX}${id}`
}

export function openWhatsNew() {
  window.dispatchEvent(new Event(OPEN_WHATS_NEW_EVENT))
}

export function showsPreviewOn(pathname) {
  return PREVIEW_PAGES.some((page) => (page === '/' ? pathname === '/' : pathname.startsWith(page)))
}

/** Start of a Singapore day, in ms; NaN when not YYYY-MM-DD. */
function dayStart(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return Number.NaN
  return Date.parse(`${date}T00:00:00+08:00`)
}

function isOut(item, now) {
  if (item.kind === 'inProgress') return true
  const start = dayStart(item.date)
  return !Number.isNaN(start) && now >= start
}

/** "15 Dec", Singapore time. */
export function shortDate(date) {
  const start = dayStart(date)
  if (Number.isNaN(start)) return ''
  return new Date(start).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' })
}

/**
 * The card's sections, each { kind, title, items }, empty ones left out.
 * Dated items are newest first; nothing dated after today shows.
 */
export function whatsNewSections(announcements = ANNOUNCEMENTS, now = Date.now()) {
  return SECTIONS.map((section) => ({
    ...section,
    items: announcements
      .filter((item) => item?.id && item.title && item.kind === section.kind && isOut(item, now))
      .sort((a, b) => (dayStart(b.date) || 0) - (dayStart(a.date) || 0)),
  })).filter((section) => section.items.length > 0)
}

/** The update the bar previews, or null: the newest one out, for PREVIEW_DAYS, unless closed. */
export function previewAnnouncement({ announcements = ANNOUNCEMENTS, pathname, now = Date.now(), isClosed = () => false }) {
  if (!showsPreviewOn(pathname)) return null
  const newest = whatsNewSections(announcements, now).find((section) => section.kind === 'update')?.items[0]
  if (!newest) return null
  if (now >= dayStart(newest.date) + PREVIEW_DAYS * DAY_MS) return null
  return isClosed(newest.id) ? null : newest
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
    if (!item?.title) problems.push(`${name}: missing title`)
    if (!KINDS.includes(item?.kind)) problems.push(`${name}: kind must be one of ${KINDS.join(', ')}`)
    if (item?.kind !== 'inProgress' && Number.isNaN(dayStart(item?.date))) problems.push(`${name}: date must be YYYY-MM-DD`)
    if (item?.link) {
      const { to, href, label } = item.link
      if (!label || Boolean(to) === Boolean(href)) problems.push(`${name}: link needs a label and one of to or href`)
      if (to && !to.startsWith('/')) problems.push(`${name}: link.to must be a path on TryKai`)
      if (href && !href.startsWith('https://')) problems.push(`${name}: link.href must be an https:// address`)
    }
    if (item?.kind === 'update' && (item.short ?? item.title ?? '').length > 34) {
      problems.push(`${name}: phone line is over 34 characters; add a shorter "short"`)
    }
  })
  return problems
}

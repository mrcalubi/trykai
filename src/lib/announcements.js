import { messagesEnabled } from './features'
import { TRYKAI_SOCIALS } from './socials'

/**
 * What's new (DECISIONS.md, 15 to 18 December 2026). One list of updates.
 * Recent ones rotate in the bar under the nav for PREVIEW_DAYS; tapping the
 * bar, or "What's new" in the footer, opens the card with all of them. Add an
 * entry and deploy; no migration.
 *
 * Rules of thumb:
 * - Something a user can now do. Lead with the action ("Follow TryKai on
 *   TikTok", not "We've updated our socials"). Fixes and plans stay out.
 * - Keep the bar to two or three at once: give older or quieter ones
 *   `bar: false` so they are only in the card.
 * - Never reuse an `id`: closing the bar hides that id for good on a browser.
 * - The bar's phone line (`short`, else `title`) must fit a 360px phone:
 *   34 characters at most.
 *
 * Fields:
 *   id     unique, e.g. '2026-12-follow-tiktok'
 *   date   'YYYY-MM-DD', the Singapore day it shipped; nothing shows before it
 *   title  one line
 *   short  the bar's line on phones (optional)
 *   body   a sentence or two under the title in the card (optional)
 *   icon   an Icon name, or 'tiktok' / 'instagram', for the bar (optional)
 *   link   { to: '/settings', label: 'Edit profile' } for a TryKai page, or
 *          { href: 'https://…', label: '@trykai.sg' } for another site,
 *          opened in a new tab (optional; shown in the card)
 *   bar    false to keep it out of the bar (optional; defaults to true)
 *   needs  a feature switch it depends on, e.g. 'messages' (optional): the
 *          update shows only where that switch is on (src/lib/features.js),
 *          so it goes live with the feature. Set `date` to launch day when
 *          switching it on in production, or the bar's 21 days may be over.
 */
export const ANNOUNCEMENTS = [
  // Newest first. Prune old ones every so often.
  {
    id: '2026-12-messages',
    date: '2026-12-18',
    title: 'Message your host',
    body: 'Ask a host a question before you book, then keep chatting about your booking in the same conversation. Tap the chat icon at the top to see your messages.',
    icon: 'chat',
    link: { to: '/messages', label: 'Open Messages' },
    needs: 'messages',
  },
  {
    id: '2026-12-suggest-a-time',
    date: '2026-12-16',
    title: 'Suggest a time that suits you',
    short: 'Suggest a session time',
    body: 'No date that works? Suggest up to 3 times on a listing and we’ll ask the host. If they say yes, you can book it straight away.',
    icon: 'calendar',
    link: { to: '/', label: 'Find a session' },
  },
  {
    id: '2026-12-follow-tiktok',
    date: '2026-12-15',
    title: 'Follow TryKai on TikTok',
    short: 'Follow us on TikTok',
    body: 'New sessions, hosts and behind-the-scenes clips.',
    icon: 'tiktok',
    link: { href: TRYKAI_SOCIALS.tiktok, label: '@trykai.sg' },
  },
  {
    id: '2026-12-follow-instagram',
    date: '2026-12-15',
    title: 'Follow TryKai on Instagram',
    short: 'Follow us on Instagram',
    body: 'Photos from sessions, new hosts and what’s on this week.',
    icon: 'instagram',
    link: { href: TRYKAI_SOCIALS.instagram, label: '@trykai.sg' },
  },
  {
    id: '2026-12-promo-codes',
    date: '2026-12-10',
    title: 'Promo codes at checkout',
    body: 'Got a code? Tap "Add a promo code" under the total and the discount comes off before you pay.',
    bar: false,
  },
]

/** How long an update stays in the bar. */
export const PREVIEW_DAYS = 21
/** How long each update shows before the bar rotates to the next. */
export const ROTATE_MS = 5000
/** Browse, listing and profile pages: where the bar shows. */
export const PREVIEW_PAGES = ['/', '/listings/', '/u/']
/** Footer and bar both open the card through this window event. */
export const OPEN_WHATS_NEW_EVENT = 'trykai:open-whats-new'

/** Feature switches an update can depend on (`needs`). */
export const FEATURES = { messages: messagesEnabled }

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

/** "15 Dec", Singapore time. */
export function shortDate(date) {
  const start = dayStart(date)
  if (Number.isNaN(start)) return ''
  return new Date(start).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' })
}

/** Whether the feature an update `needs` is switched on here (true when it needs none). */
export function featureOn(needs, features = FEATURES) {
  if (!needs) return true
  return Boolean(features[needs]?.())
}

/**
 * The card: every update that is out and whose feature is on, newest first
 * (same day keeps list order).
 */
export function whatsNewItems(announcements = ANNOUNCEMENTS, now = Date.now(), features = FEATURES) {
  return announcements
    .filter((item) => item?.id && item.title && now >= dayStart(item.date) && featureOn(item.needs, features))
    .sort((a, b) => dayStart(b.date) - dayStart(a.date))
}

/** The updates the bar rotates through: out, in the bar, under PREVIEW_DAYS old, not closed. */
export function previewAnnouncements({
  announcements = ANNOUNCEMENTS,
  pathname,
  now = Date.now(),
  isClosed = () => false,
  features = FEATURES,
}) {
  if (!showsPreviewOn(pathname)) return []
  return whatsNewItems(announcements, now, features).filter(
    (item) => item.bar !== false && now < dayStart(item.date) + PREVIEW_DAYS * DAY_MS && !isClosed(item.id),
  )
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
    if (Number.isNaN(dayStart(item?.date))) problems.push(`${name}: date must be YYYY-MM-DD`)
    if (item?.link) {
      const { to, href, label } = item.link
      if (!label || Boolean(to) === Boolean(href)) problems.push(`${name}: link needs a label and one of to or href`)
      if (to && !to.startsWith('/')) problems.push(`${name}: link.to must be a path on TryKai`)
      if (href && !href.startsWith('https://')) problems.push(`${name}: link.href must be an https:// address`)
    }
    if (item?.needs && !(item.needs in FEATURES)) {
      problems.push(`${name}: needs must be one of ${Object.keys(FEATURES).join(', ')}`)
    }
    if ((item?.short ?? item?.title ?? '').length > 34) {
      problems.push(`${name}: phone line is over 34 characters; add a shorter "short"`)
    }
  })
  return problems
}

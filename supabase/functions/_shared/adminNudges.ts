// Nudges ("I'm keen", 00032) for the team, on the admin Telegram bot:
//   - an alert when a guest newly nudges a listing with no dates
//   - /nudges: every listing with open nudges, longest waiting first, with the
//     host's contact, so a founder can bump hosts who haven't added dates.
// Admin-only. Hosts still never see who is keen. Temporary: nudges go away
// when "request a date and time" replaces them.

import { publicDisplayName } from './email.ts'
import { INTEREST_OPEN_DAYS } from './interest.ts'
import type { TelegramMessage } from './telegram.ts'
import type { AdminClientLike } from './adminTelegram.ts'

const DAY_MS = 24 * 60 * 60 * 1000
/** Telegram's limit is 4096 characters; leave room for the footer. */
const MAX_TEXT = 3800
export const NUDGE_DIGEST_MAX_LISTINGS = 15

type NameLike = { display_name?: string | null; full_name?: string | null } | null | undefined

type RawInterest = {
  listing_id?: string | null
  created_at?: string | null
  updated_at?: string | null
  group_size?: number | null
  guest?: NameLike
  listings?: {
    id?: string | null
    title?: string | null
    is_active?: boolean | null
    host?: (NameLike & { email?: string | null; phone?: string | null }) | null
  } | null
}

export type NudgedListing = {
  listingId: string
  title: string
  hostName: string
  hostEmail: string | null
  hostPhone: string | null
  keenCount: number
  people: number
  guestNames: string[]
  firstNudgeAt: string
  lastNudgeAt: string
  hostEmailedAt: string | null
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

function ms(iso: string | null | undefined): number {
  const value = iso ? new Date(iso).getTime() : NaN
  return Number.isNaN(value) ? 0 : value
}

/** Open nudges grouped by listing, longest waiting (oldest open nudge) first. */
export function groupOpenNudges(
  rows: RawInterest[],
  hostNotices: { listing_id?: string | null; notified_at?: string | null }[],
): NudgedListing[] {
  const emailedAt = new Map<string, string>()
  for (const notice of hostNotices ?? []) {
    if (notice?.listing_id && notice.notified_at) emailedAt.set(notice.listing_id, notice.notified_at)
  }
  const byListing = new Map<string, NudgedListing>()
  for (const row of rows ?? []) {
    const listing = one(row.listings)
    const id = row.listing_id || listing?.id
    if (!id || listing?.is_active === false) continue
    const host = one(listing?.host)
    const nudgedAt = row.updated_at || row.created_at || ''
    let group = byListing.get(id)
    if (!group) {
      group = {
        listingId: id,
        title: listing?.title || 'Untitled listing',
        hostName: publicDisplayName(host) || 'Host',
        hostEmail: host?.email ?? null,
        hostPhone: host?.phone ?? null,
        keenCount: 0,
        people: 0,
        guestNames: [],
        firstNudgeAt: nudgedAt,
        lastNudgeAt: nudgedAt,
        hostEmailedAt: emailedAt.get(id) ?? null,
      }
      byListing.set(id, group)
    }
    group.keenCount += 1
    group.people += Math.max(1, Number(row.group_size) || 1)
    const name = publicDisplayName(one(row.guest))
    if (name) group.guestNames.push(name)
    if (ms(nudgedAt) < ms(group.firstNudgeAt)) group.firstNudgeAt = nudgedAt
    if (ms(nudgedAt) > ms(group.lastNudgeAt)) group.lastNudgeAt = nudgedAt
  }
  return [...byListing.values()].sort((a, b) => ms(a.firstNudgeAt) - ms(b.firstNudgeAt))
}

/** Open = not yet told about new dates, nudged in the last 30 days (00032). */
export async function loadOpenNudges(admin: AdminClientLike, nowMs = Date.now()): Promise<NudgedListing[]> {
  const since = new Date(nowMs - INTEREST_OPEN_DAYS * DAY_MS).toISOString()
  const { data, error } = await admin
    .from('listing_interests')
    .select(
      'listing_id, created_at, updated_at, group_size, ' +
        'guest:users!guest_id (display_name, full_name), ' +
        'listings (id, title, is_active, host:users!host_id (display_name, full_name, email, phone))',
    )
    .is('notified_at', null)
    .gt('updated_at', since)
  if (error) throw new Error(`open nudges: ${error.message ?? 'query failed'}`)
  const ids = [...new Set(((data ?? []) as RawInterest[]).map((row) => row.listing_id).filter(Boolean))]
  let notices: { listing_id?: string | null; notified_at?: string | null }[] = []
  if (ids.length) {
    const { data: noticeRows } = await admin
      .from('listing_interest_host_notices')
      .select('listing_id, notified_at')
      .in('listing_id', ids)
    notices = noticeRows ?? []
  }
  return groupOpenNudges((data ?? []) as RawInterest[], notices)
}

export function ago(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'unknown'
  const days = Math.floor((nowMs - ms(iso)) / DAY_MS)
  if (days <= 0) return 'today'
  return days === 1 ? '1 day ago' : `${days} days ago`
}

function shortDate(iso: string): string {
  return new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' }).format(
    new Date(iso),
  )
}

function names(list: string[]): string {
  if (list.length <= 3) return list.join(', ')
  return `${list.slice(0, 3).join(', ')} +${list.length - 3}`
}

function keenLine(group: NudgedListing): string {
  const who = group.guestNames.length ? ` (${names(group.guestNames)})` : ''
  const people = group.people > group.keenCount ? `, ${group.people} people` : ''
  return `${group.keenCount} keen${people}${who}`
}

/** The /nudges reply. */
export function formatNudgeDigest(groups: NudgedListing[], nowMs: number, siteUrl?: string): string {
  if (!groups.length) return 'No open nudges. Every nudged listing has dates, or nobody is waiting.'
  const site = (siteUrl || 'https://trykai.sg').replace(/\/+$/, '')
  const totalKeen = groups.reduce((sum, g) => sum + g.keenCount, 0)
  const header =
    `Open nudges: ${groups.length} ${groups.length === 1 ? 'listing' : 'listings'}, ` +
    `${totalKeen} ${totalKeen === 1 ? 'guest' : 'guests'} waiting for dates. Longest waiting first.`
  const blocks: string[] = []
  let length = header.length
  const shown = groups.slice(0, NUDGE_DIGEST_MAX_LISTINGS)
  for (const [index, g] of shown.entries()) {
    const contact = [g.hostPhone, g.hostEmail].filter(Boolean).join(' · ') || 'no contact on file'
    const emailed = g.hostEmailedAt ? `host emailed ${shortDate(g.hostEmailedAt)}` : 'host not emailed yet'
    const block = [
      `${index + 1}. ${g.title} · ${g.hostName}`,
      `${keenLine(g)} · first nudge ${ago(g.firstNudgeAt, nowMs)} · ${emailed}`,
      `Bump: ${contact}`,
      `${site}/listings/${g.listingId}`,
    ].join('\n')
    if (length + block.length + 2 > MAX_TEXT) break
    blocks.push(block)
    length += block.length + 2
  }
  const hidden = groups.length - blocks.length
  const footer = hidden > 0 ? `\n\n+${hidden} more. Oldest are shown first.` : ''
  return `${header}\n\n${blocks.join('\n\n')}${footer}`
}

/** Alert when a guest newly nudges a listing. */
export function nudgeAlertMessage(o: {
  guestName: string
  listingId: string
  listingTitle: string
  hostName: string
  keenCount: number
  siteUrl?: string
}): TelegramMessage {
  const site = (o.siteUrl || 'https://trykai.sg').replace(/\/+$/, '')
  const waiting = o.keenCount === 1 ? '1 guest waiting' : `${o.keenCount} guests waiting`
  return {
    text:
      `Nudge: ${o.guestName} is keen on ${o.listingTitle} (${o.hostName}), which has no dates. ` +
      `${waiting}. Send /nudges for every listing to bump.`,
    url: `${site}/listings/${o.listingId}`,
    label: 'Open listing',
  }
}

/**
 * Whether a tap is a new nudge worth an alert: no row yet, or the old one was
 * answered (host added dates) or had lapsed past 30 days. Editing chips on an
 * open nudge is not.
 */
export function isNewNudge(
  existing: { notified_at?: string | null; updated_at?: string | null } | null | undefined,
  nowMs: number,
): boolean {
  if (!existing) return true
  if (existing.notified_at) return true
  return nowMs - ms(existing.updated_at) > INTEREST_OPEN_DAYS * DAY_MS
}

// Date requests (00070; DECISIONS.md, 16 December 2026). A guest suggests up
// to 3 start times; the host accepts one, which opens a session, or declines.
// Shared with the listing page and Hosting so the limits, the server and the
// notifications agree.

import type { TelegramMessage } from './telegram.ts'
import type { PushMessage } from './webPush.ts'

export const DATE_REQUEST_MAX_OPTIONS = 3
export const DATE_REQUEST_MAX_GROUP = 10
/** A suggested time must be at least this far away, or the cutoff if longer. */
export const DATE_REQUEST_MIN_LEAD_HOURS = 24
export const DATE_REQUEST_MAX_DAYS_AHEAD = 60
/** A guest editing a pending request re-notifies the host at most this often. */
export const HOST_REQUEST_NOTIFY_GAP_MS = 60 * 60 * 1000
export const DATE_REQUESTS_OFF_ERROR = "This host isn't taking date requests for this listing."

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TIME_ZONE = 'Asia/Singapore'

export type SendRequest = {
  action: 'send'
  listingId: string
  options: string[]
  groupSize: number
  typeId: string | null
  locationId: string | null
}
export type AcceptRequest = { action: 'accept'; requestId: string; startsAt: string }
export type DeclineRequest = { action: 'decline'; requestId: string }
export type DateRequestAction = SendRequest | AcceptRequest | DeclineRequest

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

function optionalUuid(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null
  return typeof value === 'string' && UUID.test(value) ? value : undefined
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function parseDateRequestBody(body: unknown): Parsed<DateRequestAction> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' }
  const raw = body as Record<string, unknown>
  const action = raw.action ?? 'send'

  if (action === 'accept' || action === 'decline') {
    const requestId = typeof raw.request_id === 'string' ? raw.request_id : ''
    if (!UUID.test(requestId)) return { ok: false, error: 'request_id is required' }
    if (action === 'decline') return { ok: true, value: { action, requestId } }
    const startsAt = typeof raw.starts_at === 'string' ? raw.starts_at : ''
    if (!isoOrNull(startsAt)) return { ok: false, error: 'starts_at is required' }
    // Passed through as given: the database matches it against the stored times.
    return { ok: true, value: { action, requestId, startsAt } }
  }

  if (action !== 'send') return { ok: false, error: 'Unknown action' }

  const listingId = typeof raw.listing_id === 'string' ? raw.listing_id : ''
  if (!UUID.test(listingId)) return { ok: false, error: 'listing_id is required' }

  if (!Array.isArray(raw.options)) return { ok: false, error: 'Pick at least one time.' }
  const options: string[] = []
  for (const item of raw.options) {
    const iso = isoOrNull(item)
    if (!iso) return { ok: false, error: 'One of those times is not a real time.' }
    options.push(iso)
  }

  const group = raw.group_size === undefined ? 1 : Number(raw.group_size)
  if (!Number.isInteger(group) || group < 1 || group > DATE_REQUEST_MAX_GROUP) {
    return { ok: false, error: `Group size must be 1 to ${DATE_REQUEST_MAX_GROUP}` }
  }

  const typeId = optionalUuid(raw.type_id)
  const locationId = optionalUuid(raw.location_id)
  if (typeId === undefined || locationId === undefined) return { ok: false, error: 'Invalid request' }

  return { ok: true, value: { action, listingId, options, groupSize: group, typeId, locationId } }
}

/** Earliest a guest may suggest: 24 hours out, or the listing's cutoff if longer. */
export function earliestRequestMs(cutoffHours: number | null | undefined, nowMs = Date.now()): number {
  const cutoff = Math.max(0, Number(cutoffHours) || 0)
  return nowMs + Math.max(DATE_REQUEST_MIN_LEAD_HOURS, cutoff) * HOUR_MS
}

export function latestRequestMs(nowMs = Date.now()): number {
  return nowMs + DATE_REQUEST_MAX_DAYS_AHEAD * DAY_MS
}

/**
 * 1 to 3 distinct times inside the request window, whole minutes, soonest
 * first. The same rule runs in the browser before sending.
 */
export function checkRequestOptions(
  options: string[],
  cutoffHours: number | null | undefined,
  nowMs = Date.now(),
): Parsed<string[]> {
  const unique = [...new Set(options.map((iso) => new Date(iso).getTime()))].sort((a, b) => a - b)
  if (unique.length === 0) return { ok: false, error: 'Pick at least one time.' }
  if (unique.length > DATE_REQUEST_MAX_OPTIONS) {
    return { ok: false, error: `Suggest up to ${DATE_REQUEST_MAX_OPTIONS} times.` }
  }
  const earliest = earliestRequestMs(cutoffHours, nowMs)
  const latest = latestRequestMs(nowMs)
  for (const ms of unique) {
    if (!Number.isFinite(ms)) return { ok: false, error: 'One of those times is not a real time.' }
    if (ms < earliest) return { ok: false, error: tooSoonMessage(cutoffHours) }
    if (ms > latest) {
      return { ok: false, error: `Pick times within the next ${DATE_REQUEST_MAX_DAYS_AHEAD} days.` }
    }
    if (ms % 60000 !== 0) return { ok: false, error: 'One of those times is not a real time.' }
  }
  return { ok: true, value: unique.map((ms) => new Date(ms).toISOString()) }
}

export function tooSoonMessage(cutoffHours: number | null | undefined): string {
  const hours = Math.max(DATE_REQUEST_MIN_LEAD_HOURS, Math.max(0, Number(cutoffHours) || 0))
  return `Pick times at least ${hours} hours from now, so the host has time to reply.`
}

export function dateRequestDecision(options: {
  callerId: string | null | undefined
  listing: {
    host_id: string
    is_active: boolean
    review_status?: string | null
    max_guests?: number | null
    accepts_date_requests?: boolean | null
  } | null | undefined
  hostSuspended: boolean
  groupSize: number
}): { ok: true } | { ok: false; httpStatus: number; error: string } {
  if (!options.callerId) return { ok: false, httpStatus: 401, error: 'Sign in to suggest a time' }
  // A listing still in review (00036) is not public, so it is "not found" here too.
  if (
    !options.listing ||
    !options.listing.is_active ||
    options.listing.review_status !== 'approved' ||
    options.hostSuspended
  ) {
    return { ok: false, httpStatus: 404, error: 'Listing not found' }
  }
  if (options.listing.host_id === options.callerId) {
    return { ok: false, httpStatus: 400, error: 'This is your own listing' }
  }
  // The host turned date requests off on this listing (00071).
  if (options.listing.accepts_date_requests === false) {
    return { ok: false, httpStatus: 400, error: DATE_REQUESTS_OFF_ERROR }
  }
  const max = Number(options.listing.max_guests)
  if (Number.isInteger(max) && max > 0 && options.groupSize > max) {
    return { ok: false, httpStatus: 400, error: max === 1 ? 'This one is for 1 person.' : `Up to ${max} people for this one.` }
  }
  return { ok: true }
}

/**
 * The class and place a request is for. With 2 or more of either on the
 * listing the guest must pick one; with exactly 1 class it is that class;
 * with 1 place it is left empty (add_listing_session uses the listing's own).
 */
export function resolveRequestChoices(options: {
  typeId: string | null
  locationId: string | null
  activeTypeIds: string[]
  activeLocationIds: string[]
}): Parsed<{ typeId: string | null; locationId: string | null }> {
  const { activeTypeIds, activeLocationIds } = options
  let typeId: string | null = null
  if (activeTypeIds.length === 1) typeId = activeTypeIds[0]
  else if (activeTypeIds.length > 1) {
    if (!options.typeId || !activeTypeIds.includes(options.typeId)) {
      return { ok: false, error: 'Pick a class.' }
    }
    typeId = options.typeId
  }
  let locationId: string | null = null
  if (activeLocationIds.length > 1) {
    if (!options.locationId || !activeLocationIds.includes(options.locationId)) {
      return { ok: false, error: 'Pick a place.' }
    }
    locationId = options.locationId
  }
  return { ok: true, value: { typeId, locationId } }
}

export function shouldNotifyHost(
  lastNotifiedAt: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!lastNotifiedAt) return true
  const last = new Date(lastNotifiedAt).getTime()
  if (Number.isNaN(last)) return true
  return nowMs - last >= HOST_REQUEST_NOTIFY_GAP_MS
}

/** "Sat, 20 Dec at 2:00 pm", Singapore time, with the year only when it differs from now. */
export function requestTimeLabel(iso: string, nowMs = Date.now()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const year = (value: Date) => new Intl.DateTimeFormat('en-SG', { year: 'numeric', timeZone: TIME_ZONE }).format(value)
  const day = new Intl.DateTimeFormat('en-SG', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(year(date) === year(new Date(nowMs)) ? {} : { year: 'numeric' }),
    timeZone: TIME_ZONE,
  }).format(date)
  const time = new Intl.DateTimeFormat('en-SG', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: TIME_ZONE,
  }).format(date)
  return `${day} at ${time}`
}

export function groupLabel(groupSize: number): string {
  const n = Math.max(1, Math.floor(Number(groupSize) || 1))
  return n === 1 ? '1 person' : `${n} people`
}

function siteBase(siteUrl?: string): string {
  return (siteUrl || 'https://trykai.sg').replace(/\/+$/, '')
}

function timesText(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`
}

// ---------------------------------------------------------------------------
// Messages. Emails live in email.ts with the other templates.
// ---------------------------------------------------------------------------

export function telegramDateRequest(o: {
  guestName: string
  listingTitle: string
  timeLabels: string[]
  groupSize: number
  siteUrl?: string
}): TelegramMessage {
  const who = o.guestName.trim() || 'A guest'
  return {
    text: `Date request: ${who} would like ${o.listingTitle} on ${timesText(o.timeLabels)} (${groupLabel(o.groupSize)}). Accept one to open it.`,
    url: `${siteBase(o.siteUrl)}/hosting`,
    label: 'Open Hosting',
  }
}

export function pushDateRequest(o: {
  guestName: string
  listingTitle: string
  timeLabels: string[]
}): PushMessage {
  const who = o.guestName.trim() || 'A guest'
  const count = o.timeLabels.length
  return {
    title: `${who} asked for a date`,
    body: `${o.listingTitle}: ${count === 1 ? o.timeLabels[0] : `${count} times to choose from`}`,
    url: '/hosting',
    tag: 'date-request',
  }
}

export function pushRequestAccepted(o: {
  hostName: string
  listingTitle: string
  timeLabel: string
  listingId: string
  sessionId: string
}): PushMessage {
  return {
    title: `${o.hostName || 'Your host'} said yes`,
    body: `${o.listingTitle} is open on ${o.timeLabel}. Book your spot.`,
    url: `/listings/${o.listingId}?book=${o.sessionId}`,
    tag: `date-request-${o.listingId}`,
  }
}

export function pushRequestDeclined(o: {
  hostName: string
  listingTitle: string
  listingId: string
}): PushMessage {
  return {
    title: `${o.hostName || 'Your host'} can't make those times`,
    body: `Suggest other times for ${o.listingTitle}.`,
    url: `/listings/${o.listingId}`,
    tag: `date-request-${o.listingId}`,
  }
}

export function adminDateRequestAlert(o: {
  guestName: string
  listingId: string
  listingTitle: string
  hostName: string
  timeLabels: string[]
  groupSize: number
  siteUrl?: string
}): TelegramMessage {
  return {
    text:
      `Date request: ${o.guestName} asked ${o.hostName} for ${o.listingTitle} on ` +
      `${timesText(o.timeLabels)} (${groupLabel(o.groupSize)}).`,
    url: `${siteBase(o.siteUrl)}/listings/${o.listingId}`,
    label: 'Open listing',
  }
}

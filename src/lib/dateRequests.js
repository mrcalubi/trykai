/**
 * Date requests (00070): a guest suggests up to 3 times, the host accepts one
 * (which opens a session) or declines. Limits and words come from
 * _shared/dateRequests.ts so the page, the Edge Function and the
 * notifications cannot drift.
 */

import {
  checkRequestOptions,
  DATE_REQUEST_MAX_GROUP,
  DATE_REQUEST_MAX_OPTIONS,
  earliestRequestMs,
  latestRequestMs,
  requestTimeLabel,
} from '../../supabase/functions/_shared/dateRequests.ts'
import { singaporeDateTime, singaporeTimeValue } from './sessionBatch'
import { singaporeDateKey } from './sessionCalendar'

export { DATE_REQUEST_MAX_GROUP, DATE_REQUEST_MAX_OPTIONS, requestTimeLabel }

export const DATE_REQUEST_ERROR = 'Could not send that. Please try again.'

export const EMPTY_OPTION = Object.freeze({ date: '', time: '' })

/** Date input bounds: the first and last Singapore days a guest may pick. */
export function requestDateBounds(cutoffHours, now = Date.now()) {
  return {
    minDateKey: singaporeDateKey(earliestRequestMs(cutoffHours, now)),
    maxDateKey: singaporeDateKey(latestRequestMs(now)),
  }
}

/** Largest group a guest may ask for: the listing's spots, never over 10. */
export function requestGroupMax(maxGuests) {
  const spots = Math.floor(Number(maxGuests))
  return Number.isFinite(spots) && spots > 0 ? Math.min(spots, DATE_REQUEST_MAX_GROUP) : DATE_REQUEST_MAX_GROUP
}

/**
 * The form's date and time rows as ISO times, checked the same way the server
 * checks them. A row with only one half filled in is an error, an empty row
 * is ignored.
 */
export function draftToOptions(rows, cutoffHours, now = Date.now()) {
  const filled = []
  for (const row of rows ?? []) {
    const date = row?.date ?? ''
    const time = row?.time ?? ''
    if (!date && !time) continue
    if (!date || !time) return { ok: false, error: 'Add a date and a time for each option.' }
    const start = singaporeDateTime(date, time)
    if (Number.isNaN(start.getTime())) return { ok: false, error: 'One of those times is not a real time.' }
    filled.push(start.toISOString())
  }
  return checkRequestOptions(filled, cutoffHours, now)
}

/** Stored options back into form rows, for "Change times". */
export function optionsToDraft(options) {
  const rows = (options ?? [])
    .filter((iso) => Number.isFinite(new Date(iso).getTime()))
    .map((iso) => ({ date: singaporeDateKey(iso), time: singaporeTimeValue(iso) }))
  return rows.length ? rows : [{ ...EMPTY_OPTION }]
}

/** my_date_request row, or null when there is nothing to show. */
export function firstRequestRow(data) {
  const row = Array.isArray(data) ? data[0] : data
  return row && typeof row === 'object' && row.id ? row : null
}

/** host_date_requests rows → { [listingId]: rows } with at least one time left. */
export function hostRequestsByListing(rows) {
  const byId = {}
  for (const row of rows ?? []) {
    if (!row?.listing_id || !Array.isArray(row.options) || row.options.length === 0) continue
    byId[row.listing_id] = [...(byId[row.listing_id] ?? []), row]
  }
  return byId
}

export function hostRequestPeople(groupSize) {
  const n = Math.max(1, Math.floor(Number(groupSize) || 1))
  return n === 1 ? '1 person' : `${n} people`
}

/** "Mei · 2 people · Hand-tied bouquet · Tampines" */
export function hostRequestLine(row, { typeNameById = {}, locationNameById = {} } = {}) {
  return [
    row?.guest_name || 'A guest',
    hostRequestPeople(row?.group_size),
    row?.type_id ? typeNameById[row.type_id] : '',
    row?.location_id ? locationNameById[row.location_id] : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function acceptedLine(guestName, timeLabel, answered = 1) {
  const others = Math.max(0, (Number(answered) || 1) - 1)
  const who = others > 0 ? `${guestName} and ${others} other${others === 1 ? '' : 's'}` : guestName
  return `${timeLabel} is open. We've told ${who} to book.`
}

/** Create and Edit listing: the switch, its line and the tip under it (00071). */
export const DATE_REQUESTS_SETTING = Object.freeze({
  title: 'Let guests suggest dates',
  hint: 'Guests can ask for up to 3 times that suit them. Nothing is booked until you accept one.',
  tip:
    "How it works: we email you when someone asks, and message you on Telegram if it's connected. " +
    'Accept a time on your Hosting page and it opens as a date anyone can book, and we tell the guest. ' +
    'Turn this off if you only teach at set times. Requests already sent stay on Hosting for you to answer.',
})

/** Edit listing overview line for the Date requests section. */
export function dateRequestsSummary(on) {
  return on ? 'On · guests can suggest dates' : 'Off · guests book your dates only'
}

/** listings.accepts_date_requests; missing (before 00071) counts as on. */
export function acceptsDateRequests(listing) {
  return listing?.accepts_date_requests !== false
}

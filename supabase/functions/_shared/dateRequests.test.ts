import { describe, expect, it } from 'vitest'
import {
  adminDateRequestAlert,
  checkRequestOptions,
  DATE_REQUESTS_OFF_ERROR,
  dateRequestDecision,
  earliestRequestMs,
  groupLabel,
  HOST_REQUEST_NOTIFY_GAP_MS,
  latestRequestMs,
  parseDateRequestBody,
  pushDateRequest,
  pushRequestAccepted,
  pushRequestDeclined,
  requestTimeLabel,
  resolveRequestChoices,
  shouldNotifyHost,
  telegramDateRequest,
  tooSoonMessage,
} from './dateRequests.ts'

const ID = '0b6c2f1e-8d1a-4f43-9a7e-2c5d8e9f1a2b'
const OTHER = '1c7d3f2e-9e2b-4f54-8b8f-3d6e9fa02b3c'
// Tuesday 15 December 2026, 10:00 in Singapore.
const NOW = Date.parse('2026-12-15T02:00:00.000Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

describe('parseDateRequestBody', () => {
  it('reads a send with defaults', () => {
    expect(parseDateRequestBody({ listing_id: ID, options: ['2026-12-20T06:00:00Z'] })).toEqual({
      ok: true,
      value: {
        action: 'send',
        listingId: ID,
        options: ['2026-12-20T06:00:00.000Z'],
        groupSize: 1,
        typeId: null,
        locationId: null,
      },
    })
  })

  it('reads a send with every field', () => {
    const parsed = parseDateRequestBody({
      action: 'send',
      listing_id: ID,
      options: ['2026-12-20T06:00:00Z'],
      group_size: 3,
      type_id: OTHER,
      location_id: '',
    })
    expect(parsed).toMatchObject({ ok: true, value: { groupSize: 3, typeId: OTHER, locationId: null } })
  })

  it('refuses bad sends', () => {
    expect(parseDateRequestBody(null)).toEqual({ ok: false, error: 'Invalid request' })
    expect(parseDateRequestBody('x')).toEqual({ ok: false, error: 'Invalid request' })
    expect(parseDateRequestBody({ listing_id: 'nope', options: [] })).toEqual({ ok: false, error: 'listing_id is required' })
    expect(parseDateRequestBody({ listing_id: ID })).toEqual({ ok: false, error: 'Pick at least one time.' })
    expect(parseDateRequestBody({ listing_id: ID, options: ['soon'] })).toEqual({
      ok: false,
      error: 'One of those times is not a real time.',
    })
    expect(parseDateRequestBody({ listing_id: ID, options: [], group_size: 11 })).toEqual({
      ok: false,
      error: 'Group size must be 1 to 10',
    })
    expect(parseDateRequestBody({ listing_id: ID, options: [], group_size: 1.5 }).ok).toBe(false)
    expect(parseDateRequestBody({ listing_id: ID, options: [], type_id: 'x' })).toEqual({ ok: false, error: 'Invalid request' })
    expect(parseDateRequestBody({ listing_id: ID, options: [], location_id: 7 })).toEqual({ ok: false, error: 'Invalid request' })
    expect(parseDateRequestBody({ action: 'delete' })).toEqual({ ok: false, error: 'Unknown action' })
  })

  it('reads accept and decline', () => {
    expect(parseDateRequestBody({ action: 'accept', request_id: ID, starts_at: '2026-12-20T06:00:00+00:00' })).toEqual({
      ok: true,
      value: { action: 'accept', requestId: ID, startsAt: '2026-12-20T06:00:00+00:00' },
    })
    expect(parseDateRequestBody({ action: 'decline', request_id: ID })).toEqual({
      ok: true,
      value: { action: 'decline', requestId: ID },
    })
    expect(parseDateRequestBody({ action: 'decline', request_id: 'x' })).toEqual({ ok: false, error: 'request_id is required' })
    expect(parseDateRequestBody({ action: 'accept', request_id: ID })).toEqual({ ok: false, error: 'starts_at is required' })
    expect(parseDateRequestBody({ action: 'accept', request_id: ID, starts_at: 'later' }).ok).toBe(false)
  })
})

describe('request window', () => {
  it('opens 24 hours out, or at the cutoff when that is longer', () => {
    expect(earliestRequestMs(3, NOW)).toBe(NOW + 24 * HOUR)
    expect(earliestRequestMs(48, NOW)).toBe(NOW + 48 * HOUR)
    expect(earliestRequestMs(null, NOW)).toBe(NOW + 24 * HOUR)
    expect(earliestRequestMs(-5, NOW)).toBe(NOW + 24 * HOUR)
    expect(latestRequestMs(NOW)).toBe(NOW + 60 * DAY)
  })

  it('says how far ahead to pick', () => {
    expect(tooSoonMessage(3)).toBe('Pick times at least 24 hours from now, so the host has time to reply.')
    expect(tooSoonMessage(48)).toMatch(/at least 48 hours/)
    expect(tooSoonMessage(undefined)).toMatch(/at least 24 hours/)
  })
})

describe('checkRequestOptions', () => {
  const at = (ms: number) => new Date(ms).toISOString()

  it('sorts and removes repeats', () => {
    const a = at(NOW + 3 * DAY)
    const b = at(NOW + 2 * DAY)
    expect(checkRequestOptions([a, b, a], 3, NOW)).toEqual({ ok: true, value: [b, a] })
  })

  it('needs 1 to 3 times', () => {
    expect(checkRequestOptions([], 3, NOW)).toEqual({ ok: false, error: 'Pick at least one time.' })
    const four = [2, 3, 4, 5].map((d) => at(NOW + d * DAY))
    expect(checkRequestOptions(four, 3, NOW)).toEqual({ ok: false, error: 'Suggest up to 3 times.' })
  })

  it('keeps times inside the window and on the minute', () => {
    expect(checkRequestOptions([at(NOW + 23 * HOUR)], 3, NOW)).toEqual({ ok: false, error: tooSoonMessage(3) })
    expect(checkRequestOptions([at(NOW + 30 * HOUR)], 48, NOW).ok).toBe(false)
    expect(checkRequestOptions([at(NOW + 61 * DAY)], 3, NOW)).toEqual({
      ok: false,
      error: 'Pick times within the next 60 days.',
    })
    expect(checkRequestOptions([at(NOW + 2 * DAY + 1500)], 3, NOW)).toEqual({
      ok: false,
      error: 'One of those times is not a real time.',
    })
    expect(checkRequestOptions(['nope'], 3, NOW)).toEqual({ ok: false, error: 'One of those times is not a real time.' })
  })
})

describe('dateRequestDecision', () => {
  const listing = { host_id: 'host', is_active: true, review_status: 'approved', max_guests: 4 }
  const base = { callerId: 'guest', listing, hostSuspended: false, groupSize: 2 }

  it('lets a guest ask', () => {
    expect(dateRequestDecision(base)).toEqual({ ok: true })
    expect(dateRequestDecision({ ...base, listing: { ...listing, max_guests: null } })).toEqual({ ok: true })
  })

  it('needs a signed-in guest on a public listing that is not theirs', () => {
    expect(dateRequestDecision({ ...base, callerId: null })).toMatchObject({ ok: false, httpStatus: 401 })
    expect(dateRequestDecision({ ...base, listing: null })).toMatchObject({ ok: false, httpStatus: 404 })
    expect(dateRequestDecision({ ...base, listing: { ...listing, is_active: false } })).toMatchObject({ httpStatus: 404 })
    expect(dateRequestDecision({ ...base, listing: { ...listing, review_status: 'pending' } })).toMatchObject({ httpStatus: 404 })
    expect(dateRequestDecision({ ...base, hostSuspended: true })).toMatchObject({ httpStatus: 404 })
    expect(dateRequestDecision({ ...base, callerId: 'host' })).toEqual({
      ok: false,
      httpStatus: 400,
      error: 'This is your own listing',
    })
  })

  it('refuses when the host turned date requests off', () => {
    expect(dateRequestDecision({ ...base, listing: { ...listing, accepts_date_requests: false } })).toEqual({
      ok: false,
      httpStatus: 400,
      error: DATE_REQUESTS_OFF_ERROR,
    })
    expect(dateRequestDecision({ ...base, listing: { ...listing, accepts_date_requests: null } })).toEqual({ ok: true })
  })

  it('keeps the group within the listing spots', () => {
    expect(dateRequestDecision({ ...base, groupSize: 5 })).toEqual({
      ok: false,
      httpStatus: 400,
      error: 'Up to 4 people for this one.',
    })
    expect(dateRequestDecision({ ...base, listing: { ...listing, max_guests: 1 } })).toMatchObject({
      error: 'This one is for 1 person.',
    })
  })
})

describe('resolveRequestChoices', () => {
  it('needs nothing when there is no choice to make', () => {
    expect(resolveRequestChoices({ typeId: OTHER, locationId: OTHER, activeTypeIds: [], activeLocationIds: [ID] })).toEqual({
      ok: true,
      value: { typeId: null, locationId: null },
    })
  })

  it('uses the only class', () => {
    expect(resolveRequestChoices({ typeId: null, locationId: null, activeTypeIds: [ID], activeLocationIds: [] })).toEqual({
      ok: true,
      value: { typeId: ID, locationId: null },
    })
  })

  it('needs a real class and place when there are several', () => {
    const several = { activeTypeIds: [ID, OTHER], activeLocationIds: [ID, OTHER] }
    expect(resolveRequestChoices({ typeId: null, locationId: ID, ...several })).toEqual({ ok: false, error: 'Pick a class.' })
    expect(resolveRequestChoices({ typeId: 'gone', locationId: ID, ...several })).toEqual({ ok: false, error: 'Pick a class.' })
    expect(resolveRequestChoices({ typeId: ID, locationId: null, ...several })).toEqual({ ok: false, error: 'Pick a place.' })
    expect(resolveRequestChoices({ typeId: OTHER, locationId: ID, ...several })).toEqual({
      ok: true,
      value: { typeId: OTHER, locationId: ID },
    })
  })
})

describe('shouldNotifyHost', () => {
  it('notifies the first time, then at most once an hour', () => {
    expect(shouldNotifyHost(null, NOW)).toBe(true)
    expect(shouldNotifyHost('not a date', NOW)).toBe(true)
    expect(shouldNotifyHost(new Date(NOW - 10 * 60 * 1000).toISOString(), NOW)).toBe(false)
    expect(shouldNotifyHost(new Date(NOW - HOST_REQUEST_NOTIFY_GAP_MS).toISOString(), NOW)).toBe(true)
  })
})

describe('labels', () => {
  it('formats a time in Singapore, with the year only when it differs', () => {
    expect(requestTimeLabel('2026-12-20T06:00:00Z', NOW)).toBe('Sun, 20 Dec at 2:00 pm')
    expect(requestTimeLabel('2027-01-09T01:30:00Z', NOW)).toBe('Sat, 9 Jan 2027 at 9:30 am')
    expect(requestTimeLabel('nope', NOW)).toBe('')
  })

  it('counts people', () => {
    expect(groupLabel(1)).toBe('1 person')
    expect(groupLabel(3)).toBe('3 people')
    expect(groupLabel(0)).toBe('1 person')
  })
})

describe('messages', () => {
  const times = ['Sun, 20 Dec at 2:00 pm', 'Mon, 21 Dec at 7:00 pm', 'Sat, 26 Dec at 10:00 am']

  it('tells the host on Telegram', () => {
    expect(
      telegramDateRequest({ guestName: 'Mei', listingTitle: 'Clay basics', timeLabels: times, groupSize: 2, siteUrl: 'https://x.sg/' }),
    ).toEqual({
      text:
        'Date request: Mei would like Clay basics on Sun, 20 Dec at 2:00 pm, Mon, 21 Dec at 7:00 pm or ' +
        'Sat, 26 Dec at 10:00 am (2 people). Accept one to open it.',
      url: 'https://x.sg/hosting',
      label: 'Open Hosting',
    })
    expect(
      telegramDateRequest({ guestName: ' ', listingTitle: 'Clay', timeLabels: [times[0]], groupSize: 1 }).text,
    ).toBe('Date request: A guest would like Clay on Sun, 20 Dec at 2:00 pm (1 person). Accept one to open it.')
  })

  it('pushes the host', () => {
    expect(pushDateRequest({ guestName: 'Mei', listingTitle: 'Clay', timeLabels: [times[0]] })).toEqual({
      title: 'Mei asked for a date',
      body: 'Clay: Sun, 20 Dec at 2:00 pm',
      url: '/hosting',
      tag: 'date-request',
    })
    expect(pushDateRequest({ guestName: '', listingTitle: 'Clay', timeLabels: times })).toMatchObject({
      title: 'A guest asked for a date',
      body: 'Clay: 3 times to choose from',
    })
    expect(pushDateRequest({ guestName: 'Mei', listingTitle: 'Clay', timeLabels: [] }).body).toBe('Clay: 0 times to choose from')
  })

  it('pushes the guest the answer', () => {
    expect(
      pushRequestAccepted({ hostName: 'Pris', listingTitle: 'Clay', timeLabel: times[0], listingId: 'l1', sessionId: 's1' }),
    ).toEqual({
      title: 'Pris said yes',
      body: 'Clay is open on Sun, 20 Dec at 2:00 pm. Book your spot.',
      url: '/listings/l1?book=s1',
      tag: 'date-request-l1',
    })
    expect(pushRequestAccepted({ hostName: '', listingTitle: 'Clay', timeLabel: '', listingId: 'l1', sessionId: 's1' }).title).toBe(
      'Your host said yes',
    )
    expect(pushRequestDeclined({ hostName: 'Pris', listingTitle: 'Clay', listingId: 'l1' })).toEqual({
      title: "Pris can't make those times",
      body: 'Suggest other times for Clay.',
      url: '/listings/l1',
      tag: 'date-request-l1',
    })
    expect(pushRequestDeclined({ hostName: '', listingTitle: 'Clay', listingId: 'l1' }).title).toBe(
      "Your host can't make those times",
    )
  })

  it('alerts the admins', () => {
    expect(
      adminDateRequestAlert({
        guestName: 'Mei',
        listingId: 'l1',
        listingTitle: 'Clay',
        hostName: 'Pris',
        timeLabels: times.slice(0, 2),
        groupSize: 1,
      }),
    ).toEqual({
      text: 'Date request: Mei asked Pris for Clay on Sun, 20 Dec at 2:00 pm or Mon, 21 Dec at 7:00 pm (1 person).',
      url: 'https://trykai.sg/listings/l1',
      label: 'Open listing',
    })
  })
})

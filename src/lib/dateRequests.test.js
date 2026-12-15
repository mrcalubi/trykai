import { describe, expect, it } from 'vitest'
import {
  acceptedLine,
  acceptsDateRequests,
  dateRequestsSummary,
  DATE_REQUESTS_SETTING,
  draftToOptions,
  firstRequestRow,
  hostRequestLine,
  hostRequestPeople,
  hostRequestsByListing,
  optionsToDraft,
  requestDateBounds,
  requestGroupMax,
} from './dateRequests'

// Tuesday 15 December 2026, 10:00 in Singapore.
const NOW = Date.parse('2026-12-15T02:00:00.000Z')

describe('requestDateBounds', () => {
  it('starts 24 hours out and ends 60 days out, Singapore days', () => {
    expect(requestDateBounds(3, NOW)).toEqual({ minDateKey: '2026-12-16', maxDateKey: '2027-02-13' })
  })

  it('starts later when the booking cutoff is longer', () => {
    expect(requestDateBounds(48, NOW).minDateKey).toBe('2026-12-17')
  })
})

describe('requestGroupMax', () => {
  it('is the listing spots, never more than 10', () => {
    expect(requestGroupMax(4)).toBe(4)
    expect(requestGroupMax(30)).toBe(10)
    expect(requestGroupMax(null)).toBe(10)
    expect(requestGroupMax(0)).toBe(10)
  })
})

describe('draftToOptions', () => {
  it('turns rows into Singapore times, soonest first, skipping empty rows', () => {
    const result = draftToOptions(
      [
        { date: '2026-12-20', time: '14:00' },
        { date: '', time: '' },
        { date: '2026-12-18', time: '09:30' },
      ],
      3,
      NOW,
    )
    expect(result).toEqual({ ok: true, value: ['2026-12-18T01:30:00.000Z', '2026-12-20T06:00:00.000Z'] })
  })

  it('wants both halves of a row', () => {
    expect(draftToOptions([{ date: '2026-12-20', time: '' }], 3, NOW)).toEqual({
      ok: false,
      error: 'Add a date and a time for each option.',
    })
    expect(draftToOptions([{ date: '', time: '10:00' }], 3, NOW).ok).toBe(false)
  })

  it('catches a time that does not parse', () => {
    expect(draftToOptions([{ date: '2026-13-45', time: '10:00' }], 3, NOW)).toEqual({
      ok: false,
      error: 'One of those times is not a real time.',
    })
  })

  it('needs at least one time', () => {
    expect(draftToOptions(undefined, 3, NOW)).toEqual({ ok: false, error: 'Pick at least one time.' })
  })
})

describe('optionsToDraft', () => {
  it('turns stored times back into rows', () => {
    expect(optionsToDraft(['2026-12-20T06:00:00.000Z'])).toEqual([{ date: '2026-12-20', time: '14:00' }])
  })

  it('gives one empty row when there is nothing usable', () => {
    expect(optionsToDraft(['nope'])).toEqual([{ date: '', time: '' }])
    expect(optionsToDraft(null)).toEqual([{ date: '', time: '' }])
  })
})

describe('firstRequestRow', () => {
  it('takes the first row with an id', () => {
    expect(firstRequestRow([{ id: 'r1' }])).toEqual({ id: 'r1' })
    expect(firstRequestRow({ id: 'r2' })).toEqual({ id: 'r2' })
    expect(firstRequestRow([])).toBeNull()
    expect(firstRequestRow(null)).toBeNull()
    expect(firstRequestRow([{}])).toBeNull()
  })
})

describe('hostRequestsByListing', () => {
  it('groups by listing and drops rows with no time left', () => {
    const rows = [
      { id: 'a', listing_id: 'l1', options: ['x'] },
      { id: 'b', listing_id: 'l1', options: ['y'] },
      { id: 'c', listing_id: 'l2', options: [] },
      { id: 'd', options: ['z'] },
      null,
    ]
    expect(hostRequestsByListing(rows)).toEqual({ l1: [rows[0], rows[1]] })
    expect(hostRequestsByListing(null)).toEqual({})
  })
})

describe('host lines', () => {
  it('says how many people', () => {
    expect(hostRequestPeople(1)).toBe('1 person')
    expect(hostRequestPeople(4)).toBe('4 people')
    expect(hostRequestPeople(undefined)).toBe('1 person')
  })

  it('names the guest, group, class and place it has', () => {
    expect(hostRequestLine({ guest_name: 'Mei', group_size: 2 })).toBe('Mei · 2 people')
    expect(
      hostRequestLine(
        { guest_name: '', group_size: 1, type_id: 'c1', location_id: 'p1' },
        { typeNameById: { c1: 'Bouquet' }, locationNameById: { p1: 'Tampines' } },
      ),
    ).toBe('A guest · 1 person · Bouquet · Tampines')
  })

  it('says who was told after an accept', () => {
    expect(acceptedLine('Mei', 'Sat, 20 Dec at 2:00 pm')).toBe("Sat, 20 Dec at 2:00 pm is open. We've told Mei to book.")
    expect(acceptedLine('Mei', 'Sat', 2)).toBe("Sat is open. We've told Mei and 1 other to book.")
    expect(acceptedLine('Mei', 'Sat', 4)).toBe("Sat is open. We've told Mei and 3 others to book.")
  })
})

describe('date requests setting (00071)', () => {
  it('counts a listing as taking requests unless it says false', () => {
    expect(acceptsDateRequests({ accepts_date_requests: true })).toBe(true)
    expect(acceptsDateRequests({})).toBe(true)
    expect(acceptsDateRequests(null)).toBe(true)
    expect(acceptsDateRequests({ accepts_date_requests: false })).toBe(false)
  })

  it('sums the setting up for the Edit listing overview', () => {
    expect(dateRequestsSummary(true)).toBe('On · guests can suggest dates')
    expect(dateRequestsSummary(false)).toBe('Off · guests book your dates only')
  })

  it('explains what the switch does', () => {
    expect(DATE_REQUESTS_SETTING.title).toBe('Let guests suggest dates')
    expect(DATE_REQUESTS_SETTING.tip).toMatch(/^How it works:/)
    expect(DATE_REQUESTS_SETTING.tip).toMatch(/Requests already sent stay on Hosting/)
  })
})

import { describe, expect, it } from 'vitest'
import { autoDatesByHost, readAutoDates, type AutoDatesRow } from './autoDates.ts'

const row = (over: Partial<AutoDatesRow>): AutoDatesRow => ({
  host_id: 'h1',
  listing_id: 'l1',
  title: 'Beads',
  last_date: '2027-01-13',
  is_on: false,
  weekdays: null,
  start_times: null,
  closed_dates: null,
  filled_through: null,
  current_times: null,
  ...over,
})

describe('autoDatesByHost', () => {
  it('starts from every day and the times the host runs now', () => {
    const { h1 } = autoDatesByHost([
      row({ current_times: ['13:30', '17:30'] }),
      row({ listing_id: 'l2', title: 'Charms', current_times: ['13:30', '15:30'] }),
    ])
    expect(h1.on).toBe(false)
    expect(h1.weekdays).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(h1.start_times).toEqual(['13:30', '15:30', '17:30'])
    expect(h1.listings.map((listing) => listing.title)).toEqual(['Beads', 'Charms'])
  })

  it('shows what was saved, over the times they run now', () => {
    const { h1 } = autoDatesByHost([
      row({ is_on: true, weekdays: [1, 2], start_times: ['10:00'], closed_dates: ['2027-02-06'], current_times: ['13:30'] }),
      row({ listing_id: 'l2' }),
    ])
    expect(h1).toMatchObject({ on: true, weekdays: [1, 2], start_times: ['10:00'], closed_dates: ['2027-02-06'] })
  })
})

describe('readAutoDates', () => {
  const good = { weekdays: [1, 7], start_times: ['13:30'], closed_dates: ['2027-02-06'] }

  it('takes days, times and closed days', () => {
    expect(readAutoDates(good)).toEqual({ ok: true, weekdays: [1, 7], times: ['13:30'], closed: ['2027-02-06'] })
    expect(readAutoDates({ ...good, closed_dates: undefined })).toMatchObject({ ok: true, closed: [] })
  })

  it('refuses anything else', () => {
    for (const bad of [{ weekdays: [] }, { weekdays: [8] }, { start_times: [] }, { start_times: ['25:00'] }, { closed_dates: ['6 Feb'] }]) {
      expect(readAutoDates({ ...good, ...bad }).ok).toBe(false)
    }
  })
})

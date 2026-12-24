import { describe, expect, it } from 'vitest'
import { type GuestLabelRow, isGuestRelation, shapeAdminGuests } from './adminGuests.ts'

function row(overrides: Partial<GuestLabelRow> = {}): GuestLabelRow {
  return {
    booking_id: 'b1',
    user_id: 'u1',
    role: 'booker',
    status: 'confirmed',
    booked_at: '2026-12-10T02:00:00Z',
    utm_source: null,
    listing_title: 'Latte art',
    display_name: 'Mei',
    full_name: 'Tan Mei Ling',
    email: 'mei@example.com',
    heard_from: null,
    relation: null,
    relation_is_auto: true,
    link_channel: null,
    link_is_ours: false,
    label: 'unsorted',
    ...overrides,
  }
}

describe('shapeAdminGuests', () => {
  it('gives one row per person, described by the first booking they paid for', () => {
    const { guests } = shapeAdminGuests([
      row({ booking_id: 'b3', booked_at: '2026-12-20T02:00:00Z', listing_title: 'Crochet' }),
      row({ booking_id: 'b2', booked_at: '2026-12-10T02:00:00Z' }),
      row({ booking_id: 'b1', booked_at: '2026-12-01T02:00:00Z', role: 'friend', label: 'word_of_mouth' }),
    ])
    expect(guests).toHaveLength(1)
    expect(guests[0]).toMatchObject({
      name: 'Mei',
      label: 'unsorted',
      needs_tag: true,
      relation: null,
      relation_is_auto: false,
      bookings: 2,
      seats: 1,
      first_listing: 'Latte art',
    })
  })

  it('puts likely organic first, then the rest to tag, then newest', () => {
    const { guests, to_tag } = shapeAdminGuests([
      row({ user_id: 'known', label: 'known', relation: 'known', booked_at: '2026-12-22T02:00:00Z' }),
      row({ user_id: 'team', label: 'team', relation: 'team', booked_at: 'not a date' }),
      row({ user_id: 'unsorted', booked_at: '2026-12-21T02:00:00Z' }),
      row({ user_id: 'maybe', label: 'likely_organic', link_channel: 'instagram', booked_at: '2026-12-02T02:00:00Z' }),
    ])
    expect(guests.map((g) => g.id)).toEqual(['maybe', 'unsorted', 'known', 'team'])
    expect(guests[2].relation_is_auto).toBe(true)
    expect(guests[0].link).toBe('instagram')
    expect(to_tag).toBe(2)
  })

  it('counts organic bookings, not the friends on them or cancelled ones', () => {
    const { organic_bookings, guests } = shapeAdminGuests([
      row({ label: 'organic', relation: 'stranger', relation_is_auto: false }),
      row({ user_id: 'pal', role: 'friend', label: 'organic_friend', display_name: null, full_name: null, email: null, utm_source: 'ig' }),
      row({ user_id: 'gone', booking_id: 'b9', status: 'cancelled', label: 'organic' }),
    ])
    expect(organic_bookings).toBe(1)
    expect(guests).toHaveLength(2)
    const pal = guests.find((g) => g.id === 'pal')
    expect(pal).toMatchObject({ name: 'Guest', link: null, bookings: 0, seats: 1 })
  })
})

describe('isGuestRelation', () => {
  it('accepts only the three tags', () => {
    expect(isGuestRelation('stranger')).toBe(true)
    expect(isGuestRelation('friend')).toBe(false)
    expect(isGuestRelation(null)).toBe(false)
  })
})

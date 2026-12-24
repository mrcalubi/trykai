// Guests tab on /admin/bookings (00074). Turns booking_growth_labels rows (one
// per person per booking) into one row per person. The label rules live in that
// view, never here.

import { publicDisplayName } from './email.ts'

/** PostgREST returns at most 1,000 rows; older bookings are in SQL. */
export const ADMIN_GUESTS_LIMIT = 1000

export const GUEST_LABELS_SELECT =
  'booking_id, user_id, role, status, booked_at, utm_source, listing_title, display_name, full_name, email, ' +
  'heard_from, relation, relation_is_auto, link_channel, link_is_ours, label'

export const GUEST_RELATIONS = ['team', 'known', 'stranger'] as const
export type GuestRelation = (typeof GUEST_RELATIONS)[number]

/** Labels that only an admin's tag can settle. */
const NEEDS_TAG = ['likely_organic', 'unsorted']

export type GuestLabelRow = {
  booking_id: string
  user_id: string
  role: string
  status: string
  booked_at: string | null
  utm_source?: string | null
  listing_title?: string | null
  display_name?: string | null
  full_name?: string | null
  email?: string | null
  heard_from?: string | null
  relation?: string | null
  relation_is_auto?: boolean | null
  link_channel?: string | null
  link_is_ours?: boolean | null
  label: string
}

export type AdminGuest = {
  id: string
  name: string
  email: string | null
  label: string
  needs_tag: boolean
  relation: string | null
  relation_is_auto: boolean
  heard_from: string | null
  link: string | null
  link_is_ours: boolean
  bookings: number
  seats: number
  first_booked_at: string | null
  first_listing: string | null
}

export function isGuestRelation(value: unknown): value is GuestRelation {
  return typeof value === 'string' && (GUEST_RELATIONS as readonly string[]).includes(value)
}

function time(iso: string | null): number {
  const value = iso ? new Date(iso).getTime() : NaN
  return Number.isNaN(value) ? 0 : value
}

function order(guest: AdminGuest): number {
  if (guest.label === 'likely_organic') return 0
  return guest.needs_tag ? 1 : 2
}

/**
 * Confirmed bookings only. A person is described by the first booking they paid
 * for, or by the first seat they took when they have never paid: that is how
 * they found TryKai. Likely organic first, then the rest to tag, then newest.
 */
export function shapeAdminGuests(rows: GuestLabelRow[]): {
  guests: AdminGuest[]
  organic_bookings: number
  to_tag: number
} {
  const confirmed = rows
    .filter((row) => row.status === 'confirmed')
    .sort((a, b) => time(a.booked_at) - time(b.booked_at))

  const byPerson = new Map<string, GuestLabelRow[]>()
  for (const row of confirmed) {
    byPerson.set(row.user_id, [...(byPerson.get(row.user_id) ?? []), row])
  }

  const guests = [...byPerson.entries()].map(([id, own]): AdminGuest => {
    const booked = own.filter((row) => row.role === 'booker')
    const first = booked[0] ?? own[0]
    return {
      id,
      name: publicDisplayName(first) || 'Guest',
      email: first.email ?? null,
      label: first.label,
      needs_tag: NEEDS_TAG.includes(first.label),
      relation: first.relation ?? null,
      relation_is_auto: Boolean(first.relation && first.relation_is_auto),
      heard_from: first.heard_from ?? null,
      link: first.role === 'booker' ? first.link_channel ?? first.utm_source ?? null : null,
      link_is_ours: Boolean(first.link_is_ours),
      bookings: booked.length,
      seats: own.length - booked.length,
      first_booked_at: first.booked_at,
      first_listing: first.listing_title ?? null,
    }
  })
  guests.sort((a, b) => order(a) - order(b) || time(b.first_booked_at) - time(a.first_booked_at))

  return {
    guests,
    organic_bookings: confirmed.filter((row) => row.label === 'organic').length,
    to_tag: guests.filter((guest) => guest.needs_tag).length,
  }
}

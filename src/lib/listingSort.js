import { upcomingSessions } from './browseFilters'
import { singaporeDateKey } from './sessionCalendar'

/** True only when the embed says the host can take payments. */
export function hostCanTakePayments(listing) {
  const host = listing?.users
  const row = Array.isArray(host) ? host[0] : host
  return row?.stripe_payouts_enabled === true
}

/**
 * Guests must not see dates on a listing whose host cannot take payments.
 * Those listings sort and filter like a listing with no upcoming sessions.
 */
export function listingsForGuestBrowse(listings) {
  return (listings ?? []).map((listing) =>
    hostCanTakePayments(listing) ? listing : { ...listing, sessions: [] },
  )
}

function compareBrowseRank(a, b) {
  if (a.nextDateKey !== b.nextDateKey) {
    if (a.nextDateKey === null) return 1
    if (b.nextDateKey === null) return -1
    return a.nextDateKey < b.nextDateKey ? -1 : 1
  }
  return b.upcomingCount - a.upcomingCount
}

/**
 * Browse order for the home page:
 *   1. Soonest upcoming session, compared by Singapore calendar day.
 *   2. On the same day, more upcoming sessions first.
 *   3. Listings with no upcoming sessions last.
 * Only open sessions still taking bookings count: one inside the host's notice
 * period does not. Ties keep the incoming order, which the home query supplies
 * newest-listing-first.
 */
export function sortListingsForBrowse(listings, now = new Date()) {
  return listings
    .map((listing) => {
      const open = upcomingSessions(listing, now).filter((session) => session.status === 'open')
      return {
        listing,
        nextDateKey: open.length ? singaporeDateKey(open[0].starts_at) : null,
        upcomingCount: open.length,
      }
    })
    .sort(compareBrowseRank)
    .map(({ listing }) => listing)
}

/** Dates that add themselves (00079). Words for the team's settings on /admin/listings. */

function dayLabel(dateKey) {
  return new Date(`${dateKey}T12:00:00+08:00`).toLocaleDateString('en-SG', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Singapore',
  })
}

/** "Beads: open to 13 Jan" for each listing. */
export function autoDatesListingLine(listing) {
  return listing.last_date ? `${listing.title}: open to ${dayLabel(listing.last_date)}` : `${listing.title}: no dates yet`
}

export function closedDayLabel(dateKey) {
  return new Date(`${dateKey}T12:00:00+08:00`).toLocaleDateString('en-SG', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Singapore',
  })
}

export function autoDatesSavedLine(name, on, added) {
  if (!on) return `${name}: no more dates will add themselves. The ones there stay.`
  if (added === 0) return `${name}: saved. New days use this from tonight.`
  return `${name}: ${added === 1 ? '1 date' : `${added} dates`} added.`
}

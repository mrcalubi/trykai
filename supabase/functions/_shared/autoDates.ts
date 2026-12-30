// Dates that add themselves (00079), for /admin/listings. The database checks
// everything that depends on the listings; this only checks the shape.

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export type AutoDatesRow = {
  host_id: string
  listing_id: string
  title: string | null
  last_date: string | null
  is_on: boolean
  weekdays: number[] | null
  start_times: string[] | null
  closed_dates: string[] | null
  filled_through: string | null
  current_times: string[] | null
}

export type HostAutoDates = {
  on: boolean
  weekdays: number[]
  start_times: string[]
  closed_dates: string[]
  listings: { id: string; title: string; last_date: string | null }[]
}

/** One set of days and times per host. Before the first time, it starts from the times they run now. */
export function autoDatesByHost(rows: AutoDatesRow[]): Record<string, HostAutoDates> {
  const byHost: Record<string, HostAutoDates> = {}
  for (const row of rows) {
    const host = (byHost[row.host_id] ??= { on: false, weekdays: [], start_times: [], closed_dates: [], listings: [] })
    host.listings.push({ id: row.listing_id, title: row.title?.trim() || 'Untitled', last_date: row.last_date })
    if (row.is_on) host.on = true
    if (row.weekdays && host.weekdays.length === 0) {
      host.weekdays = row.weekdays
      host.start_times = row.start_times ?? []
      host.closed_dates = row.closed_dates ?? []
    }
  }
  for (const [hostId, host] of Object.entries(byHost)) {
    if (host.weekdays.length > 0) continue
    const times = rows.filter((row) => row.host_id === hostId).flatMap((row) => row.current_times ?? [])
    host.weekdays = [1, 2, 3, 4, 5, 6, 7]
    host.start_times = [...new Set(times)].sort().slice(0, 8)
  }
  return byHost
}

export function readAutoDates(
  body: Record<string, unknown>,
): { ok: true; weekdays: number[]; times: string[]; closed: string[] } | { ok: false; error: string } {
  const list = (value: unknown) => (Array.isArray(value) ? value : [])
  const weekdays = list(body.weekdays)
  const times = list(body.start_times)
  const closed = list(body.closed_dates)
  if (weekdays.length === 0 || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
    return { ok: false, error: 'Pick at least one day.' }
  }
  if (times.length === 0 || times.length > 8 || times.some((time) => typeof time !== 'string' || !TIME.test(time))) {
    return { ok: false, error: 'Add 1 to 8 start times.' }
  }
  if (closed.length > 100 || closed.some((day) => typeof day !== 'string' || !DAY.test(day))) {
    return { ok: false, error: 'Check the closed days.' }
  }
  return { ok: true, weekdays, times, closed }
}

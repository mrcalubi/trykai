// Hosts whose listings can run at the same time (00078), for /admin/listings.

type ListingRow = {
  title?: string | null
  host_id?: string | null
  users?: { display_name?: string | null; full_name?: string | null } | null
}

export type ParallelHost = { id: string; name: string; listings: string[]; on: boolean }

/** Hosts with two or more live listings, plus anyone already switched on. */
export function parallelHosts(rows: ListingRow[], onIds: string[]): ParallelHost[] {
  const on = new Set(onIds)
  const byHost = new Map<string, ParallelHost>()
  for (const row of rows) {
    if (!row.host_id) continue
    const host = byHost.get(row.host_id) ?? {
      id: row.host_id,
      name: row.users?.display_name?.trim() || row.users?.full_name?.trim() || 'Host',
      listings: [],
      on: on.has(row.host_id),
    }
    host.listings.push(row.title?.trim() || 'Untitled')
    byHost.set(row.host_id, host)
  }
  return [...byHost.values()]
    .filter((host) => host.listings.length > 1 || host.on)
    .sort((a, b) => Number(b.on) - Number(a.on) || a.name.localeCompare(b.name))
}

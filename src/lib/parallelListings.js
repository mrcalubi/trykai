/**
 * Hosts with a team can run different listings at the same time (00078). Only
 * the TryKai team turns it on. Off when the table isn't there yet.
 */
export async function loadParallelListings(client) {
  const { data, error } = await client.from('host_parallel_listings').select('host_id').maybeSingle()
  return !error && Boolean(data?.host_id)
}

export function parallelSwitchedLine(name, on, changed) {
  const dates = changed === 1 ? '1 date' : `${changed} dates`
  if (on) {
    return `${name} can run listings at the same time.${changed > 0 ? ` ${dates} came back.` : ''}`
  }
  return `${name} runs one listing at a time.${changed > 0 ? ` ${dates} hidden for clashes.` : ''}`
}

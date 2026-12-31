import { describe, expect, it } from 'vitest'
import { parallelHosts } from './parallelHosts.ts'

const row = (host_id: string, title: string, display_name = host_id) => ({ host_id, title, users: { display_name } })

describe('parallelHosts', () => {
  it('lists hosts with two or more listings, switched-on ones first', () => {
    const rows = [row('a', 'Clay'), row('a', 'Paint'), row('b', 'Beads'), row('b', 'Charms'), row('c', 'Solo')]
    expect(parallelHosts(rows, ['b'])).toEqual([
      { id: 'b', name: 'b', listings: ['Beads', 'Charms'], on: true },
      { id: 'a', name: 'a', listings: ['Clay', 'Paint'], on: false },
    ])
  })

  it('keeps a switched-on host with one listing left, so it can be turned off', () => {
    expect(parallelHosts([row('c', 'Solo')], ['c'])).toHaveLength(1)
  })

  it('falls back when a name is missing', () => {
    const rows = [{ host_id: 'a', title: null, users: null }, { host_id: 'a', title: 'B', users: null }]
    expect(parallelHosts(rows, [])[0]).toMatchObject({ name: 'Host', listings: ['Untitled', 'B'] })
  })
})

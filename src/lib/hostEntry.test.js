import { describe, expect, it } from 'vitest'
import { hostEntry } from './hostEntry'

describe('hostEntry', () => {
  it('sends an approved host to create listing', () => {
    expect(hostEntry('approved')).toEqual({
      label: 'Host a session',
      to: '/create-listing',
    })
  })

  it('sends a host with one listing straight to its Add dates form', () => {
    expect(hostEntry('approved', { userId: 'u1', listingIds: ['l1'] })).toEqual({
      label: 'Add dates',
      to: '/u/u1?tab=hosting&add=l1',
    })
  })

  it('sends a host with several listings to choose one', () => {
    expect(hostEntry('approved', { userId: 'u1', listingIds: ['l1', 'l2'] }).to).toBe(
      '/u/u1?tab=hosting#your-listings'
    )
  })

  it('sends everyone else to verification', () => {
    expect(hostEntry('pending')).toEqual({
      label: 'Become a host',
      to: '/verify-identity',
    })
    expect(hostEntry('unverified')).toEqual({
      label: 'Become a host',
      to: '/verify-identity',
    })
    expect(hostEntry('rejected')).toEqual({
      label: 'Become a host',
      to: '/verify-identity',
    })
    expect(hostEntry(null)).toEqual({
      label: 'Become a host',
      to: '/verify-identity',
    })
  })
})

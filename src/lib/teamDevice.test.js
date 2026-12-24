import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanEvent } from './analytics'
import { TEAM_DEVICE_KEY, isTeamDevice, markTeamDevice } from './teamDevice'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem(TEAM_DEVICE_KEY)
})

describe('team device', () => {
  it('stops analytics from a browser that has opened an admin page', () => {
    const event = { event: 'listing_viewed', properties: {} }
    expect(cleanEvent(event)).toEqual(event)
    markTeamDevice()
    expect(isTeamDevice()).toBe(true)
    expect(cleanEvent(event)).toBeNull()
  })

  it('works without storage', () => {
    const blocked = () => {
      throw new Error('blocked')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: () => {} })
    expect(() => markTeamDevice()).not.toThrow()
    expect(isTeamDevice()).toBe(false)
  })
})

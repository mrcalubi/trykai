import { afterEach, describe, expect, it, vi } from 'vitest'
import { messagesEnabled } from './features'

describe('messagesEnabled', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is on only when the setting is "true"', () => {
    expect(messagesEnabled({ VITE_MESSAGES_ENABLED: 'true' })).toBe(true)
    expect(messagesEnabled({ VITE_MESSAGES_ENABLED: ' TRUE ' })).toBe(true)
  })

  it('is off when the setting is missing, empty or anything else', () => {
    expect(messagesEnabled({})).toBe(false)
    expect(messagesEnabled({ VITE_MESSAGES_ENABLED: '' })).toBe(false)
    expect(messagesEnabled({ VITE_MESSAGES_ENABLED: 'false' })).toBe(false)
    expect(messagesEnabled({ VITE_MESSAGES_ENABLED: '1' })).toBe(false)
    expect(messagesEnabled(null)).toBe(false)
  })

  it('reads the build setting by default', () => {
    vi.stubEnv('VITE_MESSAGES_ENABLED', 'false')
    expect(messagesEnabled()).toBe(false)
    vi.stubEnv('VITE_MESSAGES_ENABLED', 'true')
    expect(messagesEnabled()).toBe(true)
  })
})

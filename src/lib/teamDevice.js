/**
 * Marks a browser the TryKai team uses, so its visits are left out of product
 * analytics. Set when an admin page opens (RequireAdmin). Storage can be
 * missing or throw; then the device simply keeps being counted.
 */
export const TEAM_DEVICE_KEY = 'trykai:team-device'

export function markTeamDevice() {
  try {
    globalThis.localStorage?.setItem(TEAM_DEVICE_KEY, '1')
  } catch {
    // Blocked storage: nothing to do.
  }
}

export function isTeamDevice() {
  try {
    return globalThis.localStorage?.getItem(TEAM_DEVICE_KEY) === '1'
  } catch {
    return false
  }
}

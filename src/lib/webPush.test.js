import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from './supabase'
import { currentPushSubscription, disablePush, enablePush, pushAvailability, vapidPublicKey } from './webPush'

vi.mock('./supabase')

function fakeWindow({ ua = 'Mozilla/5.0 (Linux; Android 14)', standalone = false, permission = 'default', push = true, existing = null, grant = 'granted' } = {}) {
  const subscription = existing ?? {
    endpoint: 'https://push.example/1',
    toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: vi.fn(async () => true),
  }
  const pushManager = {
    getSubscription: vi.fn(async () => existing),
    subscribe: vi.fn(async () => subscription),
  }
  const reg = { pushManager }
  const win = {
    navigator: {
      userAgent: ua,
      platform: 'Linux',
      maxTouchPoints: 0,
      standalone,
      serviceWorker: { register: vi.fn(async () => reg), getRegistration: vi.fn(async () => reg) },
    },
    matchMedia: () => ({ matches: standalone }),
    Notification: { permission, requestPermission: vi.fn(async () => grant) },
    subscription,
    pushManager,
  }
  if (push) win.PushManager = function PushManager() {}
  return win
}

beforeEach(() => {
  supabase.__reset()
  vi.stubEnv('VITE_VAPID_PUBLIC_KEY', 'BElT-key_AB')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('pushAvailability', () => {
  it('needs the key, an installed app on iPhone, and browser support', () => {
    expect(vapidPublicKey()).toBe('BElT-key_AB')
    expect(pushAvailability(fakeWindow())).toBe('ready')
    expect(pushAvailability(fakeWindow({ ua: 'iPhone; CPU iPhone OS 17' }))).toBe('needs-install')
    expect(pushAvailability(fakeWindow({ ua: 'iPhone; CPU iPhone OS 17', standalone: true }))).toBe('ready')
    expect(pushAvailability(fakeWindow({ push: false }))).toBe('unsupported')
    expect(pushAvailability(fakeWindow({ permission: 'denied' }))).toBe('blocked')
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', '')
    expect(pushAvailability(fakeWindow())).toBe('unsupported')
  })
})

describe('turning notifications on and off', () => {
  it('subscribes and saves this browser', async () => {
    const win = fakeWindow()
    supabase.rpc.mockResolvedValue({ data: true, error: null })
    expect(await enablePush(win)).toEqual({ ok: true })
    expect(win.pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) }),
    )
    expect(supabase.rpc).toHaveBeenCalledWith('save_push_subscription', {
      p_endpoint: 'https://push.example/1',
      p_p256dh: 'p',
      p_auth: 'a',
      p_user_agent: win.navigator.userAgent,
    })
  })

  it('explains a refused permission or a failed save', async () => {
    expect((await enablePush(fakeWindow({ grant: 'denied' }))).error).toMatch(/blocked/)
    supabase.rpc.mockResolvedValue({ data: false, error: null })
    expect((await enablePush(fakeWindow())).error).toMatch(/Couldn't turn on notifications\./)
    const broken = fakeWindow()
    broken.navigator.serviceWorker.register = vi.fn(async () => {
      throw new Error('no')
    })
    expect((await enablePush(broken)).error).toMatch(/on this device/)
  })

  it('finds and removes this browser', async () => {
    const existing = { endpoint: 'https://push.example/9', unsubscribe: vi.fn(async () => true) }
    const win = fakeWindow({ existing })
    expect(await currentPushSubscription(win)).toBe(existing)
    expect(await disablePush(win)).toEqual({ ok: true })
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: 'https://push.example/9' })
    expect(existing.unsubscribe).toHaveBeenCalled()
    expect(await disablePush(fakeWindow())).toEqual({ ok: true })
    expect(await currentPushSubscription(fakeWindow({ push: false }))).toBeNull()
    const noReg = fakeWindow()
    noReg.navigator.serviceWorker.getRegistration = vi.fn(async () => undefined)
    expect(await currentPushSubscription(noReg)).toBeNull()
  })
})

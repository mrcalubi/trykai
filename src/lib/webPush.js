/**
 * Phone and browser notifications for new messages (00066; DECISIONS.md,
 * 12 December 2026). Off unless VITE_VAPID_PUBLIC_KEY is set. iPhones only
 * allow it once TryKai is added to the Home Screen.
 */
import { supabase } from './supabase'

export function vapidPublicKey() {
  return import.meta.env.VITE_VAPID_PUBLIC_KEY || ''
}

/** 'unsupported' | 'needs-install' (iPhone in Safari) | 'blocked' | 'ready'. */
export function pushAvailability(win = window) {
  if (!vapidPublicKey()) return 'unsupported'
  const nav = win.navigator
  const ios = /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
  const standalone = win.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true
  if (ios && !standalone) return 'needs-install'
  if (!('serviceWorker' in nav) || !('PushManager' in win) || !('Notification' in win)) return 'unsupported'
  if (win.Notification.permission === 'denied') return 'blocked'
  return 'ready'
}

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (char) => char.charCodeAt(0))
}

async function registration(win) {
  return await win.navigator.serviceWorker.register('/sw.js')
}

/** The subscription this browser already has, if any. */
export async function currentPushSubscription(win = window) {
  if (pushAvailability(win) !== 'ready') return null
  const reg = await win.navigator.serviceWorker.getRegistration('/sw.js')
  return (await reg?.pushManager.getSubscription()) ?? null
}

/** Asks permission, subscribes this browser and saves it. */
export async function enablePush(win = window) {
  const permission = await win.Notification.requestPermission()
  if (permission !== 'granted') {
    return { error: 'Notifications are blocked for TryKai. Allow them in your browser settings, then try again.' }
  }
  try {
    const reg = await registration(win)
    const subscription =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey()),
      }))
    const json = subscription.toJSON()
    const { data, error } = await supabase.rpc('save_push_subscription', {
      p_endpoint: json.endpoint,
      p_p256dh: json.keys?.p256dh,
      p_auth: json.keys?.auth,
      p_user_agent: win.navigator.userAgent,
    })
    if (error || data === false) return { error: "Couldn't turn on notifications. Try again." }
    return { ok: true }
  } catch {
    return { error: "Couldn't turn on notifications on this device. Try again." }
  }
}

/** Turns them off for this browser only. */
export async function disablePush(win = window) {
  const subscription = await currentPushSubscription(win)
  if (!subscription) return { ok: true }
  await supabase.rpc('delete_push_subscription', { p_endpoint: subscription.endpoint })
  await subscription.unsubscribe()
  return { ok: true }
}

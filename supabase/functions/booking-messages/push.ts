// Web push sender for booking-messages and message-email-reply (00066).
import type { PushSender } from '../_shared/webPush.ts'

// Web push is on only when all three VAPID settings exist (OPERATIONS.md).
export async function pushSenderFromEnv(): Promise<PushSender | undefined> {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT')
  if (!publicKey || !privateKey || !subject) return undefined
  try {
    const webpush = (await import('npm:web-push@3.6.7')).default
    webpush.setVapidDetails(subject, publicKey, privateKey)
    return async (row, payload) => {
      const result = await webpush.sendNotification(
        { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
        payload,
        { TTL: 60 * 60 * 24 },
      )
      return result.statusCode
    }
  } catch (err) {
    console.error('web push unavailable', err instanceof Error ? err.message : err)
    return undefined
  }
}

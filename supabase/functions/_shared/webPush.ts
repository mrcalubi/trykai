// Web push for new messages (00066; DECISIONS.md, 12 December 2026). The
// actual encryption and sending is the web-push library, passed in by the
// booking-messages function only when VAPID keys are set, so this file has no
// remote imports and is tested like the rest.

export type PushSubscriptionRow = { endpoint: string; p256dh: string; auth: string }

/** Sends one payload to one browser; resolves with the push service's status code. */
export type PushSender = (subscription: PushSubscriptionRow, payload: string) => Promise<number>

// deno-lint-ignore no-explicit-any
type AdminLike = { from: (table: string) => any }

export type PushMessage = { title: string; body: string; url: string; tag?: string }

export function pushPayload(message: PushMessage): string {
  return JSON.stringify({
    title: message.title.slice(0, 80),
    body: message.body.slice(0, 160),
    url: message.url,
    tag: message.tag ?? message.url,
  })
}

/**
 * Sends to every browser the person turned notifications on in. Browsers the
 * push service says are gone (404 or 410) are forgotten. Never throws;
 * returns how many were delivered.
 */
export async function sendPushToUser(options: {
  admin: AdminLike
  userId: string
  message: PushMessage
  sender: PushSender
}): Promise<number> {
  try {
    const { data } = await options.admin
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth')
      .eq('user_id', options.userId)
    const rows = Array.isArray(data) ? (data as PushSubscriptionRow[]) : []
    const payload = pushPayload(options.message)
    let delivered = 0
    for (const row of rows) {
      let status = 0
      try {
        status = await options.sender(row, payload)
      } catch (err) {
        status = Number((err as { statusCode?: number })?.statusCode) || 0
      }
      if (status === 404 || status === 410) {
        await options.admin.from('push_subscriptions').delete().eq('endpoint', row.endpoint)
      } else if (status >= 200 && status < 300) {
        delivered += 1
      }
    }
    if (delivered > 0) {
      await options.admin
        .from('push_subscriptions')
        .update({ last_used_at: new Date().toISOString() })
        .eq('user_id', options.userId)
    }
    return delivered
  } catch (err) {
    console.error('push failed', err instanceof Error ? err.message : err)
    return 0
  }
}

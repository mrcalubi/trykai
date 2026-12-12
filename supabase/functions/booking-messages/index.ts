// Booking messages (00064; DECISIONS.md, 12 December 2026). Signed-in users
// send a message, a host messages everyone on a session, or someone reports a
// message. Reading is done straight from the browser with the booking_thread
// and my_message_threads RPCs. The work is in _shared/bookingMessages.ts.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonResponse, textResponse } from '../_shared/http.ts'
import { handleMessageAction } from '../_shared/bookingMessages.ts'
import { emailSiteUrl } from '../_shared/email.ts'
import type { PushSender } from '../_shared/webPush.ts'

// Web push is on only when all three VAPID settings exist (OPERATIONS.md).
async function pushSenderFromEnv(): Promise<PushSender | undefined> {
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

// Notifications finish after the reply where the runtime allows it.
function finishLater(work: Promise<unknown> | undefined) {
  if (!work) return Promise.resolve()
  const guarded = work.catch((err) => console.error('booking-messages background failed', err))
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime
  if (runtime?.waitUntil) {
    runtime.waitUntil(guarded)
    return Promise.resolve()
  }
  return guarded
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')

  try {
    const supabaseAuth = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const {
      data: { user },
    } = await supabaseAuth.auth.getUser()
    if (!user) return jsonResponse({ error: 'Unauthorized' }, 401)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    const request = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const result = await handleMessageAction({
      admin,
      userId: user.id,
      request,
      env: {
        siteUrl: emailSiteUrl(Deno.env.get('SITE_URL')),
        resendKey: Deno.env.get('RESEND_API_KEY'),
        telegramToken: Deno.env.get('TELEGRAM_BOT_TOKEN'),
        pushSender: await pushSenderFromEnv(),
      },
    })
    await finishLater(result.background)
    return jsonResponse(result.body, result.status)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('booking-messages failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

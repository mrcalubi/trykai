// Replies to message emails (00067; DECISIONS.md, 12 December 2026). Resend
// calls this with email.received for mail sent to r-<token>@MESSAGE_REPLY_DOMAIN.
// Off until RESEND_WEBHOOK_SECRET and MESSAGE_REPLY_DOMAIN are set
// (OPERATIONS.md). The work is in _shared/emailReplies.ts.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonResponse, textResponse } from '../_shared/http.ts'
import { handleInboundEmail, verifyWebhookSignature } from '../_shared/emailReplies.ts'
import { emailSiteUrl } from '../_shared/email.ts'
import { pushSenderFromEnv } from '../booking-messages/push.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')
  if (req.method !== 'POST') return jsonResponse({ error: 'POST only' }, 405)

  const secret = Deno.env.get('RESEND_WEBHOOK_SECRET') ?? ''
  const replyDomain = (Deno.env.get('MESSAGE_REPLY_DOMAIN') ?? '').toLowerCase()
  if (!secret || !replyDomain) return jsonResponse({ error: 'Email replies are not set up' }, 503)

  const body = await req.text()
  const valid = await verifyWebhookSignature({
    secret,
    id: req.headers.get('svix-id'),
    timestamp: req.headers.get('svix-timestamp'),
    signature: req.headers.get('svix-signature'),
    body,
  })
  if (!valid) return jsonResponse({ error: 'Invalid signature' }, 401)

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    const outcome = await handleInboundEmail({
      admin,
      event: JSON.parse(body),
      env: {
        replyDomain,
        resendKey: Deno.env.get('RESEND_API_KEY'),
        siteUrl: emailSiteUrl(Deno.env.get('SITE_URL')),
        telegramToken: Deno.env.get('TELEGRAM_BOT_TOKEN'),
        pushSender: await pushSenderFromEnv(),
      },
    })
    console.log('message-email-reply', outcome)
    return jsonResponse({ outcome })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('message-email-reply failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

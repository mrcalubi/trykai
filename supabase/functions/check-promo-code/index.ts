// Checks a promo code for the signed-in guest at checkout, so the browser can
// show the discount before they pay (DECISIONS.md, 10 December 2026). It only
// returns the code's public terms; create-payment-intent checks again and
// works out the real discount. A checkout this guest left with the code
// (closed the tab) is cancelled first, so it doesn't count as their use.
//
//   { code }  ->  { promo: PromoTerms }  or  { error, code: 'promo_unavailable' }

import Stripe from 'https://esm.sh/stripe@13.3.0?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonResponse, textResponse } from '../_shared/http.ts'
import {
  normalisePromoCode,
  PROMO_UNAVAILABLE_MESSAGES,
  promoUnavailableReason,
  promoUseCounts,
  publicPromoTerms,
  type PromoRow,
} from '../_shared/promo.ts'
import { releaseOwnUnpaidPromoCheckouts } from '../_shared/promoCheckout.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', {
  apiVersion: '2023-10-16',
  httpClient: Stripe.createFetchHttpClient(),
})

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

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const code = normalisePromoCode(body.code)
    const unavailable = (reason: keyof typeof PROMO_UNAVAILABLE_MESSAGES) =>
      jsonResponse({ error: PROMO_UNAVAILABLE_MESSAGES[reason], code: 'promo_unavailable' }, 400)
    if (!code) return unavailable('not_found')

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    const { data: promo } = await admin.from('promo_codes').select('*').eq('code', code).maybeSingle()
    let usesSoFar = 0
    let usesByThisUser = 0
    if (promo) {
      // A checkout this guest left (closed the tab) still holds a use.
      await releaseOwnUnpaidPromoCheckouts({ admin, stripe, promoId: promo.id, userId: user.id })
      const { data: uses } = await admin
        .from('promo_redemptions')
        .select('user_id, status, created_at')
        .eq('promo_code_id', promo.id)
        .neq('status', 'cancelled')
      ;({ usesSoFar, usesByThisUser } = promoUseCounts(uses, user.id, Date.now()))
    }

    const reason = promoUnavailableReason({ promo, now: Date.now(), usesSoFar, usesByThisUser })
    if (reason) return unavailable(reason)
    return jsonResponse({ promo: publicPromoTerms(promo as PromoRow) })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('check-promo-code failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

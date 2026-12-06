// POST { review_id } from the host who just replied to that guest review.
//
// Emails the guest that the host replied. Only the first save sends: the
// reply's guest_notified_at is claimed before the send, so edits and repeat
// calls send nothing. The page does not wait on it; a failure never touches
// the reply.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { asRecord, jsonResponse, textResponse } from '../_shared/http.ts'
import {
  sendReviewReplyEmail,
  type ReplyPerson,
  type ReviewReplyRow,
} from '../_shared/reviewReplyEmail.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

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

    const body = asRecord(await req.json().catch(() => null))
    const reviewId = typeof body?.review_id === 'string' ? body.review_id : ''
    if (!reviewId) return jsonResponse({ error: 'review_id required' }, 400)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )

    const { data: replyRow, error: replyError } = await admin
      .from('review_replies')
      .select('review_id, host_id, body, guest_notified_at')
      .eq('review_id', reviewId)
      .maybeSingle()
    if (replyError) {
      console.error('review-reply-email lookup failed', replyError.message)
      return jsonResponse({ error: 'Could not read that reply' }, 500)
    }
    const reply = (replyRow ?? null) as ReviewReplyRow | null
    if (!reply || reply.host_id !== user.id) return jsonResponse({ error: 'Forbidden' }, 403)
    if (reply.guest_notified_at) return jsonResponse({ ok: true, sent: false })

    const { data: review, error: reviewError } = await admin
      .from('reviews')
      .select(
        'id, reviewer_id, role, bookings ( sessions ( listings ( id, title ) ) )',
      )
      .eq('id', reviewId)
      .maybeSingle()
    if (reviewError || !review || review.role !== 'guest') {
      console.error('review-reply-email review lookup failed', reviewError?.message)
      return jsonResponse({ error: 'Could not read that review' }, 500)
    }

    const booking = asRecord(review.bookings)
    const session = asRecord(booking?.sessions)
    const listing = asRecord(session?.listings)
    const listingId = typeof listing?.id === 'string' ? listing.id : ''
    const listingTitle = typeof listing?.title === 'string' ? listing.title : 'your session'

    const [{ data: guestRow }, { data: hostRow }] = await Promise.all([
      admin
        .from('users')
        .select('id, full_name, display_name, email')
        .eq('id', review.reviewer_id)
        .maybeSingle(),
      admin
        .from('users')
        .select('id, full_name, display_name')
        .eq('id', user.id)
        .maybeSingle(),
    ])

    const result = await sendReviewReplyEmail({
      callerId: user.id,
      reply,
      guest: (guestRow ?? null) as ReplyPerson | null,
      host: (hostRow ?? { id: user.id }) as ReplyPerson,
      listingId,
      listingTitle,
      siteUrl: Deno.env.get('SITE_URL') ?? 'https://trykai.sg',
      apiKey: Deno.env.get('RESEND_API_KEY'),
      claim: async () => {
        const { data: claimed } = await admin
          .from('review_replies')
          .update({ guest_notified_at: new Date().toISOString() })
          .eq('review_id', reviewId)
          .is('guest_notified_at', null)
          .select('review_id')
        return Boolean(claimed?.length)
      },
    })

    if (result.error === 'forbidden') return jsonResponse({ error: 'Forbidden' }, 403)
    return jsonResponse({ ok: true, ...result })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('review-reply-email failed', message)
    return jsonResponse({ error: 'Unexpected error' }, 500)
  }
})

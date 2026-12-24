// Every booking, for the team, behind /admin/bookings. Admin JWT only, checked
// against users.is_admin the same way admin-listings does.
//
//   { action: 'list' }   { upcoming, recent }: confirmed and cancelled bookings
//                        with guest, friends, class, host and session time.
//   { action: 'guests' } one row per person who has booked or taken a seat, with
//                        their growth label (00074).
//   { action: 'tag', user_id, relation }
//                        team, known or stranger; null removes the tag. Returns
//                        the same as 'guests'.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonResponse, textResponse } from '../_shared/http.ts'
import {
  ADMIN_BOOKING_STATUSES,
  ADMIN_BOOKINGS_LIMIT,
  ADMIN_BOOKINGS_SELECT,
  splitAdminBookings,
} from '../_shared/adminBookings.ts'
import {
  ADMIN_GUESTS_LIMIT,
  GUEST_LABELS_SELECT,
  type GuestLabelRow,
  isGuestRelation,
  shapeAdminGuests,
} from '../_shared/adminGuests.ts'

function adminClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  )
}

async function requireAdmin(req: Request): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  const supabaseAuth = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
  )
  const {
    data: { user },
  } = await supabaseAuth.auth.getUser()
  if (!user) return { ok: false, response: jsonResponse({ error: 'Unauthorized' }, 401) }

  const { data: profile } = await adminClient()
    .from('users')
    .select('is_admin')
    .eq('id', user.id)
    .single()
  if (!profile?.is_admin) {
    return { ok: false, response: jsonResponse({ error: 'Not authorised' }, 403) }
  }
  return { ok: true, userId: user.id }
}

async function listBookings() {
  const { data, error } = await adminClient()
    .from('bookings')
    .select(ADMIN_BOOKINGS_SELECT)
    .in('status', [...ADMIN_BOOKING_STATUSES])
    .order('created_at', { ascending: false })
    .limit(ADMIN_BOOKINGS_LIMIT)
  if (error) return jsonResponse({ error: error.message }, 500)
  return jsonResponse(splitAdminBookings(data ?? [], Date.now()))
}

async function listGuests() {
  const { data, error } = await adminClient()
    .from('booking_growth_labels')
    .select(GUEST_LABELS_SELECT)
    .order('booked_at', { ascending: false })
    .limit(ADMIN_GUESTS_LIMIT)
  if (error) return jsonResponse({ error: error.message }, 500)
  return jsonResponse(shapeAdminGuests((data ?? []) as unknown as GuestLabelRow[]))
}

async function tagGuest(body: Record<string, unknown>, adminId: string) {
  const { user_id, relation } = body
  if (typeof user_id !== 'string' || !user_id || !(relation === null || isGuestRelation(relation))) {
    return jsonResponse({ error: 'Choose a guest and a tag.' }, 400)
  }
  // Only the tag columns, so a guest's own answer is never overwritten.
  const { error } = await adminClient()
    .from('guest_growth')
    .upsert(
      { user_id, relation, relation_set_by: adminId, relation_set_at: new Date().toISOString() },
      { onConflict: 'user_id' },
    )
  if (error) return jsonResponse({ error: error.message }, 500)
  return await listGuests()
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')

  try {
    const auth = await requireAdmin(req)
    if (!auth.ok) return auth.response

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    if (body.action === 'list') return await listBookings()
    if (body.action === 'guests') return await listGuests()
    if (body.action === 'tag') return await tagGuest(body, auth.userId)
    return jsonResponse({ error: 'Unknown action' }, 400)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('admin-bookings failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

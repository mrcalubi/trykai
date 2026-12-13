// Promo codes for the team, behind /admin/promo-codes (DECISIONS.md,
// 10 December 2026). Admin JWT only, checked against users.is_admin the same
// way admin-bookings does.
//
//   { action: 'list' }                         { codes }: every code with uses and discount given
//   { action: 'create', ...fields }            { code }: see parseNewPromo in _shared/promo.ts
//   { action: 'set_active', id, active }       { ok: true }: pause or resume a code

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonResponse, textResponse } from '../_shared/http.ts'
import { parseNewPromo, PROMO_CHECKOUT_HOLD_MINUTES } from '../_shared/promo.ts'

function adminClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  )
}

async function requireAdmin(
  req: Request,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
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

async function listCodes() {
  const admin = adminClient()
  const { data: codes, error } = await admin
    .from('promo_codes')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) return jsonResponse({ error: error.message }, 500)

  const { data: redemptions, error: usesError } = await admin
    .from('promo_redemptions')
    .select('promo_code_id, status, discount_cents, created_at')
  if (usesError) return jsonResponse({ error: usesError.message }, 500)

  // A checkout older than the hold was left (closed tab): not "in checkout".
  const holdFrom = Date.now() - PROMO_CHECKOUT_HOLD_MINUTES * 60_000
  const stats = new Map<string, { paid: number; pending: number; discountGiven: number }>()
  for (const row of redemptions ?? []) {
    const entry = stats.get(row.promo_code_id) ?? { paid: 0, pending: 0, discountGiven: 0 }
    if (row.status === 'confirmed') {
      entry.paid += 1
      entry.discountGiven += row.discount_cents
    } else if (row.status === 'pending' && Date.parse(row.created_at) > holdFrom) {
      entry.pending += 1
    }
    stats.set(row.promo_code_id, entry)
  }

  return jsonResponse({
    codes: (codes ?? []).map((code) => ({
      ...code,
      ...(stats.get(code.id) ?? { paid: 0, pending: 0, discountGiven: 0 }),
    })),
  })
}

async function createCode(body: Record<string, unknown>, userId: string) {
  const parsed = parseNewPromo(body)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, 400)
  const { data, error } = await adminClient()
    .from('promo_codes')
    .insert({ ...parsed.row, created_by: userId })
    .select('*')
    .single()
  if (error) {
    const taken = error.code === '23505'
    return jsonResponse({ error: taken ? 'That code already exists.' : error.message }, taken ? 409 : 500)
  }
  return jsonResponse({ code: data })
}

async function setActive(body: Record<string, unknown>) {
  if (typeof body.id !== 'string' || typeof body.active !== 'boolean') {
    return jsonResponse({ error: 'id and active are required' }, 400)
  }
  const { error } = await adminClient()
    .from('promo_codes')
    .update({ active: body.active })
    .eq('id', body.id)
  if (error) return jsonResponse({ error: error.message }, 500)
  return jsonResponse({ ok: true })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')

  try {
    const auth = await requireAdmin(req)
    if (!auth.ok) return auth.response

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    if (body.action === 'list') return await listCodes()
    if (body.action === 'create') return await createCode(body, auth.userId)
    if (body.action === 'set_active') return await setActive(body)
    return jsonResponse({ error: 'Unknown action' }, 400)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('admin-promo-codes failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

// The listing review queue behind /admin/listings (00036). Admin JWT only,
// checked against users.is_admin the same way admin-verifications does.
//
//   { action: 'list' }                                   listings waiting on the
//                                                        team or on the host's fix
//   { action: 'review', listing_id, decision, note }     approve, or ask for a
//                                                        change; emails the host
//   { action: 'parallel_hosts' }                         hosts with 2+ live listings
//   { action: 'set_parallel', host_id, on }              let a host's listings run
//                                                        at the same time (00078)
//   { action: 'auto_dates' }                             days and times that add
//                                                        themselves (00079)
//   { action: 'set_auto_dates', host_id, on, weekdays, start_times, closed_dates }

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { autoDatesByHost, readAutoDates } from '../_shared/autoDates.ts'
import {
  listingApprovedHtml,
  listingApprovedSubject,
  listingChangesHtml,
  listingChangesSubject,
  sendResendEmail,
} from '../_shared/email.ts'
import { asRecord, jsonResponse, textResponse } from '../_shared/http.ts'
import { prepareListingReview } from '../_shared/listingReview.ts'
import { loadListingPlaceNames } from '../_shared/locations.ts'
import { parallelHosts } from '../_shared/parallelHosts.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function adminClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  )
}

async function requireAdmin(req: Request): Promise<
  { ok: true; userId: string } | { ok: false; response: Response }
> {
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

type HostRow = {
  id?: string
  full_name?: string | null
  display_name?: string | null
  email?: string | null
  verification_method?: string | null
  verified_name?: string | null
  teaching_plan?: string | null
}

async function listQueue() {
  const { data: rows, error } = await adminClient()
    .from('listings')
    .select(
      'id, title, description, category, area, price_per_person, duration_mins, photo_urls, whats_provided, what_to_bring, review_status, review_note, review_requested_at, users!host_id (id, full_name, display_name, email, verification_method, verified_name, teaching_plan)',
    )
    .in('review_status', ['pending', 'changes_requested'])
    // delete_listing only sets is_active = false, so a listing the host
    // deleted keeps its review_status. Leave those out of the queue.
    .eq('is_active', true)
    .order('review_requested_at', { ascending: true, nullsFirst: true })
    .limit(100)
  if (error) return jsonResponse({ error: error.message }, 500)

  const listingIds = (rows ?? []).map((row) => row.id).filter(Boolean)
  const addonsByListing = new Map<string, Record<string, unknown>[]>()
  if (listingIds.length > 0) {
    const { data: addonRows, error: addonError } = await adminClient()
      .from('listing_addons')
      .select('listing_id, name, description, price_cents, unit, photo_url, position')
      .in('listing_id', listingIds)
      .eq('is_active', true)
      .order('position', { ascending: true })
    const missingTable =
      addonError &&
      (addonError.code === 'PGRST205' ||
        addonError.code === '42P01' ||
        /PGRST205|42P01/.test(addonError.message ?? ''))
    if (addonError && !missingTable) return jsonResponse({ error: addonError.message }, 500)
    for (const addon of addonRows ?? []) {
      const listingId = String(addon.listing_id ?? '')
      if (!listingId) continue
      const list = addonsByListing.get(listingId) ?? []
      list.push({
        name: addon.name,
        description: addon.description ?? '',
        price_cents: addon.price_cents,
        unit: addon.unit,
        photo_url: addon.photo_url ?? null,
      })
      addonsByListing.set(listingId, list)
    }
  }

  // Every active location of a multi-location listing (00059). Empty on failure.
  const placeNames = await loadListingPlaceNames(adminClient(), listingIds)

  const listings = (rows ?? []).map((row) => {
    const host = (asRecord(row.users) ?? {}) as HostRow
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category,
      area: row.area,
      price_per_person: row.price_per_person,
      duration_mins: row.duration_mins,
      photo_urls: Array.isArray(row.photo_urls) ? row.photo_urls : [],
      whats_provided: Array.isArray(row.whats_provided) ? row.whats_provided : [],
      what_to_bring: Array.isArray(row.what_to_bring) ? row.what_to_bring : [],
      addons: addonsByListing.get(String(row.id)) ?? [],
      locations: placeNames.get(String(row.id)) ?? [],
      review_status: row.review_status,
      review_note: row.review_note,
      review_requested_at: row.review_requested_at,
      host: {
        id: host.id ?? null,
        name: host.full_name || host.display_name || 'Host',
        email: host.email ?? null,
        verification_method: host.verification_method ?? null,
        verified_name: host.verification_method === 'singpass' ? host.verified_name ?? null : null,
        teaching_plan: host.teaching_plan ?? null,
      },
    }
  })

  return jsonResponse({ listings })
}

async function review(reviewerId: string, body: Record<string, unknown>) {
  const listingId = typeof body.listing_id === 'string' ? body.listing_id : ''
  if (!UUID.test(listingId)) return jsonResponse({ error: 'listing_id is required' }, 400)

  const prepared = prepareListingReview({ decision: body.decision, note: body.note })
  if (!prepared.ok) return jsonResponse({ error: prepared.message }, prepared.status)

  const admin = adminClient()
  const { data: listing } = await admin
    .from('listings')
    .select('id, title, review_status, is_active, users!host_id (full_name, display_name, email)')
    .eq('id', listingId)
    .maybeSingle()
  if (!listing) return jsonResponse({ error: 'Listing not found' }, 404)
  if (listing.is_active === false) {
    return jsonResponse({ error: 'The host has deleted this listing.' }, 409)
  }

  // A second click on the same decision is a no-op, and sends no second email.
  if (listing.review_status === prepared.decision && prepared.decision === 'approved') {
    return jsonResponse({ ok: true, decision: prepared.decision, unchanged: true })
  }

  const { error: reviewError } = await admin.rpc('review_listing', {
    p_listing_id: listingId,
    p_decision: prepared.decision,
    p_note: prepared.note,
    p_reviewer_id: reviewerId,
  })
  if (reviewError) return jsonResponse({ error: reviewError.message }, 400)

  const host = (asRecord(listing.users) ?? {}) as HostRow
  const hostName = host.display_name || host.full_name || null
  const siteUrl = Deno.env.get('SITE_URL') ?? 'https://trykai.sg'
  const apiKey = Deno.env.get('RESEND_API_KEY')

  if (prepared.decision === 'approved') {
    await sendResendEmail({
      apiKey,
      to: host.email,
      subject: listingApprovedSubject(listing.title),
      html: listingApprovedHtml({ siteUrl, hostName, listingId, title: listing.title }),
    })
  } else {
    await sendResendEmail({
      apiKey,
      to: host.email,
      subject: listingChangesSubject(listing.title),
      html: listingChangesHtml({
        siteUrl,
        hostName,
        listingId,
        title: listing.title,
        note: prepared.note as string,
      }),
    })
  }

  return jsonResponse({ ok: true, decision: prepared.decision })
}

async function listParallelHosts() {
  const admin = adminClient()
  const [{ data: rows, error }, { data: onRows, error: onError }] = await Promise.all([
    admin
      .from('listings')
      .select('title, host_id, users!host_id (display_name, full_name)')
      .eq('is_active', true)
      .eq('review_status', 'approved')
      .order('created_at', { ascending: true }),
    admin.from('host_parallel_listings').select('host_id'),
  ])
  if (error || onError) return jsonResponse({ error: (error ?? onError)?.message }, 500)
  // deno-lint-ignore no-explicit-any
  return jsonResponse({ hosts: parallelHosts((rows ?? []) as any[], (onRows ?? []).map((row) => row.host_id)) })
}

async function setParallel(adminId: string, body: Record<string, unknown>) {
  const hostId = typeof body.host_id === 'string' ? body.host_id : ''
  if (!UUID.test(hostId)) return jsonResponse({ error: 'host_id is required' }, 400)
  if (typeof body.on !== 'boolean') return jsonResponse({ error: 'on must be true or false' }, 400)
  const { data, error } = await adminClient().rpc('set_host_parallel_listings', {
    p_host_id: hostId,
    p_on: body.on,
  })
  if (error) return jsonResponse({ error: error.message }, 400)
  console.log('parallel listings', JSON.stringify({ host_id: hostId, on: body.on, changed: data, by: adminId }))
  return jsonResponse({ ok: true, on: body.on, changed: data ?? 0 })
}

async function listAutoDates() {
  const { data, error } = await adminClient().rpc('admin_auto_dates')
  if (error) return jsonResponse({ error: error.message }, 500)
  return jsonResponse({ hosts: autoDatesByHost(data ?? []) })
}

async function setAutoDates(adminId: string, body: Record<string, unknown>) {
  const hostId = typeof body.host_id === 'string' ? body.host_id : ''
  if (!UUID.test(hostId)) return jsonResponse({ error: 'host_id is required' }, 400)
  if (typeof body.on !== 'boolean') return jsonResponse({ error: 'on must be true or false' }, 400)
  let settings: { weekdays: number[]; times: string[]; closed: string[] } | null = null
  if (body.on) {
    const read = readAutoDates(body)
    if (!read.ok) return jsonResponse({ error: read.error }, 400)
    settings = read
  }
  const { data, error } = await adminClient().rpc('set_host_auto_dates', {
    p_host_id: hostId,
    p_on: body.on,
    p_weekdays: settings?.weekdays ?? null,
    p_start_times: settings?.times ?? null,
    p_closed_dates: settings?.closed ?? null,
  })
  if (error) return jsonResponse({ error: error.message }, 400)
  console.log('auto dates', JSON.stringify({ host_id: hostId, on: body.on, added: data, by: adminId }))
  return jsonResponse({ ok: true, on: body.on, added: data ?? 0 })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return textResponse('ok')

  try {
    const auth = await requireAdmin(req)
    if (!auth.ok) return auth.response

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    if (body.action === 'list') return await listQueue()
    if (body.action === 'review') return await review(auth.userId, body)
    if (body.action === 'parallel_hosts') return await listParallelHosts()
    if (body.action === 'set_parallel') return await setParallel(auth.userId, body)
    if (body.action === 'auto_dates') return await listAutoDates()
    if (body.action === 'set_auto_dates') return await setAutoDates(auth.userId, body)
    return jsonResponse({ error: 'Unknown action' }, 400)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error'
    console.error('admin-listings failed', message)
    return jsonResponse({ error: message }, 500)
  }
})

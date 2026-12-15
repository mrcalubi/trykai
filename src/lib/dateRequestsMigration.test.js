import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(
  resolve(import.meta.dirname, '../../supabase/migrations/00069_date_requests.sql'),
  'utf8',
)

function fn(name) {
  const start = migration.indexOf(`create or replace function public.${name}(`)
  expect(start).toBeGreaterThan(-1)
  return migration.slice(start, migration.indexOf('$$;', start))
}

describe('00069 date requests', () => {
  it('keeps the table away from clients, one pending request per guest per listing', () => {
    expect(migration).toMatch(/create table if not exists public\.date_requests/)
    expect(migration).toMatch(/check \(cardinality\(options\) between 1 and 3\)/)
    expect(migration).toMatch(/check \(group_size between 1 and 10\)/)
    expect(migration).toMatch(/alter table public\.date_requests enable row level security/)
    expect(migration).toMatch(/revoke all on table public\.date_requests from public, anon, authenticated/)
    expect(migration).not.toMatch(/grant [a-z, ]+ on table public\.date_requests to (anon|authenticated)/)
    expect(migration).toMatch(
      /create unique index if not exists date_requests_one_pending_key\s+on public\.date_requests \(listing_id, guest_id\)\s+where status = 'pending'/,
    )
  })

  it('expires a request once every time is inside the booking cutoff', () => {
    expect(fn('date_request_open_options')).toMatch(/o > now\(\) \+ make_interval\(hours => coalesce\(p_cutoff_hours, 3\)\)/)
    expect(fn('my_date_request')).toMatch(/then 'expired'/)
    expect(fn('host_date_requests')).toMatch(/cardinality\(public\.date_request_open_options\(r\.options, l\.booking_cutoff_hours\)\) > 0/)
  })

  it('shows a guest only their own request, and a host only their own listings', () => {
    expect(fn('my_date_request')).toMatch(/r\.guest_id = auth\.uid\(\)/)
    expect(fn('my_date_request')).toMatch(/b\.guest_id = auth\.uid\(\)\s+and b\.status = 'confirmed'/)
    expect(fn('cancel_my_date_request')).toMatch(/guest_id = auth\.uid\(\)\s+and status = 'pending'/)
    expect(fn('host_date_requests')).toMatch(/l\.host_id = auth\.uid\(\)/)
    for (const name of ['my_date_request(uuid)', 'cancel_my_date_request(uuid)', 'host_date_requests()', 'decline_date_request(uuid)']) {
      const escaped = name.replace(/[()]/g, '\\$&')
      expect(migration).toMatch(new RegExp(`revoke all on function public\\.${escaped} from public, anon`))
      expect(migration).toMatch(new RegExp(`grant execute on function public\\.${escaped} to authenticated`))
    }
  })

  it('accepts only for the host, only an asked-for time, only with payouts on', () => {
    const accept = fn('accept_date_request')
    expect(accept).toMatch(/security definer/)
    expect(accept).toMatch(/for update/)
    expect(accept).toMatch(/v_listing\.host_id is distinct from auth\.uid\(\)/)
    expect(accept).toMatch(/v_request\.status <> 'pending'/)
    expect(accept).toMatch(/not \(p_starts_at = any \(v_request\.options\)\)/)
    expect(accept).toMatch(/stripe_payouts_enabled/)
    expect(migration).toMatch(/grant execute on function public\.accept_date_request\(uuid, timestamptz\) to authenticated/)
  })

  it('opens the date through add_listing_session, or points at the one already on', () => {
    const accept = fn('accept_date_request')
    expect(accept).toMatch(/s\.starts_at = p_starts_at/)
    expect(accept).toMatch(/s\.status in \('open', 'full'\)/)
    expect(accept).toMatch(/public\.add_listing_session\(\s*v_listing\.id,\s*p_starts_at,/)
  })

  it('answers every pending request for the same time, class and place', () => {
    const accept = fn('accept_date_request')
    expect(accept).toMatch(/p_starts_at = any \(r\.options\)/)
    expect(accept).toMatch(/r\.type_id is not distinct from v_request\.type_id/)
    expect(accept).toMatch(/'request_ids', to_jsonb\(v_ids\)/)
  })

  it('declines only for the host', () => {
    expect(fn('decline_date_request')).toMatch(/l\.host_id = auth\.uid\(\)\s+and r\.status = 'pending'/)
  })

  it('counts open date requests and old keen taps in the browse pill, each guest once', () => {
    const counts = fn('listing_keen_counts')
    expect(counts).toMatch(/count\(distinct x\.guest_id\)/)
    expect(counts).toMatch(/from public\.listing_interests i/)
    expect(counts).toMatch(/from public\.date_requests r/)
    expect(counts).toMatch(/l\.review_status = 'approved'/)
    expect(counts).toMatch(/public\.listing_host_in_good_standing\(l\.id\)/)
    expect(migration).toMatch(/grant execute on function public\.listing_keen_counts\(uuid\[\]\) to anon, authenticated/)
  })
})

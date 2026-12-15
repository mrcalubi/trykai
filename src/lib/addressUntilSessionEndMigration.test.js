import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(
  resolve(import.meta.dirname, '../../supabase/migrations/00069_address_until_session_end.sql'),
  'utf8',
)
const checkSql = readFileSync(
  resolve(import.meta.dirname, '../../supabase/tests/address_until_session_end_check.sql'),
  'utf8',
)

const SESSION_NOT_OVER =
  /and now\(\) <= s\.starts_at\s*\+ make_interval\(mins => coalesce\(nullif\(s\.duration_mins, 0\), nullif\((l\.duration_mins|v_listing_mins), 0\), 120\)\)/g

function body(name) {
  const start = migration.indexOf(`create or replace function public.${name}(`)
  const end = migration.indexOf('$$;', start)
  expect(start).toBeGreaterThan(-1)
  return migration.slice(start, end)
}

describe('00069 address until the session ends', () => {
  it('gives a guest the address, directions and location details only until their session ends', () => {
    for (const name of ['listing_address', 'listing_arrival_instructions', 'listing_location_details']) {
      expect(body(name).match(SESSION_NOT_OVER)).toHaveLength(1)
    }
    // The next session still to come, not the latest past one.
    expect(migration).not.toMatch(/s\.starts_at desc/)
    expect(body('listing_address')).toMatch(/order by s\.starts_at\s+limit 1/)
  })

  it('keeps the host on their own address and the same grants', () => {
    expect(body('listing_address')).toMatch(/if auth\.uid\(\) = v_host_id then\s+return v_address;/)
    expect(body('listing_location_details')).toMatch(/v_uid = v_host/)
    expect(migration).toMatch(/revoke all on function public\.listing_address\(uuid\) from public, anon;/)
    expect(migration).toMatch(/grant execute on function public\.listing_address\(uuid\) to authenticated;/)
    expect(migration).toMatch(/grant execute on function public\.listing_arrival_instructions\(uuid\) to authenticated;/)
    expect(migration).toMatch(/grant execute on function public\.listing_location_details\(uuid\) to anon, authenticated;/)
  })

  it('has a rollback check covering one place, several places, friends and the host', () => {
    expect(checkSql).toMatch(/^begin;/m)
    expect(checkSql).toMatch(/^rollback;/m)
    expect(checkSql).toContain('a guest whose session has ended should not get the address')
    expect(checkSql).toContain('a friend whose session has ended should not get the address')
    expect(checkSql).toContain('a guest should see the address while their session is on')
    expect(checkSql).toContain('the place whose session has ended should not show its address')
    expect(checkSql).toContain('the host should always see the address')
  })
})

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(
  resolve(import.meta.dirname, '../../supabase/migrations/00072_date_request_session_removed.sql'),
  'utf8',
)

describe('00072 date request whose date was removed', () => {
  it('declines the accepted requests of a session that is cancelled or deleted', () => {
    expect(migration).toMatch(/create or replace function public\.date_requests_on_session_removed\(\)/)
    expect(migration).toMatch(/security definer/)
    expect(migration).toMatch(/set status = 'declined',\s+responded_at = now\(\),\s+updated_at = now\(\)\s+where session_id = v_session\s+and status = 'accepted'/)
    expect(migration).toMatch(/revoke all on function public\.date_requests_on_session_removed\(\) from public, anon, authenticated/)
  })

  it('fires when a date is cancelled, not when it is only held', () => {
    expect(migration).toMatch(
      /after update of status on public\.sessions\s+for each row\s+when \(new\.status = 'cancelled' and old\.status is distinct from 'cancelled'\)/,
    )
    expect(migration).not.toMatch(/new\.status = 'held'/)
  })

  it('fires before a hard delete, while the request still points at the session', () => {
    expect(migration).toMatch(/before delete on public\.sessions\s+for each row\s+execute function public\.date_requests_on_session_removed\(\)/)
  })

  it('puts right requests already accepted onto a removed date', () => {
    expect(migration).toMatch(/where r\.status = 'accepted'\s+and \(\s+r\.session_id is null/)
    expect(migration).toMatch(/s\.status = 'cancelled'/)
  })
})

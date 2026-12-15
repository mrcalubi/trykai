import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(
  resolve(import.meta.dirname, '../../supabase/migrations/00071_listing_date_requests_toggle.sql'),
  'utf8',
)

describe('00071 date requests switch', () => {
  it('adds the column on by default, public to read, host to write', () => {
    expect(migration).toMatch(
      /alter table public\.listings\s+add column if not exists accepts_date_requests boolean not null default true/,
    )
    expect(migration).toMatch(/grant select \(accepts_date_requests\) on table public\.listings to anon, authenticated/)
    expect(migration).toMatch(/grant update \(accepts_date_requests\) on table public\.listings to authenticated/)
    expect(migration).not.toMatch(/grant update \(accepts_date_requests\)[^;]*anon/)
  })
})

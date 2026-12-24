import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from './supabase'
import { defaultWelcome, loadWelcomeMessage, saveWelcomeMessage, welcomeSummary } from './welcomeMessage'

vi.mock('./supabase')

beforeEach(() => supabase.__reset())

describe('welcome message', () => {
  it('shows hosts the same words the database sends', () => {
    const sql = readFileSync('supabase/migrations/00076_welcome_message.sql', 'utf8')
    const [before, after] = defaultWelcome('@@', '##').replace('Hi ##', '').split('@@')
    expect(sql).toContain(`'${before}' || v_title`)
    expect(sql).toContain(`'${after}'`)
    expect(defaultWelcome('')).toContain('booking your class.')
  })

  it('loads what is saved, and hides itself before the table exists', async () => {
    supabase.__on('listing_welcome_messages', 'select', { data: { body: 'Hello' }, error: null })
    expect(await loadWelcomeMessage(supabase, 'l1')).toEqual({ available: true, body: 'Hello' })
    supabase.__on('listing_welcome_messages', 'select', { data: null, error: null })
    expect(await loadWelcomeMessage(supabase, 'l1')).toEqual({ available: true, body: '' })
    supabase.__on('listing_welcome_messages', 'select', { data: null, error: { message: 'missing' } })
    expect(await loadWelcomeMessage(supabase, 'l1')).toEqual({ available: false, body: '' })
  })

  it('saves trimmed words, and empty goes back to the default', async () => {
    const upsert = vi.fn(async () => ({ error: null }))
    const eq = vi.fn(async () => ({ error: null }))
    const client = { from: () => ({ upsert, delete: () => ({ eq }) }) }
    await saveWelcomeMessage(client, 'l1', '  Pick a colour  ')
    expect(upsert.mock.calls[0][0]).toMatchObject({ listing_id: 'l1', body: 'Pick a colour' })
    await saveWelcomeMessage(client, 'l1', '   ')
    expect(eq).toHaveBeenCalledWith('listing_id', 'l1')
    expect(upsert).toHaveBeenCalledTimes(1)
  })

  it('sums it up in one line', () => {
    expect(welcomeSummary('Which\ncolour?')).toBe('"Which colour?"')
    expect(welcomeSummary(' ')).toBe('A short hello from TryKai')
  })
})

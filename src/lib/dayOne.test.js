import { beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from './supabase'
import { dayOneNumber } from './dayOne'

vi.mock('./supabase')

describe('dayOneNumber', () => {
  beforeEach(() => {
    supabase.rpc.mockReset()
  })

  it('reads the number, and treats a missing migration or offline as nothing', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: 12, error: null })
    expect(await dayOneNumber('user-1')).toBe(12)
    expect(supabase.rpc).toHaveBeenLastCalledWith('day_one_number', { p_user_id: 'user-1' })
    supabase.rpc.mockResolvedValueOnce({ data: null, error: null })
    expect(await dayOneNumber('user-1')).toBeNull()
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    expect(await dayOneNumber('user-1')).toBeNull()
    supabase.rpc.mockRejectedValueOnce(new Error('offline'))
    expect(await dayOneNumber('user-1')).toBeNull()
    expect(await dayOneNumber(null)).toBeNull()
  })
})

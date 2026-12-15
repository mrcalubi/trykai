import { supabase } from './supabase'

/**
 * Day One guests (00053): the first 50 people with a confirmed seat before
 * the official launch (1 December 2026) got a numbered badge for good. The
 * database decides who has a number; this only reads it for the profile pill.
 * The launch banner that advertised it was replaced by AnnouncementBar
 * (DECISIONS.md, 15 December 2026).
 */

/** Someone's Day One number, or null. */
export async function dayOneNumber(userId) {
  if (!userId) return null
  try {
    const { data, error } = await supabase.rpc('day_one_number', { p_user_id: userId })
    if (error) return null
    const number = Number(data)
    return Number.isInteger(number) && number > 0 ? number : null
  } catch {
    return null
  }
}

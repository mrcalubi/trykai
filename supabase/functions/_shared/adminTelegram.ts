// Telegram messages to TryKai admins: every user with is_admin who connected
// Telegram in Settings (the same bot hosts use). Shared by the new-booking
// alert (adminBookings.ts) and nudge alerts (adminNudges.ts). Never throws.

import { envValue, sendTelegram, type TelegramMessage } from './telegram.ts'

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

// Same loose shape as telegram.ts, so the real Supabase client fits.
// deno-lint-ignore no-explicit-any
export type AdminClientLike = { from: (table: string) => any }

/** Sends `message` to every linked admin. Returns how many were sent. */
export async function sendTelegramToAdmins(
  admin: AdminClientLike,
  message: TelegramMessage,
  deps: { token?: string; fetchImpl?: FetchLike } = {},
): Promise<number> {
  let sent = 0
  try {
    const token = deps.token ?? envValue('TELEGRAM_BOT_TOKEN')
    if (!token) return 0
    const { data } = await admin
      .from('users')
      .select('telegram_chat_id')
      .eq('is_admin', true)
      .not('telegram_chat_id', 'is', null)
    for (const row of (data as { telegram_chat_id?: number | string | null }[] | null) ?? []) {
      const result = await sendTelegram({ token, chatId: row.telegram_chat_id, message, fetchImpl: deps.fetchImpl })
      if (result === 'sent') sent += 1
    }
  } catch (err) {
    console.error('admin telegram failed', err instanceof Error ? err.message : err)
  }
  return sent
}

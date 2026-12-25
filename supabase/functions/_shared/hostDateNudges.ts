// Nudges for hosts whose dates have run out (00077), sent from the hourly
// send-reminders job. claim_host_date_nudges() picks and claims due hosts in
// the database, so this only formats and sends. A failed send is logged, not
// retried (same rule as the session and review reminders).

import { hostDatesNudgeHtml, hostDatesNudgeSubject, sendResendEmail } from './email.ts'
import { isReviewQuietTime } from './reviewReminders.ts'

/** Per run. Whoever is left over is picked up an hour later. */
export const HOST_NUDGE_CAP = 50

export type HostDateNudgeRow = {
  /** 24 hours after their last date ended, or 7 days. */
  kind: 'day_1' | 'day_7'
  host_id: string
  recipient_email: string | null
  recipient_name: string | null
  listing_id: string
  listing_title: string | null
  classes_held: number | null
  unsubscribe_token: string | null
}

export type HostDateNudgeSummary = {
  host_nudges_sent: number
  host_nudges_failed: number
}

type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>
}

export function hostDateNudgeEmail(
  row: HostDateNudgeRow,
  siteUrl?: string,
): { to: string; subject: string; html: string } | null {
  const to = row.recipient_email
  const listingTitle = (row.listing_title || '').trim()
  if (!to || !listingTitle || !row.listing_id) return null
  const classesHeld = Number(row.classes_held) || 0
  return {
    to,
    subject: hostDatesNudgeSubject(row.kind, classesHeld),
    html: hostDatesNudgeHtml({
      kind: row.kind,
      hostName: row.recipient_name,
      listingId: row.listing_id,
      listingTitle,
      classesHeld,
      unsubscribeToken: row.unsubscribe_token,
      siteUrl,
    }),
  }
}

export async function sendHostDateNudges(
  admin: RpcClient,
  options: {
    apiKey: string | undefined
    siteUrl?: string
    cap: number
    /** Nothing is claimed or sent from 9pm to 9am; the first run after 9am picks it up. */
    nowMs: number
    send?: typeof sendResendEmail
    /** Telegram copy, called after the email. */
    onSent?: (row: HostDateNudgeRow) => Promise<unknown>
  },
): Promise<HostDateNudgeSummary> {
  const summary: HostDateNudgeSummary = { host_nudges_sent: 0, host_nudges_failed: 0 }
  const cap = Math.min(options.cap, HOST_NUDGE_CAP)
  if (cap <= 0 || isReviewQuietTime(options.nowMs)) return summary
  const send = options.send ?? sendResendEmail

  const { data, error } = await admin.rpc('claim_host_date_nudges', { p_limit: cap })
  if (error) throw new Error(`claim_host_date_nudges: ${error.message ?? 'failed'}`)

  for (const row of (Array.isArray(data) ? data : []) as HostDateNudgeRow[]) {
    const email = hostDateNudgeEmail(row, options.siteUrl)
    if (!email) {
      summary.host_nudges_failed += 1
      continue
    }
    try {
      await send({ apiKey: options.apiKey, ...email })
      summary.host_nudges_sent += 1
    } catch (err) {
      summary.host_nudges_failed += 1
      console.error('host date nudge failed', row.kind, err instanceof Error ? err.message : err)
      continue
    }
    try {
      await options.onSent?.(row)
    } catch (err) {
      console.error('host date nudge telegram failed', err instanceof Error ? err.message : err)
    }
  }
  return summary
}

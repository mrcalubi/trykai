import {
  publicDisplayName,
  reviewReplyGuestHtml,
  reviewReplyGuestSubject,
  sendResendEmail,
} from './email.ts'

export type ReviewReplyRow = {
  review_id: string
  host_id: string
  body: string
  guest_notified_at: string | null
}

export type ReplyPerson = {
  id: string
  full_name?: string | null
  display_name?: string | null
  email?: string | null
}

/** Only the host who wrote the reply may trigger the guest email. */
export function callerWroteReply(
  reply: { host_id?: string | null } | null,
  callerId: string | null,
): boolean {
  return Boolean(reply && callerId && reply.host_id === callerId)
}

/**
 * Emails the guest once about the host's reply to their review. Claims
 * guest_notified_at before sending, so edits and repeat calls send nothing.
 */
export async function sendReviewReplyEmail(options: {
  callerId: string
  reply: ReviewReplyRow | null
  guest: ReplyPerson | null
  host: ReplyPerson
  listingId: string
  listingTitle: string
  claim: () => Promise<boolean>
  sendEmail?: typeof sendResendEmail
  siteUrl: string
  apiKey: string | undefined
}): Promise<{ sent: boolean; error?: string }> {
  if (!callerWroteReply(options.reply, options.callerId)) {
    return { sent: false, error: 'forbidden' }
  }
  const reply = options.reply as ReviewReplyRow
  if (reply.guest_notified_at) return { sent: false }
  if (!options.guest?.email) return { sent: false }

  const claimed = await options.claim()
  if (!claimed) return { sent: false }

  const send = options.sendEmail ?? sendResendEmail
  const hostName = publicDisplayName(options.host) || 'Your host'
  await send({
    apiKey: options.apiKey,
    to: options.guest.email,
    subject: reviewReplyGuestSubject(hostName),
    html: reviewReplyGuestHtml({
      siteUrl: options.siteUrl,
      guestName: publicDisplayName(options.guest) || null,
      hostName,
      listingId: options.listingId,
      listingTitle: options.listingTitle,
      reply: reply.body,
    }),
  })
  return { sent: true }
}

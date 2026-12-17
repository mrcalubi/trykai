// Reply to a message by email (00067; DECISIONS.md, 12 December 2026).
// Message emails get a reply-to of r-<token>@<MESSAGE_REPLY_DOMAIN>; Resend
// receives replies on that domain and calls message-email-reply with
// email.received. This file checks the webhook, finds the conversation and
// the person, strips the quoted email, and posts the reply.

import { sharesContact } from './messageRules.ts'
import type { PushSender } from './webPush.ts'
import { loadDisplayName, loadInquiryContext, loadThreadContext, MESSAGE_MAX_LENGTH, notifyThread } from './bookingMessages.ts'

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>
// deno-lint-ignore no-explicit-any
type AdminLike = { from: (table: string) => any; rpc: (fn: string, args?: Record<string, unknown>) => any }

export function replyAddress(token: string, domain: string): string {
  return `r-${token}@${domain}`
}

/** The bare, lower-case address from "Name <a@b.c>" or "a@b.c". */
export function emailAddressOf(value: unknown): string {
  const text = String(value ?? '').trim()
  const angle = text.match(/<([^<>\s]+@[^<>\s]+)>/)
  return (angle ? angle[1] : text).trim().toLowerCase()
}

/** The token from a reply address on our domain, or null. */
export function replyTokenFrom(address: unknown, domain: string): string | null {
  const match = emailAddressOf(address).match(/^r-([a-z0-9]{20})@(.+)$/)
  return match && match[2] === domain.toLowerCase() ? match[1] : null
}

const QUOTE_STARTS = [
  /^On .*wrote:\s*$/i, // Gmail, Apple Mail
  /^On .*(?:\d{4}|[ap]m),?\s*$/i, // the same line wrapped before "wrote:"
  /^-{2,}\s*Original Message\s*-{2,}/i, // Outlook
  /^_{10,}\s*$/, // Outlook on the web
  /^From:\s.*(?:TryKai|trykai\.sg)/i,
  /^Sent from my /i,
  /^-- ?$/, // signature
]

/** The new text of an email reply, without the quoted email below it. */
export function stripQuotedReply(text: string): string {
  const kept: string[] = []
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (line.trimStart().startsWith('>')) break
    if (QUOTE_STARTS.some((pattern) => pattern.test(line.trim()))) break
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Plain text from simple email HTML, used only when an email has no text part. */
export function htmlToText(html: string): string {
  return String(html ?? '')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<blockquote[\s\S]*$/i, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const raw = atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return bytes
}

function bytesToBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

/** Resend webhooks are signed the Svix way: HMAC-SHA256 of "id.timestamp.body". */
export async function verifyWebhookSignature(options: {
  secret: string
  id: string | null
  timestamp: string | null
  signature: string | null
  body: string
  now?: number
}): Promise<boolean> {
  const { id, timestamp, signature } = options
  if (!options.secret || !id || !timestamp || !signature) return false
  const seconds = Number(timestamp)
  const now = Math.floor((options.now ?? Date.now()) / 1000)
  if (!Number.isFinite(seconds) || Math.abs(now - seconds) > 5 * 60) return false
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      base64ToBytes(options.secret.replace(/^whsec_/, '')),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${options.body}`))
    const expected = bytesToBase64(mac)
    return signature
      .split(' ')
      .map((part) => part.split(',')[1])
      .some((candidate) => candidate === expected)
  } catch {
    return false
  }
}

export type InboundEnv = {
  replyDomain: string
  resendKey: string | undefined
  siteUrl: string
  telegramToken?: string
  pushSender?: PushSender
  fetchImpl?: FetchLike
}

type TokenRow = { kind: 'booking' | 'inquiry'; thread_id: string; user_id: string }

/**
 * Handles one email.received event. Returns what happened (for logs); never
 * throws for a bad email, so Resend doesn't keep retrying it.
 */
export async function handleInboundEmail(options: {
  admin: AdminLike
  event: Record<string, unknown>
  env: InboundEnv
}): Promise<string> {
  const { admin, event, env } = options
  if (event?.type !== 'email.received') return 'ignored'
  const data = (event.data ?? {}) as { email_id?: string; from?: string; to?: unknown[] }
  const emailId = typeof data.email_id === 'string' ? data.email_id : ''
  if (!emailId) return 'no_email_id'
  const token = (Array.isArray(data.to) ? data.to : [])
    .map((address) => replyTokenFrom(address, env.replyDomain))
    .find(Boolean)
  if (!token) return 'no_token'

  const { error: dupError } = await admin.from('message_inbound_emails').insert({ email_id: emailId })
  if (dupError) return 'duplicate'

  const finish = async (outcome: string) => {
    await admin.from('message_inbound_emails').update({ outcome }).eq('email_id', emailId)
    return outcome
  }

  const { data: tokenRow } = await admin
    .from('message_reply_tokens')
    .select('kind, thread_id, user_id')
    .eq('token', token)
    .maybeSingle()
  const row = tokenRow as TokenRow | null
  if (!row) return await finish('unknown_token')

  const { data: person } = await admin.from('users').select('email').eq('id', row.user_id).maybeSingle()
  const expected = emailAddressOf((person as { email?: string } | null)?.email)
  if (!expected || emailAddressOf(data.from) !== expected) return await finish('wrong_sender')

  const fetchImpl = env.fetchImpl ?? fetch
  let text = ''
  try {
    const response = await fetchImpl(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
      headers: { Authorization: `Bearer ${env.resendKey ?? ''}` },
    })
    if (!response.ok) return await finish('fetch_failed')
    const email = (await response.json()) as { text?: string | null; html?: string | null }
    text = email.text ?? htmlToText(email.html ?? '')
  } catch {
    return await finish('fetch_failed')
  }

  const body = stripQuotedReply(text).slice(0, MESSAGE_MAX_LENGTH)
  if (!body) return await finish('empty')

  // A reply to a question email after the guest booked goes to the booking (00073).
  let kind = row.kind
  let threadId = row.thread_id
  if (kind === 'inquiry') {
    const { data: joined } = await admin.rpc('question_booking_for', {
      p_inquiry_id: threadId,
      p_listing_id: null,
      p_user_id: row.user_id,
    })
    if (typeof joined === 'string' && joined) {
      kind = 'booking'
      threadId = joined
    }
  }
  if (kind === 'inquiry' && sharesContact(body)) return await finish('contact_blocked')

  const { data: sent, error } =
    kind === 'inquiry'
      ? await admin.rpc('send_inquiry_message', {
          p_inquiry_id: threadId,
          p_listing_id: null,
          p_sender_id: row.user_id,
          p_body: body,
          p_image_path: null,
        })
      : await admin.rpc('send_booking_message', {
          p_booking_id: threadId,
          p_sender_id: row.user_id,
          p_body: body,
          p_image_path: null,
        })
  const result = (sent ?? {}) as { ok?: boolean; error?: string }
  if (error || !result.ok) return await finish(`refused:${error ? 'db' : (result.error ?? 'unknown')}`)

  const context =
    kind === 'inquiry' ? await loadInquiryContext(admin, threadId) : await loadThreadContext(admin, threadId)
  if (context) {
    await notifyThread({
      admin,
      context,
      senderId: row.user_id,
      senderName: await loadDisplayName(admin, row.user_id),
      body,
      siteUrl: env.siteUrl,
      resendKey: env.resendKey,
      telegramToken: env.telegramToken,
      fetchImpl: env.fetchImpl,
      pushSender: env.pushSender,
      replyDomain: env.replyDomain,
    })
  }
  return await finish('posted')
}

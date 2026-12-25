import {
  BRING_A_FRIEND_FEE_WAIVER,
  calculateGuestCharge,
  discountedLessonCents,
  groupDiscountRate,
  paynowDiscountRate,
} from './booking.ts'
import {
  groupSizeRange,
  type InterestSummary,
  interestTallies,
} from './interest.ts'

export const GUEST_REPLY_TO = 'hello@trykai.sg'
// Send from the inbox people can actually reply to. Several emails say
// "Reply to this email", and hosts reply to booking emails too.
const RESEND_FROM = `TryKai <${GUEST_REPLY_TO}>`
const DEFAULT_SITE_URL = 'https://trykai.sg'

/**
 * Brand colours from DESIGN.md section 2, inlined because email clients drop
 * <style> blocks and CSS variables. Coral is for the wordmark dot only; it is
 * never text or a button (3.1:1 on white).
 */
export const EMAIL_COLORS = {
  navy: '#16264B',
  cream: '#F4F1EA',
  surface: '#FBFAF6',
  white: '#FFFFFF',
  coral: '#D97756',
  coralSoft: '#F6E3D9',
  muted: '#4E586C',
  border: '#E4DED2',
} as const

/**
 * Always the production asset. Staging sits behind Vercel login, so an image
 * served from it would show as broken in every inbox.
 */
export const EMAIL_LOGO_URL = `${DEFAULT_SITE_URL}/trykai.png`
export const EMAIL_SOCIAL_ICON_URLS = {
  instagram: `${DEFAULT_SITE_URL}/email/instagram.png`,
  tiktok: `${DEFAULT_SITE_URL}/email/tiktok.png`,
} as const

/**
 * Official TryKai accounts. Clean URLs, no tracking params.
 * Duplicated in src/lib/socials.js because Edge Functions cannot import src/.
 * socials.test.js keeps the two copies in lockstep.
 */
export const TRYKAI_SOCIALS = {
  instagram: 'https://www.instagram.com/trykai.sg/',
  tiktok: 'https://www.tiktok.com/@trykai.sg',
} as const

const FONT_STACK = "Manrope,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
const DISPLAY_STACK = "'Bricolage Grotesque',Manrope,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
const LINK_STYLE = `color:${EMAIL_COLORS.navy};font-weight:600;`
const QUIET_LINK_STYLE = `color:${EMAIL_COLORS.muted};`

export function formatCents(cents: number): string {
  const dollars = Number(cents) / 100
  if (!Number.isFinite(dollars)) return '$0'
  const formatted = new Intl.NumberFormat('en-SG', {
    minimumFractionDigits: dollars % 1 === 0 ? 0 : 2,
    maximumFractionDigits: dollars % 1 === 0 ? 0 : 2,
  }).format(dollars)
  return `$${formatted}`
}

/** First 8 characters of the booking id, uppercase. */
export function bookingReference(bookingId: string | null | undefined): string {
  return String(bookingId ?? '').slice(0, 8).toUpperCase()
}

/**
 * Same wording as the app (src/lib/duration.js): always hours, 90 is "1.5 hr",
 * 45 is "0.75 hr", 80 is "1.33 hr". Never a minute count.
 */
export function formatDuration(mins: number | null | undefined): string {
  const total = Number(mins)
  if (!Number.isFinite(total) || total < 1) return ''
  const hours = Math.round((total / 60) * 100) / 100
  return `${hours} hr`
}

export function emailSiteUrl(value?: string | null): string {
  const raw = String(value ?? DEFAULT_SITE_URL).trim().replace(/\/$/, '')
  return raw || DEFAULT_SITE_URL
}

export function guestCountLabel(count: number): string {
  const n = Math.max(1, Number(count) || 1)
  return n === 1 ? '1 guest' : `${n} guests`
}

export function formatSessionDay(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-SG', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Singapore',
  })
}

export function formatSessionTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('en-SG', {
    timeStyle: 'short',
    timeZone: 'Asia/Singapore',
  })
}

/** YYYY-MM-DD in Asia/Singapore, for same-day comparison. */
export function singaporeDateKey(iso: string | Date | number): string {
  const date = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
}

/** Same Singapore calendar date as the send time is Today; anything else is Tomorrow. */
export function reminderWhen(
  startsAt: string,
  sentAt: string | Date | number = Date.now(),
): 'Today' | 'Tomorrow' {
  const startKey = singaporeDateKey(startsAt)
  const sentKey = singaporeDateKey(sentAt)
  if (!startKey || !sentKey) return 'Tomorrow'
  return startKey === sentKey ? 'Today' : 'Tomorrow'
}

/** Weekday plus the usual Singapore medium date and short time: "Sun 25 Oct 2026, 12:00 pm". */
export function formatReminderSessionDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const weekday = date.toLocaleDateString('en-SG', {
    weekday: 'short',
    timeZone: 'Asia/Singapore',
  })
  const rest = formatSessionDate(iso)
  return rest ? `${weekday} ${rest}` : ''
}

export function bookingConfirmedGuestSubject(listingTitle: string): string {
  return `🎉 You're in! ${listingTitle}`
}

export function googleCalendarUrl(options: {
  title: string
  startsAt: string
  durationMins?: number | null
  address?: string | null
}): string {
  const start = new Date(options.startsAt)
  if (Number.isNaN(start.getTime())) return ''
  const mins = Number(options.durationMins)
  const duration = Number.isFinite(mins) && mins > 0 ? mins : 60
  const end = new Date(start.getTime() + duration * 60 * 1000)
  const stamp = (value: Date) =>
    value.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: options.title || 'TryKai session',
  })
  if (options.address) params.set('location', options.address)
  const dates = `${stamp(start)}/${stamp(end)}`
  return `https://calendar.google.com/calendar/render?${params.toString()}&dates=${dates}`
}

export function refundTimingCopy(paymentRail?: string | null): string {
  if (paymentRail === 'paynow') {
    return 'PayNow refunds are usually faster than card refunds.'
  }
  return 'Card refunds usually take 5 to 10 business days to appear.'
}

export function bookingCancelledGuestSubject(options: {
  cancelledBy: 'guest' | 'host'
  listingTitle: string
  refundAmountCents: number
  hostName?: string | null
}): string {
  if (options.cancelledBy === 'host') {
    return `${options.hostName || 'Your host'} had to cancel ${options.listingTitle}`
  }
  if (options.refundAmountCents > 0) {
    return `Your ${formatCents(options.refundAmountCents)} refund is on its way`
  }
  return `Your booking is cancelled: ${options.listingTitle}`
}

export function refundMethodNoun(paymentRail?: string | null): string {
  return paymentRail === 'paynow' ? 'PayNow' : 'card'
}

export function hostRefundedGuestsLine(guestCount: number): string {
  const n = Math.max(1, Number(guestCount) || 1)
  if (n === 1) return 'Your guest has been refunded in full.'
  if (n === 2) return 'Both guests have been refunded in full.'
  return `All ${n} guests have been refunded in full.`
}

function emailGreeting(name?: string | null): string {
  const who = (name || '').trim()
  return who ? `Hi ${escapeHtml(who)},` : 'Hi,'
}

function emailSignOff(kind: 'see-you' | 'take-care'): string {
  const line = kind === 'see-you' ? 'See you there,' : 'Take care,'
  return `<p style="margin:24px 0 0;">${line}<br>The TryKai team</p>`
}

function primaryButton(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 8px;">
      <tr><td style="background:${EMAIL_COLORS.navy};border-radius:12px;">
        <a href="${href}" style="display:inline-block;padding:14px 24px;color:${EMAIL_COLORS.white};text-decoration:none;font-weight:700;font-size:16px;line-height:20px;">${escapeHtml(label)}</a>
      </td></tr>
    </table>`
}

/**
 * What a phone shows before anyone opens the email: sender, subject, preview.
 * Phones cut the subject at about 35 characters, so the person or the news
 * comes first and the class name last. The preview finishes the thought and
 * never repeats the subject. Only things we know: no feelings we invent for a
 * host or guest, no pressure that isn't real.
 */
export type EmailHero = {
  title: string
  line?: string
  /** The listing's first photo. Skipped unless it is an https address. */
  photoUrl?: string | null
  photoAlt?: string
}

function heroRow(hero: EmailHero): string {
  const photo = typeof hero.photoUrl === 'string' && hero.photoUrl.startsWith('https://') ? hero.photoUrl : ''
  return `<tr>
            <td style="background:${EMAIL_COLORS.coralSoft};border-radius:16px 16px 0 0;padding:32px 24px 28px;">
              <h1 style="margin:0;font-family:${DISPLAY_STACK};font-size:34px;line-height:38px;font-weight:800;letter-spacing:-0.02em;color:${EMAIL_COLORS.navy};">${escapeHtml(hero.title)}</h1>
              ${hero.line ? `<p style="margin:12px 0 0;font-size:17px;line-height:1.45;color:${EMAIL_COLORS.navy};">${escapeHtml(hero.line)}</p>` : ''}
            </td>
          </tr>
          ${photo ? `<tr><td style="background:${EMAIL_COLORS.coralSoft};line-height:0;font-size:0;"><img src="${escapeHtml(photo)}" width="560" alt="${escapeHtml(hero.photoAlt || '')}" style="display:block;width:100%;height:260px;object-fit:cover;border:0;"></td></tr>` : ''}`
}

/** "Mei", "Mei and Jun", "Mei, Jun and 2 more". */
export function shortNameList(names: Array<string | null | undefined>): string {
  const clean = names.map((name) => String(name || '').trim()).filter(Boolean)
  if (clean.length <= 1) return clean[0] ?? ''
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`
  if (clean.length === 3) return `${clean[0]}, ${clean[1]} and ${clean[2]}`
  return `${clean[0]}, ${clean[1]} and ${clean.length - 2} more`
}

/** The whole display name: many hosts are businesses ("Bits & Beads"). */
function nameOr(name: string | null | undefined, fallback: string): string {
  return (name || '').trim() || fallback
}

function dayAndTime(startsAt: string): string {
  return [formatSessionDay(startsAt), formatSessionTime(startsAt)].filter(Boolean).join(', ')
}

/** Label and value rows. Values arrive already escaped. */
function detailRows(rows: Array<[string, string] | null | false | undefined>): string {
  const cells = rows
    .filter((row): row is [string, string] => Boolean(row && row[1]))
    .map(
      ([label, value]) => `<tr>
          <td style="padding:6px 16px 6px 0;vertical-align:top;white-space:nowrap;font-size:14px;color:${EMAIL_COLORS.muted};">${escapeHtml(label)}</td>
          <td style="padding:6px 0;vertical-align:top;font-size:15px;color:${EMAIL_COLORS.navy};">${value}</td>
        </tr>`,
    )
    .join('\n')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">
        ${cells}
      </table>`
}

function emailHeading(text: string): string {
  return `<h1 style="margin:0 0 8px;font-family:${DISPLAY_STACK};font-size:24px;line-height:30px;font-weight:700;letter-spacing:-0.02em;color:${EMAIL_COLORS.navy};">${escapeHtml(text)}</h1>`
}

function quoteBlock(text: string): string {
  return `<p style="margin:0 0 16px;padding:12px 16px;background:${EMAIL_COLORS.cream};border-radius:12px;white-space:pre-wrap;">${escapeHtml(text)}</p>`
}

function whatsProvidedCopy(items?: string[] | null): string {
  if (!Array.isArray(items)) return ''
  const clean = items.map((item) => String(item).trim()).filter((item) => item && item !== 'None')
  return clean.join(', ')
}

/**
 * Public surfaces show `display_name`. `firstName(full_name)` is only the
 * fallback while a row has no display name yet.
 */
export function publicDisplayName(user: {
  display_name?: string | null
  full_name?: string | null
} | null | undefined): string {
  if (!user || typeof user !== 'object') return ''
  const display = typeof user.display_name === 'string' ? user.display_name.trim() : ''
  if (display) return display
  if (typeof user.full_name !== 'string') return ''
  return user.full_name.trim().split(/\s+/).filter(Boolean)[0] ?? ''
}

export function formatPaymentMethod(options: {
  paymentRail?: string | null
  cardBrand?: string | null
  cardLast4?: string | null
}): string {
  if (options.paymentRail === 'paynow') return 'PayNow'
  const brand = formatCardBrand(options.cardBrand)
  const last4 = String(options.cardLast4 ?? '').replace(/\D/g, '').slice(-4)
  if (brand && last4) return `${brand} ending in ${last4}`
  if (last4) return `Card ending in ${last4}`
  return 'Card'
}

export function cardDetailsFromCharge(charge: unknown): {
  brand: string | null
  last4: string | null
} {
  if (!charge || typeof charge !== 'object') return { brand: null, last4: null }
  const details = (charge as { payment_method_details?: { card?: { brand?: unknown; last4?: unknown } } })
    .payment_method_details?.card
  const brand = typeof details?.brand === 'string' ? details.brand : null
  const last4 = typeof details?.last4 === 'string' ? details.last4 : null
  return { brand, last4 }
}

export function paymentMethodFromIntent(
  paymentRail: string | null | undefined,
  paymentIntent: { latest_charge?: unknown } | null | undefined,
): string {
  const charge =
    paymentIntent && typeof paymentIntent.latest_charge === 'object'
      ? paymentIntent.latest_charge
      : null
  const card = cardDetailsFromCharge(charge)
  return formatPaymentMethod({
    paymentRail: paymentRail === 'paynow' ? 'paynow' : 'card',
    cardBrand: card.brand,
    cardLast4: card.last4,
  })
}

export async function resolvePaymentMethod(options: {
  paymentRail?: string | null
  retrieveIntent?: () => Promise<{ latest_charge?: unknown } | null | undefined>
}): Promise<string> {
  if (options.paymentRail === 'paynow') {
    return formatPaymentMethod({ paymentRail: 'paynow' })
  }
  if (!options.retrieveIntent) {
    return formatPaymentMethod({ paymentRail: 'card' })
  }
  try {
    const intent = await options.retrieveIntent()
    return paymentMethodFromIntent(options.paymentRail, intent)
  } catch {
    return formatPaymentMethod({ paymentRail: 'card' })
  }
}

export function refundDeadlineLines(sessionStartsAt: string): string[] {
  const start = new Date(sessionStartsAt)
  if (Number.isNaN(start.getTime())) return []
  return [
    `Refund minus the booking fee if you cancel before ${formatSessionDate(shiftHours(start, -48))}`,
    `50% refund if you cancel before ${formatSessionDate(shiftHours(start, -24))}`,
    `25% refund if you cancel before ${formatSessionDate(shiftHours(start, -6))}`,
  ]
}

export type ReceiptRow = { label: string; amountCents: number | null }

/**
 * Guest-facing receipt. The advertised all-in card price is the unit price so
 * a booking fee never appears as its own row. Group discount (and, while the
 * bring-a-friend waiver is on, friends' seats having no booking fee; both
 * already inside the unit price) are noted;
 * PayNow saving is the only line with an amount taken off.
 *
 * `addsUp` is false when the rows would not sum to what the guest actually
 * paid (an older booking, a price edited after booking). The email then shows
 * only the total, never a breakdown that does not add up.
 */
export function receiptRows(options: {
  pricePerPersonCents: number
  guestsCount: number
  groupPricing?: boolean
  paymentRail?: string | null
  totalPaidCents: number
  addons?: Array<{ name: string; quantity: number; unitGuestCents: number }>
}): { rows: ReceiptRow[]; totalCents: number; addsUp: boolean } {
  const guestsCount = Math.max(1, Number(options.guestsCount) || 1)
  const groupPricing = options.groupPricing !== false
  const listLesson = options.pricePerPersonCents * guestsCount
  const discountedLesson = discountedLessonCents(
    options.pricePerPersonCents,
    guestsCount,
    groupPricing,
  )
  const cardListTotal = calculateGuestCharge(listLesson, 'card', guestsCount).totalAmount
  const cardDiscountedTotal = calculateGuestCharge(discountedLesson, 'card', guestsCount).totalAmount
  const perPerson = Math.round(cardDiscountedTotal / guestsCount)
  const rate = groupDiscountRate(guestsCount, groupPricing)
  const addons = (options.addons ?? []).filter((row) => row.quantity > 0)

  const rows: ReceiptRow[] = [
    {
      label: `${formatCents(perPerson)} per person × ${guestCountLabel(guestsCount)}`,
      amountCents: cardDiscountedTotal,
    },
  ]
  if (rate > 0 && cardListTotal > cardDiscountedTotal) {
    rows.push({ label: `Group discount (${Math.round(rate * 100)}%)`, amountCents: null })
  }
  if (guestsCount > 1 && BRING_A_FRIEND_FEE_WAIVER) {
    rows.push({
      label: 'Bring-a-friend saving',
      amountCents: null,
    })
  }
  for (const addon of addons) {
    rows.push({
      label: `${addon.name} × ${addon.quantity}`,
      amountCents: addon.unitGuestCents * addon.quantity,
    })
  }
  const addonsGuestCents = addons.reduce(
    (sum, addon) => sum + addon.unitGuestCents * addon.quantity,
    0,
  )
  const cardTotal = cardDiscountedTotal + addonsGuestCents
  let expectedTotal = cardTotal
  if (options.paymentRail === 'paynow') {
    expectedTotal = Math.round(cardTotal * (1 - paynowDiscountRate(cardTotal)))
    const saving = cardTotal - expectedTotal
    if (saving > 0) {
      const percent = Math.round(paynowDiscountRate(cardTotal) * 100)
      rows.push({ label: `PayNow saving (${percent}%)`, amountCents: -saving })
    }
  }
  return {
    rows,
    totalCents: options.totalPaidCents,
    addsUp: expectedTotal === options.totalPaidCents,
  }
}

/** Plain-text form of the receipt, one line per row. */
export function receiptPriceLines(options: {
  pricePerPersonCents: number
  guestsCount: number
  groupPricing?: boolean
  paymentRail?: string | null
  totalPaidCents: number
  addons?: Array<{ name: string; quantity: number; unitGuestCents: number }>
}): string[] {
  const { rows, totalCents } = receiptRows(options)
  const lines = rows.map((row) =>
    row.amountCents !== null && row.amountCents < 0
      ? `${row.label} ${formatCents(-row.amountCents)}`
      : row.label,
  )
  lines.push(`Total paid ${formatCents(totalCents)}`)
  return lines
}

function receiptAmount(cents: number): string {
  return cents < 0 ? `−${escapeHtml(formatCents(-cents))}` : escapeHtml(formatCents(cents))
}

function receiptBlock(receipt: { rows: ReceiptRow[]; totalCents: number; addsUp: boolean }, paymentMethod: string): string {
  const lineRows = receipt.addsUp
    ? receipt.rows
        .map(
          (row) => `<tr>
              <td style="padding:6px 0;font-size:15px;color:${EMAIL_COLORS.navy};">${escapeHtml(row.label)}</td>
              <td align="right" style="padding:6px 0;font-size:15px;color:${EMAIL_COLORS.navy};white-space:nowrap;">${row.amountCents === null ? '<span style="color:' + EMAIL_COLORS.muted + ';">Included</span>' : receiptAmount(row.amountCents)}</td>
            </tr>`,
        )
        .join('\n')
    : ''
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 16px;background:${EMAIL_COLORS.surface};border:1px solid ${EMAIL_COLORS.border};border-radius:16px;">
        <tr><td style="padding:16px 20px;">
          <p style="margin:0 0 8px;font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${EMAIL_COLORS.muted};">Receipt</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            ${lineRows}
            <tr>
              <td style="padding:10px 0 4px;border-top:1px solid ${EMAIL_COLORS.border};font-size:16px;font-weight:700;color:${EMAIL_COLORS.navy};">Total paid</td>
              <td align="right" style="padding:10px 0 4px;border-top:1px solid ${EMAIL_COLORS.border};font-size:16px;font-weight:700;color:${EMAIL_COLORS.navy};white-space:nowrap;">${escapeHtml(formatCents(receipt.totalCents))}</td>
            </tr>
            <tr>
              <td colspan="2" style="padding:4px 0 0;font-size:13px;color:${EMAIL_COLORS.muted};">Paid with ${escapeHtml(paymentMethod)}</td>
            </tr>
          </table>
        </td></tr>
      </table>`
}

export async function sendResendEmail(options: {
  apiKey: string | undefined
  to: string | null | undefined
  subject: string
  html: string
  replyTo?: string
}): Promise<void> {
  if (!options.apiKey) {
    console.error('sendResendEmail: RESEND_API_KEY is missing; email not sent', {
      to: options.to,
      subject: options.subject,
    })
    return
  }
  if (!options.to) return

  try {
    const body: Record<string, unknown> = {
      from: RESEND_FROM,
      to: options.to,
      subject: options.subject,
      html: options.html,
    }
    if (options.replyTo) body.reply_to = options.replyTo

    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  } catch (err) {
    console.error('sendResendEmail: Resend request failed', err)
  }
}

export function bookingConfirmedGuestHtml(options: {
  bookingReference: string
  listingTitle: string
  hostName: string
  guestName?: string | null
  sessionDate: string
  duration?: string
  fullAddress?: string
  arrivalInstructions?: string | null
  /** Which of several locations (00059). Empty for a one-location listing. */
  locationName?: string
  /** The listing runs at several places with a team: say a team member may teach. */
  runsWithTeam?: boolean
  guestsCount: number
  pricePerPersonCents: number
  groupPricing?: boolean
  paymentRail?: string | null
  totalPaidCents: number
  paymentMethod: string
  sessionStartsAt: string
  durationMins?: number | null
  whatsProvided?: string[] | null
  whatToBring?: string[] | null
  bookingId: string
  photoUrl?: string | null
  siteUrl?: string
  addons?: Array<{ name: string; quantity: number; unitGuestCents: number }>
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const hostName = escapeHtml(options.hostName || 'your host')
  const provided = whatsProvidedCopy(options.whatsProvided)
  const bring = whatsProvidedCopy(options.whatToBring)
  const duration = options.duration ? escapeHtml(options.duration) : ''
  const address = options.fullAddress ? escapeHtml(options.fullAddress) : ''
  const location = options.locationName ? escapeHtml(options.locationName) : ''
  const calendar = googleCalendarUrl({
    title: options.listingTitle,
    startsAt: options.sessionStartsAt,
    durationMins: options.durationMins,
    address: options.fullAddress,
  })

  const receipt = receiptRows({
    pricePerPersonCents: options.pricePerPersonCents,
    guestsCount: options.guestsCount,
    groupPricing: options.groupPricing,
    paymentRail: options.paymentRail,
    totalPaidCents: options.totalPaidCents,
    addons: options.addons,
  })

  const guestName = (options.guestName || '').trim()
  const when = dayAndTime(options.sessionStartsAt)
  const bookingHref = `${siteUrl}/bookings/${encodeURIComponent(options.bookingId)}`

  return wrapEmail(
    `
    <p style="margin:0 0 20px;">Something to look forward to. Here's all you need for the day.</p>
    ${detailRows([
      ['When', escapeHtml(options.sessionDate)],
      ['How long', duration],
      ['Location', location],
      ['Address', address],
      ['How to find it', options.arrivalInstructions ? escapeHtml(options.arrivalInstructions) : ''],
      ['Guests', guestCountLabel(options.guestsCount)],
      ["What's provided", provided ? escapeHtml(provided) : ''],
      ['What to bring', bring ? escapeHtml(bring) : ''],
    ])}
    ${options.runsWithTeam ? `<p style="margin:0 0 16px;font-size:14px;color:${EMAIL_COLORS.muted};">${hostName} runs this with a team, so your teacher may be a team member.</p>` : ''}
    ${primaryButton(bookingHref, 'See my booking')}
    ${calendar ? `<p style="margin:8px 0 24px;"><a href="${escapeHtml(calendar)}" style="${LINK_STYLE}">Add to Google Calendar</a></p>` : ''}
    <p style="margin:0 0 24px;">Anything on your mind before the day? Reply to this email and one of us will help.</p>
    ${receiptBlock(receipt, options.paymentMethod)}
    <p style="margin:0 0 8px;font-size:13px;color:${EMAIL_COLORS.muted};">Booking reference ${escapeHtml(options.bookingReference)}${options.paymentRail === 'paynow' ? '. Your bank will show this payment as Stripe Payments Singapore.' : ''}</p>
    <p style="margin:0;font-size:13px;color:${EMAIL_COLORS.muted};">Need to change plans? <a href="${bookingHref}" style="${QUIET_LINK_STYLE}">Move or cancel your booking</a> · <a href="${siteUrl}/cancellation-policy" style="${QUIET_LINK_STYLE}">Cancellation policy</a></p>
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `${[when, `with ${options.hostName || 'your host'}`].filter(Boolean).join(' ')}. Where to go and what to know is inside.`,
    {
      title: guestName ? `You're in, ${guestName}!` : "You're in!",
      line: `${options.listingTitle} with ${options.hostName || 'your host'}`,
      photoUrl: options.photoUrl,
      photoAlt: options.listingTitle,
    },
  )
}

export function addonPrepareLine(
  addons?: Array<{ name: string; quantity: number }>,
): string {
  const lines = (addons ?? []).filter((row) => row.quantity > 0 && row.name)
  if (!lines.length) return ''
  return `Add-ons to prepare: ${lines.map((row) => `${row.name} × ${row.quantity}`).join(', ')}.`
}

export function hostBookingUrgencyPrefix(
  startsAt: string,
  bookedAt: string | Date | number = Date.now(),
): string {
  const start = new Date(startsAt).getTime()
  const booked = new Date(bookedAt).getTime()
  if (Number.isNaN(start) || Number.isNaN(booked)) return ''
  if (start < booked || start - booked > 24 * 60 * 60 * 1000) return ''
  const startKey = singaporeDateKey(startsAt)
  const bookedKey = singaporeDateKey(booked)
  if (!startKey || !bookedKey) return ''
  if (startKey === bookedKey) return 'Today:'
  return 'Tomorrow:'
}

export function bookingConfirmedHostSubject(
  guestName: string,
  listingTitle: string,
  startsAt: string,
  bookedAt: string | Date | number = Date.now(),
): string {
  const prefix = hostBookingUrgencyPrefix(startsAt, bookedAt) || '🎉'
  return `${prefix} ${nameOr(guestName, 'Someone')} booked ${listingTitle}!`
}

export function bookingConfirmedHostHtml(options: {
  bookingReference: string
  hostName?: string | null
  guestName: string
  listingTitle: string
  sessionDate: string
  /** Which of several locations (00059). Empty for a one-location listing. */
  locationName?: string
  guestsCount: number
  hostPayoutCents: number
  siteUrl?: string
  hostId?: string | null
  addons?: Array<{ name: string; quantity: number }>
  addonNote?: string | null
  guestFirstName?: string | null
  sessionStartsAt?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const prepare = addonPrepareLine(options.addons)
  const note = typeof options.addonNote === 'string' ? options.addonNote.trim() : ''
  const noteFrom = (options.guestFirstName || options.guestName || 'a guest').trim().split(/\s+/)[0] || 'a guest'
  const hostingHref = options.hostId
    ? `${siteUrl}/u/${encodeURIComponent(options.hostId)}?tab=hosting`
    : `${siteUrl}/hosting`
  const guest = nameOr(options.guestName, 'Someone')
  const hostName = (options.hostName || '').trim()
  const people = Math.max(1, Number(options.guestsCount) || 1)
  return wrapEmail(
    `
    ${options.hostPayoutCents > 0 ? `<p style="margin:0 0 4px;font-size:14px;color:${EMAIL_COLORS.muted};">You'll receive</p>
    <p style="margin:0 0 20px;font-family:${DISPLAY_STACK};font-size:32px;line-height:36px;font-weight:800;color:${EMAIL_COLORS.navy};">${escapeHtml(formatCents(options.hostPayoutCents))}</p>` : `<p style="margin:0 0 20px;">${hostPayoutLine(options.hostPayoutCents)}</p>`}
    ${detailRows([
      ['Class', escapeHtml(options.listingTitle)],
      ['When', escapeHtml(options.sessionDate)],
      ['Location', options.locationName ? escapeHtml(options.locationName) : ''],
      ['Who', `${escapeHtml(options.guestName)}, ${guestCountLabel(options.guestsCount)}`],
      ['Booking reference', escapeHtml(options.bookingReference)],
    ])}
    ${prepare ? `<p style="margin:0 0 16px;">${escapeHtml(prepare)}</p>` : ''}
    ${note ? `<p style="margin:0 0 8px;">Note from ${escapeHtml(noteFrom)}:</p>${quoteBlock(note)}` : ''}
    ${primaryButton(hostingHref, 'See the booking')}
    <p style="margin:16px 0 0;">Thank you for sharing what you're good at.</p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `${dayAndTime(options.sessionStartsAt || '') || options.sessionDate}. ${guestCountLabel(options.guestsCount)}. ${hostPayoutLine(options.hostPayoutCents)}.`,
    {
      title: hostName ? `Congratulations, ${hostName}!` : 'Congratulations!',
      line: `${guest} just booked ${options.listingTitle}${people > 1 ? ` for ${people} people` : ''}.`,
    },
  )
}

export function guestSessionReminderSubject(
  listingTitle: string,
  startsAt: string,
  sentAt: string | Date | number = Date.now(),
): string {
  return reminderWhen(startsAt, sentAt) === 'Today'
    ? `🎉 It's today! ${listingTitle}`
    : `🎉 See you tomorrow! ${listingTitle}`
}

export function guestSessionReminderHtml(options: {
  guestName?: string | null
  listingTitle: string
  sessionDate: string
  startsAt?: string
  sentAt?: string | Date | number
  duration?: string
  fullAddress?: string
  arrivalInstructions?: string | null
  /** Which of several locations (00059). Empty for a one-location listing. */
  locationName?: string
  /** A team member may teach, so the guest is not told to look for the host. */
  runsWithTeam?: boolean
  whatsProvided?: string[] | null
  whatToBring?: string[] | null
  hostName: string
  bookingId: string
  photoUrl?: string | null
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const when = reminderWhen(options.startsAt || '', options.sentAt)
  const provided = whatsProvidedCopy(options.whatsProvided)
  const bring = whatsProvidedCopy(options.whatToBring)
  const duration = options.duration ? escapeHtml(options.duration) : ''
  const address = options.fullAddress ? escapeHtml(options.fullAddress) : ''
  const location = options.locationName ? escapeHtml(options.locationName) : ''
  const hostName = escapeHtml(options.hostName || 'your host')
  const arrive = options.runsWithTeam
    ? `Come a few minutes early and say hi to ${hostName}'s team when you get there.`
    : `Come a few minutes early and say hi to ${hostName} when you get there.`
  const guestName = (options.guestName || '').trim()
  const time = formatSessionTime(options.startsAt || '')
  return wrapEmail(
    `
    <p style="margin:0 0 20px;">${arrive}</p>
    ${detailRows([
      ['When', escapeHtml(options.sessionDate)],
      ['How long', duration],
      ['Location', location],
      ['Address', address],
      ['How to find it', options.arrivalInstructions ? escapeHtml(options.arrivalInstructions) : ''],
      ["Don't forget to bring", bring ? escapeHtml(bring) : ''],
      ["What's provided", provided ? escapeHtml(provided) : ''],
      ['Host', hostName],
    ])}
    ${primaryButton(`${siteUrl}/bookings/${encodeURIComponent(options.bookingId)}`, 'See my booking')}
    <p style="margin:16px 0 8px;">Plans changed? You can sort it out from your booking page.</p>
    <p style="margin:16px 0 0;">Have a great time!</p>
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `${time ? `Starts at ${time}. ` : ''}${bring ? `Bring: ${whatsProvidedCopy(options.whatToBring)}. ` : ''}Address and directions inside.`,
    {
      title: when === 'Today' ? `It's today${guestName ? `, ${guestName}` : ''}!` : `See you tomorrow${guestName ? `, ${guestName}` : ''}!`,
      line: `${options.listingTitle}${time ? `, ${time}` : ''}`,
      photoUrl: options.photoUrl,
      photoAlt: options.listingTitle,
    },
  )
}

export function hostSessionReminderSubject(
  listingTitle: string,
  totalGuests: number,
  startsAt: string,
  sentAt: string | Date | number = Date.now(),
): string {
  const when = reminderWhen(startsAt, sentAt).toLowerCase()
  const n = Math.max(1, Number(totalGuests) || 1)
  return `🙌 ${n === 1 ? '1 person is' : `${n} people are`} coming ${when}: ${listingTitle}`
}

export function hostSessionReminderHtml(options: {
  hostName?: string | null
  listingTitle: string
  sessionDate: string
  startsAt?: string
  sentAt?: string | Date | number
  guests: Array<{ name: string; guestsCount: number }>
  totalGuests: number
  /** Which of several locations (00059). Empty for a one-location listing. */
  locationName?: string
  siteUrl?: string
  addons?: Array<{ name: string; quantity: number }>
  notes?: Array<{ name: string; note: string }>
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const when = reminderWhen(options.startsAt || '', options.sentAt)
  const who = (options.guests ?? [])
    .map((guest) => {
      const name = escapeHtml(guest.name || 'A guest')
      return `${name} · ${escapeHtml(guestCountLabel(guest.guestsCount))}`
    })
    .join('<br>')
  const total = Math.max(0, Number(options.totalGuests) || 0)
  const totalLabel = `${total} ${total === 1 ? 'person' : 'people'}`
  const time = formatSessionTime(options.startsAt || '')
  const showTotal = (options.guests ?? []).length > 1
  const prepare = addonPrepareLine(options.addons)
  const notes = (options.notes ?? [])
    .filter((row) => row.note)
    .map((row) => `Note from ${escapeHtml(row.name)}: ${escapeHtml(row.note)}`)
    .join('<br>')
  return wrapEmail(
    `
    <p style="margin:0 0 20px;">${emailGreeting(options.hostName)} here's who to look out for.</p>
    ${detailRows([
      ["Who's coming", who],
      showTotal ? ['Total', escapeHtml(totalLabel)] : null,
      ['Day and time', escapeHtml(options.sessionDate)],
      options.locationName ? ['Location', escapeHtml(options.locationName)] : null,
      prepare ? ['Add-ons to prepare', escapeHtml(prepare.replace(/^Add-ons to prepare: /, '').replace(/\.$/, ''))] : null,
      notes ? ['Notes', notes] : null,
    ])}
    ${primaryButton(`${siteUrl}/hosting`, 'Open Hosting')}
    <p style="margin:16px 0 0;">Thank you for teaching this. Have fun with it!</p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `${time ? `Starts at ${time}. ` : ''}${shortNameList((options.guests ?? []).map((guest) => guest.name)) || totalLabel}.${prepare ? ` ${prepare}` : ''}`,
    {
      title: total === 1 ? `1 person is coming ${when.toLowerCase()}` : `${total} people are coming ${when.toLowerCase()}`,
      line: `${options.listingTitle}${time ? `, ${time}` : ''}`,
    },
  )
}

/**
 * Supabase Auth's "Confirm signup" email. Supabase sends this one itself, so the
 * HTML is pasted into the dashboard (Authentication, Emails, Confirm signup) on
 * staging and production instead of being sent from an Edge Function.
 * {{ .Token }}, {{ .ConfirmationURL }} and {{ .SiteURL }} are Supabase's Go
 * template variables. The copy in supabase/templates/confirm-signup.html is
 * generated from this (UPDATE_AUTH_TEMPLATES=1 npx vitest run email.test) and
 * a test fails if it drifts.
 */
export const CONFIRM_SIGNUP_SUBJECT = 'Your TryKai code: {{ .Token }}'

export function confirmSignupTemplateHtml(): string {
  const code = `<p style="margin:12px 0 16px;font-family:${DISPLAY_STACK};font-size:34px;line-height:40px;font-weight:700;letter-spacing:0.16em;color:${EMAIL_COLORS.navy};">{{ .Token }}</p>`
  return wrapEmail(
    `${emailHeading('Confirm your email')}
      <p style="margin:0;">Enter this code on TryKai to finish signing up:</p>
      ${code}
      <p style="margin:0;">Or tap the button instead.</p>
      ${primaryButton('{{ .ConfirmationURL }}', 'Confirm my email')}
      <p style="margin:16px 0 0;font-size:14px;line-height:1.5;color:${EMAIL_COLORS.muted};">The code works for an hour. Didn't sign up for TryKai? You can ignore this email.</p>`,
    '{{ .SiteURL }}',
    'Your code is {{ .Token }}',
  )
}

// ===========================================================================
// Listing review (00036): every new listing is checked before guests see it.
// ===========================================================================

export function listingSubmittedSubject(title: string, resubmitted: boolean): string {
  return `${resubmitted ? 'Listing updated for review' : 'New listing to review'}: ${title}`
}

/** To the TryKai team, the moment a host creates (or fixes) a listing. */
export function listingSubmittedOpsHtml(options: {
  siteUrl: string
  listingId: string
  title: string
  description: string | null
  category: string | null
  area: string | null
  priceCents: number | null
  photoCount: number
  whatToBring?: string[] | null
  hostName: string
  hostEmail: string
  verifiedName: string | null
  verificationMethod: string | null
  resubmitted: boolean
  /** Every active location, when the host turned on several (00059). Replaces Area. */
  locationNames?: string[]
}): string {
  const base = emailSiteUrl(options.siteUrl)
  const price = Number.isInteger(options.priceCents) && (options.priceCents as number) > 0
    ? `S${formatCents(options.priceCents as number)} per person`
    : 'No price'
  const who = options.verificationMethod === 'singpass' && options.verifiedName
    ? `${escapeHtml(options.hostName)} (Singpass: ${escapeHtml(options.verifiedName)})`
    : escapeHtml(options.hostName)
  const bring = whatsProvidedCopy(options.whatToBring)
  const places = (options.locationNames ?? []).filter(Boolean)
  const where: [string, string] = places.length > 1
    ? ['Locations', `${places.map(escapeHtml).join('<br>')}<br>Run at the same time with a team`]
    : ['Area', escapeHtml(options.area ?? '')]
  return wrapEmail(
    `${emailHeading(options.resubmitted ? 'A listing was updated for review' : 'A new listing needs a look')}
    <p style="margin:0 0 16px;">It stays hidden from guests until you approve it. The host can already add dates.</p>
    ${detailRows([
      ['Listing', `<strong>${escapeHtml(options.title)}</strong>`],
      ['Host', `${who}<br>${escapeHtml(options.hostEmail)}`],
      ['Category', escapeHtml(options.category ?? '')],
      where,
      ['Price', escapeHtml(price)],
      ['Photos', String(options.photoCount)],
      ['What to bring', bring ? escapeHtml(bring) : ''],
    ])}
    <p style="margin:0 0 4px;font-size:14px;color:${EMAIL_COLORS.muted};">Description</p>
    <p style="margin:0;white-space:pre-wrap;">${escapeHtml((options.description ?? '').slice(0, 1200))}</p>
    ${primaryButton(`${base}/admin/listings`, 'Review it')}`,
    base,
    `${options.title} by ${options.hostName}`,
  )
}

export function listingApprovedSubject(title: string): string {
  return `🎉 You're live! ${title}`
}

export function listingApprovedHtml(options: {
  siteUrl: string
  hostName?: string | null
  listingId: string
  title: string
}): string {
  const base = emailSiteUrl(options.siteUrl)
  return wrapEmail(
    `<p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">People looking for something to do can find <strong>${escapeHtml(options.title)}</strong> on TryKai now. Send the link to a friend or two.</p>
    ${primaryButton(`${base}/listings/${encodeURIComponent(options.listingId)}`, 'See your listing')}
    <p style="margin:16px 0 0;">Thank you for hosting with us.</p>
    ${emailSignOff('take-care')}`,
    base,
    'Guests can find your class now. Send the link to a friend to get things going.',
    { title: "You're live!", line: options.title },
  )
}

export function listingChangesSubject(title: string): string {
  return `Almost live: one change for ${title}`
}

export function listingChangesHtml(options: {
  siteUrl: string
  hostName?: string | null
  listingId: string
  title: string
  note: string
}): string {
  const base = emailSiteUrl(options.siteUrl)
  return wrapEmail(
    `${emailHeading('Almost there')}
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;"><strong>${escapeHtml(options.title)}</strong> is nearly ready. There's one thing to change first:</p>
    ${quoteBlock(options.note)}
    <p style="margin:0 0 16px;">Once you save your edit, it comes straight back to us.</p>
    ${primaryButton(`${base}/edit-listing/${encodeURIComponent(options.listingId)}`, 'Edit your listing')}
    ${emailSignOff('take-care')}`,
    base,
    options.note.slice(0, 120),
  )
}

/**
 * Review emails each have their own shape, so a second one never looks like
 * the first sent again: stars to tap (guest, after class), sentences to finish
 * (guest, last days), a thank-you letter (host, first class), a guest list
 * (host, after class), a date and names (host, last days), a sealed card
 * (the other side has reviewed) and a quote (the host replied).
 */
function starRow(href: (rating: number) => string): string {
  const cells = [1, 2, 3, 4, 5]
    .map(
      (n) => `<td align="center" style="padding:0 4px;"><a href="${escapeHtml(href(n))}" title="${n} star${n === 1 ? '' : 's'}" style="display:block;padding:8px 0;text-decoration:none;color:${EMAIL_COLORS.coral};font-size:38px;line-height:40px;">&#9734;<span style="display:block;font-size:13px;line-height:18px;color:${EMAIL_COLORS.muted};">${n}</span></a></td>`,
    )
    .join('')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;table-layout:fixed;"><tr>${cells}</tr></table>`
}

/** Someone's review, still hidden. The bars stand in for words nobody can read yet. */
function sealedReview(from: string, deadline: string): string {
  const bar = (width: string) =>
    `<div style="height:12px;width:${width};margin:0 0 10px;border-radius:6px;background:${EMAIL_COLORS.border};font-size:0;line-height:0;">&nbsp;</div>`
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;"><tr>
      <td style="padding:20px;background:${EMAIL_COLORS.cream};border:2px dashed ${EMAIL_COLORS.coral};border-radius:16px;">
        <p style="margin:0 0 16px;font-weight:700;">&#128274; From ${escapeHtml(from)}</p>
        ${bar('92%')}${bar('78%')}${bar('46%')}
        <p style="margin:16px 0 0;font-size:14px;color:${EMAIL_COLORS.muted};">Opens as soon as you post yours, or on ${escapeHtml(deadline)}.</p>
      </td>
    </tr></table>`
}

function closingDate(deadline: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;"><tr>
      <td style="padding:14px 20px;background:${EMAIL_COLORS.coralSoft};border-radius:12px;">
        <span style="display:block;font-size:13px;line-height:18px;color:${EMAIL_COLORS.navy};">Reviews close</span>
        <span style="display:block;font-family:${DISPLAY_STACK};font-size:24px;line-height:30px;font-weight:800;color:${EMAIL_COLORS.navy};">${escapeHtml(deadline)}</span>
      </td>
    </tr></table>`
}

function guestList(names: string[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;">${names
    .map(
      (name) =>
        `<tr><td style="padding:12px 0;border-bottom:1px solid ${EMAIL_COLORS.border};font-weight:700;">${escapeHtml(name)}</td></tr>`,
    )
    .join('')}</table>`
}

export function reviewNudgeHostSubject(guestName: string): string {
  return `👀 ${nameOr(guestName, 'A guest')} wrote about your class`
}

export function reviewNudgeHostHtml(options: {
  siteUrl: string
  hostName?: string | null
  hostId: string
  guestName: string
  listingTitle: string
  deadline: string
}): string {
  const base = emailSiteUrl(options.siteUrl)
  const guest = options.guestName.trim() || 'your guest'
  const hostingHref = `${base}/u/${encodeURIComponent(options.hostId)}?tab=hosting`
  return wrapEmail(
    `${emailHeading(`${guest} wrote about your class`)}
    <p style="margin:0 0 20px;">There's a review of ${escapeHtml(options.listingTitle)} waiting for you.</p>
    ${sealedReview(guest, options.deadline)}
    ${primaryButton(hostingHref, `Review ${guest} to open it`)}
    ${emailSignOff('take-care')}`,
    base,
    `Post a review of ${guest} and theirs opens right away.`,
  )
}

export function reviewNudgeGuestSubject(hostName: string): string {
  return `👀 ${nameOr(hostName, 'Your host')} wrote about you`
}

export function reviewNudgeGuestHtml(options: {
  siteUrl: string
  guestName?: string | null
  hostName: string
  bookingId: string
  deadline: string
}): string {
  const base = emailSiteUrl(options.siteUrl)
  const host = options.hostName.trim() || 'your host'
  return wrapEmail(
    `${emailHeading(`${host} wrote about you`)}
    <p style="margin:0 0 20px;">There's a note from your class waiting for you.</p>
    ${sealedReview(host, options.deadline)}
    ${primaryButton(`${base}/bookings/${encodeURIComponent(options.bookingId)}#review`, 'Post mine and open it')}
    ${emailSignOff('take-care')}`,
    base,
    'Post your review of the class and theirs opens right away.',
  )
}

export function reviewReplyGuestSubject(hostName: string): string {
  return `${nameOr(hostName, 'Your host')} wrote back to your review`
}

export function reviewReplyGuestHtml(options: {
  siteUrl: string
  guestName?: string | null
  hostName: string
  listingId: string
  listingTitle: string
  reply: string
}): string {
  const base = emailSiteUrl(options.siteUrl)
  const host = options.hostName.trim() || 'Your host'
  return wrapEmail(
    `<p style="margin:0 0 8px;font-family:${DISPLAY_STACK};font-size:56px;line-height:40px;font-weight:800;color:${EMAIL_COLORS.coral};">&ldquo;</p>
    <p style="margin:0 0 16px;font-size:20px;line-height:1.5;white-space:pre-wrap;">${escapeHtml(options.reply)}</p>
    <p style="margin:0 0 4px;font-weight:700;">${escapeHtml(host)}</p>
    <p style="margin:0 0 8px;font-size:14px;color:${EMAIL_COLORS.muted};">Replying to your review of ${escapeHtml(options.listingTitle)}</p>
    ${primaryButton(`${base}/listings/${encodeURIComponent(options.listingId)}#reviews`, 'See the reply')}
    ${emailSignOff('take-care')}`,
    base,
    options.reply.slice(0, 120),
  )
}

export function bookingMessageSubject(senderName: string): string {
  return `💬 ${senderName.trim() || 'Someone'} sent you a message`
}

/** A new booking message (00064). The text is the message itself, escaped. */
export function bookingMessageHtml(options: {
  siteUrl: string
  recipientName?: string | null
  senderName: string
  listingTitle: string
  startsAt?: string | null
  threadPath: string
  body: string
  beforeBooking?: boolean
  canReplyByEmail?: boolean
}): string {
  const base = emailSiteUrl(options.siteUrl)
  const who = options.senderName.trim() || 'Someone'
  const when = options.startsAt
    ? ` on ${escapeHtml(`${formatSessionDay(options.startsAt)}, ${formatSessionTime(options.startsAt)}`)}`
    : ''
  const about = options.beforeBooking ? 'a question about' : 'a message about'
  return wrapEmail(
    `${emailHeading(`New message from ${who}`)}
    <p style="margin:0 0 16px;">${emailGreeting(options.recipientName)}</p>
    <p style="margin:0 0 16px;">${escapeHtml(who)} sent you ${about} <strong>${escapeHtml(options.listingTitle)}</strong>${when}:</p>
    ${quoteBlock(options.body)}
    ${primaryButton(`${base}${options.threadPath}`, 'Reply on TryKai')}
    <p style="margin:8px 0 0;font-size:14px;line-height:20px;color:${EMAIL_COLORS.muted};">${
      options.canReplyByEmail
        ? `You can also reply to this email. Write above the quoted message; your reply goes to ${escapeHtml(who)} on TryKai.`
        : `Replying to this email reaches the TryKai team, not ${escapeHtml(who)}. Reply on TryKai so they see it.`
    }</p>
    ${emailSignOff('see-you')}`,
    base,
    options.body.slice(0, 120),
  )
}

export function reviewPrivateNoteOpsSubject(): string {
  return 'Private note on a review'
}

export function reviewPrivateNoteOpsHtml(options: {
  siteUrl: string
  bookingReference: string
  listingTitle: string
  authorName: string
  authorRole: string
  note: string
}): string {
  const base = emailSiteUrl(options.siteUrl)
  return wrapEmail(
    `${emailHeading('Private note on a review')}
    ${detailRows([
      ['Booking', escapeHtml(options.bookingReference)],
      ['Listing', escapeHtml(options.listingTitle)],
      ['From', `${escapeHtml(options.authorName)} (${escapeHtml(options.authorRole)})`],
    ])}
    <p style="margin:0 0 8px;font-size:14px;color:${EMAIL_COLORS.muted};">Note</p>
    <p style="margin:0;padding:12px 16px;background:${EMAIL_COLORS.cream};border-radius:12px;white-space:pre-wrap;">${escapeHtml(options.note)}</p>`,
    base,
  )
}

export const VERIFICATION_APPROVED_SUBJECT = "🎉 You're verified! Let's get you teaching"
export const VERIFICATION_REJECTED_SUBJECT = 'We need another look at your ID'

export function verificationApprovedHtml(options: { hostName?: string | null }): string {
  const name = (options.hostName || '').trim()
  const greeting = name ? `You're verified, ${name}!` : "You're verified!"
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">Tell us what you'd love to teach, add a few photos and pick your price. We'll look it over before it goes live, and help if anything needs a tweak.</p>
    ${primaryButton(`${DEFAULT_SITE_URL}/create-listing`, 'Create your first listing')}
    <p style="margin:16px 0 0;">Not sure where to start? Reply to this email and we'll work it out with you.</p>
    ${emailSignOff('take-care')}
    `,
    DEFAULT_SITE_URL,
    "Next up: your first listing. We'll look it over before it goes live.",
    { title: greeting, line: 'Welcome to TryKai. Now for the fun part.' },
  )
}

/**
 * The reason is the whole point of this email: "rejected" with no explanation
 * is not a state a host can act on. It is written by a reviewer, so escape it.
 */
export function verificationRejectedHtml(options: {
  hostName?: string | null
  reason: string
}): string {
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">We couldn't confirm your ID from what you sent.</p>
    <p style="margin:0 0 16px;"><strong>What we found:</strong> ${escapeHtml(options.reason)}</p>
    <p style="margin:0 0 16px;">You can submit new documents whenever you are ready.</p>
    ${primaryButton(`${DEFAULT_SITE_URL}/verify-identity`, 'Send it again')}
    <p style="margin:16px 0 0;">Stuck? Reply to this email and we'll help.</p>
    ${emailSignOff('take-care')}
    `,
    DEFAULT_SITE_URL,
    "Here's what to fix. Send it again whenever you're ready.",
  )
}

export function bookingCancelledGuestHtml(options: {
  bookingReference: string
  listingTitle: string
  sessionDate: string
  refundAmountCents: number
  cancelledBy: 'guest' | 'host'
  guestsCount: number
  paymentRail?: string | null
  paymentMethod: string
  guestName?: string | null
  hostName?: string | null
  listingId?: string | null
  listingCategory?: string | null
  hasOtherSessions?: boolean
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const hostName = options.hostName || 'your host'
  const listingPath = options.listingId ? `${siteUrl}/listings/${encodeURIComponent(options.listingId)}` : siteUrl
  const similarHref = options.listingCategory
    ? `${siteUrl}/?category=${encodeURIComponent(options.listingCategory)}`
    : siteUrl
  const method = refundMethodNoun(options.paymentRail)
  const timing = refundTimingCopy(options.paymentRail)
  const refund = formatCents(options.refundAmountCents)

  const body =
    options.cancelledBy === 'host'
      ? `<p style="margin:0 0 16px;">We're sorry. ${escapeHtml(hostName)} had to cancel your session on ${escapeHtml(options.sessionDate)}. That's disappointing when you've made plans.</p>
    <p style="margin:0 0 16px;">You'll get a full refund of ${escapeHtml(refund)}. ${escapeHtml(timing)} If you'd like a hand finding something else for that day, reply to this email.</p>`
      : options.refundAmountCents > 0
        ? `<p style="margin:0 0 16px;">Sorry you can't make it this time. We'd love to see you at another one.</p>
    <p style="margin:0 0 16px;">Your refund of ${escapeHtml(refund)} is on its way to your ${escapeHtml(method)}. The booking fee isn't refunded. ${escapeHtml(timing)}</p>`
        : `<p style="margin:0 0 16px;">Sorry you can't make it this time. We'd love to see you at another one.</p>
    <p style="margin:0 0 16px;">There's no refund for this cancellation.</p>`

  const cta =
    options.cancelledBy === 'host'
      ? options.hasOtherSessions
        ? primaryButton(listingPath, `See ${hostName}'s other sessions`)
        : primaryButton(similarHref, 'Find something similar')
      : primaryButton(listingPath, `Find another time with ${hostName}`)

  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    ${body}
    <p style="margin:0 0 8px;"><strong>Listing:</strong> ${escapeHtml(options.listingTitle)}</p>
    <p style="margin:0 0 16px;"><strong>Date and time:</strong> ${escapeHtml(options.sessionDate)}</p>
    <p style="margin:0 0 16px;"><strong>Booking reference:</strong> ${escapeHtml(options.bookingReference)}</p>
    <p style="margin:0 0 16px;"><strong>Guests:</strong> ${guestCountLabel(options.guestsCount)}</p>
    ${cta}
    <p style="margin:0;"><a href="${siteUrl}" style="${LINK_STYLE}">See what else is on</a></p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    options.cancelledBy === 'host'
      ? `We're sorry. Your full ${refund} is coming back, and we can help you find something else.`
      : `${options.listingTitle} on ${options.sessionDate} is cancelled. Come back any time.`,
  )
}

export function bookingCancelledHostHtml(options: {
  bookingReference: string
  hostName?: string | null
  guestName: string
  listingTitle: string
  sessionDate: string
  guestsCount: number
  hostPayoutCents: number
  siteUrl?: string
  /** Which of several locations (00059). Empty for a one-location listing. */
  locationName?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;"><strong>${escapeHtml(options.guestName)}</strong> cancelled their booking for <strong>${escapeHtml(options.listingTitle)}</strong>.</p>
    <p style="margin:0 0 16px;"><strong>Booking reference:</strong> ${escapeHtml(options.bookingReference)}</p>
    <p style="margin:0 0 8px;"><strong>Date and time:</strong> ${escapeHtml(options.sessionDate)}</p>
    ${options.locationName ? `<p style="margin:0 0 8px;"><strong>Location:</strong> ${escapeHtml(options.locationName)}</p>` : ''}
    <p style="margin:0 0 16px;"><strong>Guests:</strong> ${guestCountLabel(options.guestsCount)}</p>
    <p style="margin:0 0 8px;">${hostPayoutLine(options.hostPayoutCents)}</p>
    <p style="margin:0;">The spot is open again, so someone else can book it.</p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `The spot is open again. ${hostPayoutLine(options.hostPayoutCents)}.`,
  )
}

export function hostSessionCancelledHtml(options: {
  hostName?: string | null
  listingTitle: string
  sessionDate: string
  guestCount: number
  strikeCount: number
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">You cancelled ${escapeHtml(options.listingTitle)} on ${escapeHtml(options.sessionDate)}. ${escapeHtml(hostRefundedGuestsLine(options.guestCount))} This is strike ${options.strikeCount} of 3; at 3 your listings are paused.</p>
    <p style="margin:0;"><a href="${siteUrl}/cancellation-policy#appeals" style="${LINK_STYLE}">Appeal this strike</a></p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `This is strike ${options.strikeCount} of 3. You can appeal it if something went wrong.`,
  )
}

export async function sendHostSessionCancelledEmail(options: {
  apiKey: string | undefined
  hostEmail: string | null | undefined
  hostName?: string | null
  listingTitle: string
  sessionDate: string
  guestCount: number
  strikeCount: number
  siteUrl?: string
}): Promise<void> {
  await sendResendEmail({
    apiKey: options.apiKey,
    to: options.hostEmail,
    subject: `You cancelled ${options.listingTitle}`,
    html: hostSessionCancelledHtml({
      hostName: options.hostName,
      listingTitle: options.listingTitle,
      sessionDate: options.sessionDate,
      guestCount: options.guestCount,
      strikeCount: options.strikeCount,
      siteUrl: options.siteUrl,
    }),
  })
}

export function disputeRefundGuestSubject(listingTitle: string, refundAmountCents: number): string {
  return `Your ${formatCents(refundAmountCents)} refund for ${listingTitle}`
}

/**
 * Outcome of a guest dispute (admin-dispute-booking partial refund, or
 * admin-cancel-booking with reason 'dispute'). Never says the host cancelled.
 */
export function disputeRefundGuestHtml(options: {
  bookingReference: string
  listingTitle: string
  sessionDate: string
  refundAmountCents: number
  fullRefund: boolean
  paymentRail?: string | null
  guestName?: string | null
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const refund = escapeHtml(formatCents(options.refundAmountCents))
  const method = escapeHtml(refundMethodNoun(options.paymentRail))
  const timing = escapeHtml(refundTimingCopy(options.paymentRail))
  const outcome = options.fullRefund
    ? `We've refunded your booking in full. ${refund} is on its way to your ${method}. ${timing}`
    : `We're refunding ${refund} to your ${method}. ${timing}`
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    <p style="margin:0 0 16px;">Thanks for telling us what happened. We've reviewed your report about ${escapeHtml(options.listingTitle)}.</p>
    <p style="margin:0 0 16px;">${outcome}</p>
    <p style="margin:0 0 8px;"><strong>Listing:</strong> ${escapeHtml(options.listingTitle)}</p>
    <p style="margin:0 0 16px;"><strong>Date and time:</strong> ${escapeHtml(options.sessionDate)}</p>
    <p style="margin:0 0 16px;"><strong>Booking reference:</strong> ${escapeHtml(options.bookingReference)}</p>
    <p style="margin:0 0 16px;">Questions about this refund? Reply to this email.</p>
    <p style="margin:0;"><a href="${siteUrl}" style="${LINK_STYLE}">Browse other experiences</a></p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `Thanks for telling us. ${formatCents(options.refundAmountCents)} is on its way back to you.`,
  )
}

/** Never throws: a Resend failure must not undo a refund that already happened. */
export async function sendDisputeRefundEmail(options: {
  apiKey: string | undefined
  guestEmail: string | null | undefined
  bookingReference: string
  listingTitle: string
  sessionDate: string
  refundAmountCents: number
  fullRefund: boolean
  paymentRail?: string | null
  guestName?: string | null
  siteUrl?: string
}): Promise<void> {
  try {
    await sendResendEmail({
      apiKey: options.apiKey,
      to: options.guestEmail,
      subject: disputeRefundGuestSubject(options.listingTitle, options.refundAmountCents),
      replyTo: GUEST_REPLY_TO,
      html: disputeRefundGuestHtml(options),
    })
  } catch (err) {
    console.error('sendDisputeRefundEmail failed', err)
  }
}

export function complaintReceivedGuestSubject(listingTitle: string): string {
  return `We've received your report about ${listingTitle}`
}

export function complaintReceivedGuestHtml(options: {
  bookingReference: string
  listingTitle: string
  sessionDate: string
  guestName?: string | null
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    <p style="margin:0 0 16px;">Thanks for telling us what happened at ${escapeHtml(options.listingTitle)}. We'll look into it and reply by email within 2 business days.</p>
    <p style="margin:0 0 8px;"><strong>Listing:</strong> ${escapeHtml(options.listingTitle)}</p>
    <p style="margin:0 0 16px;"><strong>Date and time:</strong> ${escapeHtml(options.sessionDate)}</p>
    <p style="margin:0 0 16px;"><strong>Booking reference:</strong> ${escapeHtml(options.bookingReference)}</p>
    <p style="margin:0 0 16px;">Anything to add, such as more photos or messages? Reply to this email.</p>
    <p style="margin:0;"><a href="${siteUrl}/dispute-policy" style="${LINK_STYLE}">How we handle disputes</a></p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    "We'll look into it and reply within 2 business days.",
  )
}

/** Ops inbox. The guest's words are untrusted, so everything is escaped. */
export function complaintOpsHtml(options: {
  bookingId: string
  bookingReference: string
  listingTitle: string
  sessionDate: string
  guestName: string
  guestEmail: string
  description: string
  photoPaths: string[]
  photoFailures: number
  payoutHeld: boolean
}): string {
  const photos = options.photoPaths.length
    ? `${options.photoPaths.length} in Storage bucket complaint-evidence: ${options.photoPaths.map(escapeHtml).join(', ')}`
    : 'None'
  const failures = options.photoFailures
    ? `<p><strong>${options.photoFailures} photo upload(s) failed.</strong> Ask the guest to reply with them.</p>`
    : ''
  const hold = options.payoutHeld
    ? 'Held automatically (payout_hold_reason = dispute).'
    : '<strong>Not held.</strong> The payout was already released, refunded, or already on hold. Check the booking.'
  return `
    <h2>Guest reported a problem: ${escapeHtml(options.bookingReference)}</h2>
    <p><strong>Listing:</strong> ${escapeHtml(options.listingTitle)}<br>
    <strong>Session:</strong> ${escapeHtml(options.sessionDate)}<br>
    <strong>Booking id:</strong> ${escapeHtml(options.bookingId)}<br>
    <strong>Guest:</strong> ${escapeHtml(options.guestName)} (${escapeHtml(options.guestEmail)})</p>
    <p><strong>What happened:</strong></p>
    <p style="white-space:pre-wrap;">${escapeHtml(options.description)}</p>
    <p><strong>Photos:</strong> ${photos}</p>
    ${failures}
    <p><strong>Payout:</strong> ${hold}</p>
    <p>Reply to the guest within 2 business days. Runbook: OPERATIONS.md, Guest dispute refund.</p>
  `
}

/** Never throws: the complaint is already saved and the payout already held. */
export async function sendComplaintEmails(options: {
  apiKey: string | undefined
  opsEmail: string
  guestEmail: string | null | undefined
  guestName?: string | null
  bookingId: string
  listingTitle: string
  sessionDate: string
  description: string
  photoPaths: string[]
  photoFailures: number
  payoutHeld: boolean
  siteUrl?: string
}): Promise<void> {
  const reference = bookingReference(options.bookingId)
  try {
    await sendResendEmail({
      apiKey: options.apiKey,
      to: options.opsEmail,
      subject: `Guest reported a problem: ${reference} ${options.listingTitle}`,
      replyTo: options.guestEmail || undefined,
      html: complaintOpsHtml({
        bookingId: options.bookingId,
        bookingReference: reference,
        listingTitle: options.listingTitle,
        sessionDate: options.sessionDate,
        guestName: options.guestName || 'Guest',
        guestEmail: options.guestEmail || 'unknown email',
        description: options.description,
        photoPaths: options.photoPaths,
        photoFailures: options.photoFailures,
        payoutHeld: options.payoutHeld,
      }),
    })
    await sendResendEmail({
      apiKey: options.apiKey,
      to: options.guestEmail,
      subject: complaintReceivedGuestSubject(options.listingTitle),
      replyTo: GUEST_REPLY_TO,
      html: complaintReceivedGuestHtml({
        bookingReference: reference,
        listingTitle: options.listingTitle,
        sessionDate: options.sessionDate,
        guestName: options.guestName,
        siteUrl: options.siteUrl,
      }),
    })
  } catch (err) {
    console.error('sendComplaintEmails failed', err)
  }
}

export function keenHostSubject(listingTitle: string, keenCount: number): string {
  return `🙋 ${keenWants(keenCount)} to try ${listingTitle}`
}

function keenWants(count: number): string {
  return count === 1 ? 'Someone wants' : `${count} people want`
}

/**
 * To the host when guests tap "I'm keen" on a listing with no dates. Counts
 * and tallies only: the host never learns who asked.
 */
export function keenHostHtml(options: {
  hostName?: string | null
  listingTitle: string
  summary: InterestSummary
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const { days, times } = interestTallies(options.summary)
  const groups = groupSizeRange(options.summary)
  const count = options.summary.keen_count
  const who = count === 1 ? 'Someone tapped' : `${count} people tapped`
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 20px;color:${EMAIL_COLORS.muted};">${escapeHtml(who)} "I'm keen" because your listing has no dates yet.</p>
    ${detailRows([
      ['Days', days ? escapeHtml(days) : ''],
      ['Times', times ? escapeHtml(times) : ''],
      ['Group size', groups ? escapeHtml(groups) : ''],
    ])}
    <p style="margin:0 0 8px;">Add a few dates and we'll email them the moment they open.</p>
    ${primaryButton(`${siteUrl}/hosting`, 'Add dates')}
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    "They tapped \"I'm keen\", but there are no dates yet. Add one and we'll tell them.",
    { title: `${keenWants(count)} to try your class`, line: options.listingTitle },
  )
}

export function dateOpenedGuestSubject(listingTitle: string): string {
  return `🎉 It's open! ${listingTitle}`
}

/** To each guest who was keen, once, when the host adds sessions. */
export function dateOpenedGuestHtml(options: {
  guestName?: string | null
  hostName?: string | null
  listingTitle: string
  listingId: string
  sessionDates: string[]
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const host = options.hostName || 'Your host'
  const dates = options.sessionDates.slice(0, 3)
  const more = options.sessionDates.length - dates.length
  const dateList = dates
    .map((date) => `<li style="margin:0 0 4px;">${escapeHtml(date)}</li>`)
    .join('')
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    <p style="margin:0 0 12px;">You were keen on this, and ${escapeHtml(host)} just opened:</p>
    ${dateList ? `<ul style="margin:0 0 12px;padding-left:20px;">${dateList}</ul>` : ''}
    ${more > 0 ? `<p style="margin:0 0 12px;color:${EMAIL_COLORS.muted};">and ${more} more.</p>` : ''}
    <p style="margin:0 0 8px;">Spots are first come, first served.</p>
    ${primaryButton(`${siteUrl}/listings/${encodeURIComponent(options.listingId)}`, 'See dates and book')}
    <p style="margin:0;font-size:13px;color:${EMAIL_COLORS.muted};">You're getting this because you tapped "I'm keen" on this listing. We only send it once.</p>
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `You were keen, so we're telling you now. ${dates[0] ? `${dates[0]} ` : ''}with ${host}.`,
    { title: "It's open!", line: options.listingTitle },
  )
}

// ---------------------------------------------------------------------------
// Date requests (00070): a guest suggests up to 3 times, the host answers.
// ---------------------------------------------------------------------------

export function dateRequestHostSubject(guestName: string): string {
  return `🙋 ${nameOr(guestName, 'A guest')} wants to come to your class`
}

/** To the host when a guest suggests times. Accept or decline on Hosting. */
export function dateRequestHostHtml(options: {
  hostName?: string | null
  guestName: string
  listingTitle: string
  timeLabels: string[]
  groupSize: number
  className?: string | null
  placeName?: string | null
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const guest = options.guestName || 'A guest'
  const times = options.timeLabels
    .map((label) => `<li style="margin:0 0 4px;">${escapeHtml(label)}</li>`)
    .join('')
  const people = Math.max(1, Number(options.groupSize) || 1)
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 12px;">${escapeHtml(guest)} suggested ${options.timeLabels.length === 1 ? 'this time' : 'these times'}:</p>
    <ul style="margin:0 0 16px;padding-left:20px;">${times}</ul>
    ${detailRows([
      ['Group', escapeHtml(guestCountLabel(people))],
      ['Class', options.className ? escapeHtml(options.className) : ''],
      ['Place', options.placeName ? escapeHtml(options.placeName) : ''],
    ])}
    <p style="margin:0 0 8px;">Accept one and we'll open it as a date and tell ${escapeHtml(guest)} to book. Anyone else can book the other spots.</p>
    ${primaryButton(`${siteUrl}/hosting`, 'Accept or decline')}
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `${options.timeLabels.join(' or ')}. Say yes and they can book ${options.listingTitle}.`,
    { title: `${guest} wants to come to your class`, line: options.listingTitle },
  )
}

export function dateRequestAcceptedGuestSubject(hostName: string, timeLabel: string): string {
  return `🎉 ${nameOr(hostName, 'Your host')} said yes! ${timeLabel}`
}

/** To each guest whose request a newly opened date answers. Links straight to checkout. */
export function dateRequestAcceptedGuestHtml(options: {
  guestName?: string | null
  hostName?: string | null
  listingTitle: string
  listingId: string
  sessionId: string
  timeLabel: string
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const host = options.hostName || 'Your host'
  const bookUrl =
    `${siteUrl}/listings/${encodeURIComponent(options.listingId)}?book=${encodeURIComponent(options.sessionId)}`
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    <p style="margin:0 0 12px;">You asked, and ${escapeHtml(host)} opened <strong>${escapeHtml(options.timeLabel)}</strong>.</p>
    <p style="margin:0 0 8px;">Your spot isn't held yet. Others can book it too, so book soon.</p>
    ${primaryButton(bookUrl, 'Book your spot')}
    <p style="margin:0;font-size:13px;color:${EMAIL_COLORS.muted};">You're getting this because you asked ${escapeHtml(host)} for a date.</p>
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `${options.listingTitle} is open to book. Your spot isn't held yet, so book soon.`,
    { title: `${host} said yes!`, line: options.listingTitle },
  )
}

export function dateRequestDeclinedGuestSubject(hostName: string): string {
  return `${nameOr(hostName, 'Your host')} can't make those times`
}

export function dateRequestDeclinedGuestHtml(options: {
  guestName?: string | null
  hostName?: string | null
  listingTitle: string
  listingId: string
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const host = options.hostName || 'Your host'
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    ${emailHeading(options.listingTitle)}
    <p style="margin:0 0 12px;">${escapeHtml(host)} can't make the times you suggested. Other times might work, or you can ask ${escapeHtml(host)} what suits.</p>
    ${primaryButton(`${siteUrl}/listings/${encodeURIComponent(options.listingId)}`, 'Suggest other times')}
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `Another time might work for ${options.listingTitle}. Suggest one, or ask what suits.`,
  )
}

/** Hosts see only their payout, never a guest's payment or refund. */
export function hostPayoutLine(cents: number): string {
  if (cents > 0) return `You'll receive ${formatCents(cents)}`
  return "You won't receive a payout for this booking"
}

/**
 * Guest always hears the refund amount, including $0. A guest-initiated cancel
 * also emails the host their payout only. Host-initiated session cancel uses
 * sendHostSessionCancelledEmail instead — never a guest amount.
 * Never throws: a Resend failure must not undo a refund that already happened.
 */
export function bookingMovedGuestSubject(sessionDate: string): string {
  return `You're all set for ${sessionDate}`
}

export function bookingMovedHostSubject(guestFirstName: string, newDate: string): string {
  return `${guestFirstName} is now coming on ${newDate}`
}

export function bookingMovedGuestHtml(options: {
  guestName?: string | null
  listingTitle: string
  sessionDate: string
  bookingId: string
  siteUrl?: string
  /** The new session's location, when the listing has several (00059). */
  locationName?: string
  /** Set only when the move changed the location: the new place's details. */
  fullAddress?: string
  arrivalInstructions?: string | null
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const at = options.locationName ? ` at ${escapeHtml(options.locationName)}` : ''
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    ${emailHeading("You're all set")}
    <p style="margin:0 0 16px;">${escapeHtml(options.listingTitle)} is now on ${escapeHtml(options.sessionDate)}${at}.</p>
    ${detailRows([
      ['Address', options.fullAddress ? escapeHtml(options.fullAddress) : ''],
      ['How to find it', options.arrivalInstructions ? escapeHtml(options.arrivalInstructions) : ''],
    ])}
    ${primaryButton(`${siteUrl}/bookings/${encodeURIComponent(options.bookingId)}`, 'View booking')}
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `Your booking for ${options.listingTitle} has moved. The new details are inside.`,
  )
}

export function bookingMovedHostHtml(options: {
  hostName?: string | null
  guestFirstName: string
  listingTitle: string
  oldSessionDate: string
  newSessionDate: string
  /** Each session's location, when the listing has several (00059). */
  oldLocationName?: string
  newLocationName?: string
  addons?: Array<{ name: string; quantity: number }>
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const prepare = addonPrepareLine(options.addons)
  const guest = escapeHtml(options.guestFirstName || 'A guest')
  const from = escapeHtml(options.oldSessionDate) +
    (options.oldLocationName ? ` at ${escapeHtml(options.oldLocationName)}` : '')
  const to = escapeHtml(options.newSessionDate) +
    (options.newLocationName ? ` at ${escapeHtml(options.newLocationName)}` : '')
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    ${emailHeading(`${options.guestFirstName || 'A guest'} moved their booking`)}
    <p style="margin:0 0 16px;">${guest} moved their booking for ${escapeHtml(options.listingTitle)} from ${from} to ${to}.</p>
    ${detailRows([
      prepare
        ? [
            'Add-ons to prepare',
            escapeHtml(prepare.replace(/^Add-ons to prepare: /, '').replace(/\.$/, '')),
          ]
        : null,
    ])}
    ${primaryButton(`${siteUrl}/hosting`, 'View hosting')}
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `They moved from ${options.oldSessionDate}. ${options.listingTitle}.`,
  )
}

export async function sendRescheduleEmails(options: {
  apiKey: string | undefined
  guestEmail?: string | null
  hostEmail?: string | null
  guestName?: string | null
  hostName?: string | null
  guestFirstName: string
  listingTitle: string
  oldSessionDate: string
  newSessionDate: string
  bookingId: string
  addons?: Array<{ name: string; quantity: number }>
  siteUrl?: string
  oldLocationName?: string
  newLocationName?: string
  /** Only when the move changed the location: the new place's details for the guest. */
  newFullAddress?: string
  newArrivalInstructions?: string
}): Promise<void> {
  try {
    await sendResendEmail({
      apiKey: options.apiKey,
      to: options.guestEmail,
      subject: bookingMovedGuestSubject(options.newSessionDate),
      replyTo: GUEST_REPLY_TO,
      html: bookingMovedGuestHtml({
        guestName: options.guestName,
        listingTitle: options.listingTitle,
        sessionDate: options.newSessionDate,
        bookingId: options.bookingId,
        siteUrl: options.siteUrl,
        locationName: options.newLocationName,
        fullAddress: options.newFullAddress,
        arrivalInstructions: options.newArrivalInstructions,
      }),
    })
    await sendResendEmail({
      apiKey: options.apiKey,
      to: options.hostEmail,
      subject: bookingMovedHostSubject(
        options.guestFirstName,
        options.newSessionDate,
      ),
      html: bookingMovedHostHtml({
        hostName: options.hostName,
        guestFirstName: options.guestFirstName,
        listingTitle: options.listingTitle,
        oldSessionDate: options.oldSessionDate,
        newSessionDate: options.newSessionDate,
        oldLocationName: options.oldLocationName,
        newLocationName: options.newLocationName,
        addons: options.addons,
        siteUrl: options.siteUrl,
      }),
    })
  } catch (err) {
    console.error('sendRescheduleEmails failed', err)
  }
}

export async function sendCancellationEmails(options: {
  apiKey: string | undefined
  cancelledBy: 'guest' | 'host'
  refundAmountCents: number
  bookingReference: string
  listingTitle: string
  sessionDate: string
  guestEmail: string | null | undefined
  hostEmail: string | null | undefined
  guestName?: string | null
  hostName?: string | null
  listingId?: string | null
  listingCategory?: string | null
  hasOtherSessions?: boolean
  paymentRail?: string | null
  guestsCount: number
  paymentMethod: string
  hostPayoutCents?: number
  siteUrl?: string
  /** For the host's copy: which of several locations (00059). */
  locationName?: string
}): Promise<void> {
  try {
    const guestSubject = bookingCancelledGuestSubject({
      cancelledBy: options.cancelledBy,
      listingTitle: options.listingTitle,
      refundAmountCents: options.refundAmountCents,
      hostName: options.hostName,
    })
    await sendResendEmail({
      apiKey: options.apiKey,
      to: options.guestEmail,
      subject: guestSubject,
      replyTo: GUEST_REPLY_TO,
      html: bookingCancelledGuestHtml({
        bookingReference: options.bookingReference,
        listingTitle: options.listingTitle,
        sessionDate: options.sessionDate,
        refundAmountCents: options.refundAmountCents,
        cancelledBy: options.cancelledBy,
        guestsCount: options.guestsCount,
        paymentRail: options.paymentRail,
        paymentMethod: options.paymentMethod,
        guestName: options.guestName,
        hostName: options.hostName,
        listingId: options.listingId,
        listingCategory: options.listingCategory,
        hasOtherSessions: options.hasOtherSessions,
        siteUrl: options.siteUrl,
      }),
    })
    if (options.cancelledBy === 'guest') {
      await sendResendEmail({
        apiKey: options.apiKey,
        to: options.hostEmail,
        subject: `${nameOr(options.guestName, 'A guest')} cancelled for ${options.sessionDate}`,
        html: bookingCancelledHostHtml({
          bookingReference: options.bookingReference,
          hostName: options.hostName,
          guestName: options.guestName || 'A guest',
          listingTitle: options.listingTitle,
          sessionDate: options.sessionDate,
          guestsCount: options.guestsCount,
          hostPayoutCents: options.hostPayoutCents ?? 0,
          siteUrl: options.siteUrl,
          locationName: options.locationName,
        }),
      })
    }
  } catch (err) {
    console.error('sendCancellationEmails failed', err)
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function formatSessionDate(iso: string): string {
  return new Date(iso).toLocaleString('en-SG', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Singapore',
  })
}

function formatCardBrand(brand?: string | null): string {
  if (!brand) return ''
  const known: Record<string, string> = {
    visa: 'Visa',
    mastercard: 'Mastercard',
    amex: 'American Express',
    american_express: 'American Express',
    discover: 'Discover',
    jcb: 'JCB',
    unionpay: 'UnionPay',
    diners: 'Diners Club',
  }
  const key = brand.toLowerCase()
  if (known[key]) return known[key]
  return brand.charAt(0).toUpperCase() + brand.slice(1)
}

function shiftHours(date: Date, hours: number): string {
  return new Date(date.getTime() + hours * 60 * 60 * 1000).toISOString()
}

/**
 * Hidden inbox preview text. Inboxes show about 100 to 150 characters of
 * preview; the padding fills the rest with near-invisible characters so the
 * body ("TryKai. Hi …") is not pulled in after it. 40 pairs was too short:
 * Gmail showed a run of spaces and then the body text.
 */
export const PREHEADER_PADDING = '&#847;&zwnj;&nbsp;'.repeat(160)

function preheaderHtml(text?: string): string {
  if (!text) return ''
  return `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${escapeHtml(text)}${PREHEADER_PADDING}</div>`
}

/**
 * Every TryKai email. Table-based with inline styles so Gmail, iOS Mail and
 * Outlook render it the same: cream page, logo and wordmark, white card, then
 * the legal footer. Good news gets a hero (big headline, the class photo) on
 * top of the card; cancellations, refunds and strikes stay plain.
 */
function wrapEmail(
  body: string,
  siteUrl: string,
  preheader?: string,
  hero?: EmailHero,
  /** A quiet link of its own under Terms and Privacy, such as turning these emails off. */
  footerLink?: { href: string; label: string },
): string {
  const base = emailSiteUrl(siteUrl)
  const c = EMAIL_COLORS
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>TryKai</title>
</head>
<body style="margin:0;padding:0;background:${c.cream};font-family:${FONT_STACK};color:${c.navy};-webkit-text-size-adjust:100%;">
  ${preheaderHtml(preheader)}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${c.cream};">
    <tr>
      <td align="center" style="padding:24px 12px 32px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
          <tr>
            <td style="padding:0 8px 16px;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:10px;"><img src="${EMAIL_LOGO_URL}" width="36" height="36" alt="" style="display:block;border:0;width:36px;height:36px;"></td>
                  <td style="vertical-align:middle;font-family:${DISPLAY_STACK};font-size:22px;line-height:26px;font-weight:700;letter-spacing:-0.02em;color:${c.navy};">TryKai<span style="color:${c.coral};">.</span></td>
                </tr>
              </table>
            </td>
          </tr>
          ${hero ? `${heroRow(hero)}
          ` : ''}<tr>
            <td style="background:${c.white};border:1px solid ${c.border};${hero ? 'border-top:0;border-radius:0 0 16px 16px' : 'border-radius:16px'};padding:28px 24px;font-size:16px;line-height:1.5;color:${c.navy};">
              ${body}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 8px 0;font-size:13px;line-height:1.6;color:${c.muted};">
              <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 12px;">
                <tr>
                  <td style="padding:0 12px 0 0;">
                    <a href="${TRYKAI_SOCIALS.instagram}" title="Instagram">
                      <img src="${EMAIL_SOCIAL_ICON_URLS.instagram}" alt="Instagram" width="24" height="24" title="Instagram" style="display:block;border:0;">
                    </a>
                  </td>
                  <td>
                    <a href="${TRYKAI_SOCIALS.tiktok}" title="TikTok">
                      <img src="${EMAIL_SOCIAL_ICON_URLS.tiktok}" alt="TikTok" width="24" height="24" title="TikTok" style="display:block;border:0;">
                    </a>
                  </td>
                </tr>
              </table>
              TryKai<br>
              UEN 53526159D<br>
              <a href="${base}/terms" style="${QUIET_LINK_STYLE}">Terms</a>
              &nbsp;·&nbsp;
              <a href="${base}/privacy" style="${QUIET_LINK_STYLE}">Privacy</a>${
                footerLink
                  ? `<br>
              <a href="${footerLink.href}" style="${QUIET_LINK_STYLE}">${escapeHtml(footerLink.label)}</a>`
                  : ''
              }
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

// ---------------------------------------------------------------------------
// Who's coming (00050): friends who took a seat hear when the booking moves or
// is cancelled. Short, no amounts (they did not pay).
// ---------------------------------------------------------------------------

export type CompanionRecipient = {
  email?: string | null
  display_name?: string | null
  full_name?: string | null
}

export function companionMovedSubject(listingTitle: string, newSessionDate: string): string {
  return `Moved: ${listingTitle} is now ${newSessionDate}`
}

export function companionMovedHtml(options: {
  companionName?: string | null
  bookerName: string
  listingTitle: string
  newSessionDate: string
  bookingId: string
  siteUrl?: string
  /** The new session's location, when the listing has several (00059). */
  newLocationName?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const at = options.newLocationName ? ` at ${escapeHtml(options.newLocationName)}` : ''
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.companionName)}</p>
    ${emailHeading(`${options.bookerName} moved your booking`)}
    <p style="margin:0 0 16px;">${escapeHtml(options.listingTitle)} is now on ${escapeHtml(options.newSessionDate)}${at}.</p>
    ${primaryButton(`${siteUrl}/bookings/${encodeURIComponent(options.bookingId)}`, 'View booking')}
    ${emailSignOff('see-you')}
    `,
    siteUrl,
    `${options.bookerName} moved your booking to ${options.newSessionDate}`,
  )
}

export function companionCancelledSubject(listingTitle: string): string {
  return `Cancelled: ${listingTitle}`
}

export function companionCancelledHtml(options: {
  companionName?: string | null
  /** Who cancelled, as a sentence subject: "Kai", "Nicholas", or "TryKai". */
  cancelledByName: string
  listingTitle: string
  sessionDate: string
  listingId?: string | null
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const findAnother = options.listingId
    ? primaryButton(`${siteUrl}/listings/${encodeURIComponent(options.listingId)}`, 'Find another time')
    : ''
  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.companionName)}</p>
    ${emailHeading(`${options.cancelledByName} cancelled ${options.listingTitle}`)}
    <p style="margin:0 0 16px;">The session on ${escapeHtml(options.sessionDate)} is off, so your seat is too.</p>
    ${findAnother}
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `${options.listingTitle} on ${options.sessionDate} is cancelled`,
  )
}

/** One email per friend. A failure for one never stops the rest. */
export async function sendCompanionEmails(options: {
  apiKey: string | undefined
  recipients: CompanionRecipient[]
  subject: string
  html: (companionName: string | null) => string
  send?: typeof sendResendEmail
}): Promise<number> {
  const send = options.send ?? sendResendEmail
  let sent = 0
  for (const person of options.recipients ?? []) {
    if (!person?.email) continue
    try {
      await send({
        apiKey: options.apiKey,
        to: person.email,
        subject: options.subject,
        html: options.html(publicDisplayName(person) || null),
        replyTo: GUEST_REPLY_TO,
      })
      sent += 1
    } catch (err) {
      console.error('companion email failed', err instanceof Error ? err.message : err)
    }
  }
  return sent
}

// ---------------------------------------------------------------------------
// Review prompts and reminders (00051). Sent by the hourly send-reminders
// job: about 2 hours after a session ends, and a reminder from day 5 (reviews
// close on day 7). Short, one button.
// ---------------------------------------------------------------------------

function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`
}

export function reviewPromptGuestSubject(
  hostName: string | null | undefined,
  listingTitle: string,
  reminder: boolean,
): string {
  return reminder
    ? `Your words could make ${possessive(nameOr(hostName, 'your host'))} day`
    : `🎉 Hope you had a blast at ${listingTitle}!`
}

export function reviewPromptGuestHtml(options: {
  guestName?: string | null
  hostName?: string | null
  listingTitle: string
  deadline: string
  bookingId: string
  reminder: boolean
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const host = nameOr(options.hostName, 'your host')
  const booking = `${siteUrl}/bookings/${encodeURIComponent(options.bookingId)}`
  if (options.reminder) {
    return wrapEmail(
      `
    <p style="margin:0 0 16px;">${emailGreeting(options.guestName)}</p>
    <p style="margin:0 0 12px;">${escapeHtml(host)} gave you their time at ${escapeHtml(options.listingTitle)}. A sentence back can stay with them for a long time.</p>
    <p style="margin:0 0 12px;">Stuck for words? Finish one of these:</p>
    ${['"My favourite part was..."', '"I didn\'t expect..."', '"I\'d tell a friend that..."']
      .map(
        (line) =>
          `<p style="margin:0 0 10px;padding:12px 16px;border-left:4px solid ${EMAIL_COLORS.coral};background:${EMAIL_COLORS.cream};">${escapeHtml(line)}</p>`,
      )
      .join('')}
    ${primaryButton(`${booking}#review`, 'Write my line')}
    <p style="margin:16px 0 0;">Reviews close ${escapeHtml(options.deadline)}. This is the last time we'll ask.</p>
    ${emailSignOff('take-care')}
    `,
      siteUrl,
      `What will you remember about ${options.listingTitle}? One sentence is enough, by ${options.deadline}.`,
    )
  }
  return wrapEmail(
    `
    <p style="margin:0 0 16px;text-align:center;">Tap a star to start your review.</p>
    ${starRow((rating) => `${booking}?rating=${rating}#review`)}
    <p style="margin:0 0 20px;text-align:center;font-size:14px;color:${EMAIL_COLORS.muted};">You can change it before you post.</p>
    <p style="margin:0;">What you write helps the next person decide, and it shows on the listing. Reviews close ${escapeHtml(options.deadline)}.</p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `Did you enjoy yourself? Tap a star and tell ${host}.`,
    { title: 'Did you enjoy yourself?', line: `We hope you had a blast at ${options.listingTitle} with ${host}.` },
  )
}

export function reviewPromptHostSubject(
  listingTitle: string,
  people: string[],
  reminder: boolean,
  firstClass = false,
): string {
  if (reminder) return `Your words could make ${people.length === 1 ? possessive(nameOr(people[0], 'your guest')) : 'their'} day`
  return firstClass ? '🎉 You taught your first TryKai class!' : `👏 That's a wrap on ${listingTitle}!`
}

export function reviewPromptHostHtml(options: {
  hostName?: string | null
  listingTitle: string
  people: string[]
  deadline: string
  reminder: boolean
  /** The host's first class with a booking: say so. */
  firstClass?: boolean
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const names = (options.people ?? []).map((name) => String(name || '').trim()).filter(Boolean)
  const who = shortNameList(names) || 'your guests'
  const button = primaryButton(`${siteUrl}/hosting`, names.length === 1 ? 'Review your guest' : 'Review your guests')
  const howItShows = `<p style="margin:16px 0 0;font-size:14px;color:${EMAIL_COLORS.muted};">Your words show on their profiles. Stars stay private.</p>`

  if (options.reminder) {
    return wrapEmail(
      `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    ${closingDate(options.deadline)}
    <p style="margin:0;">Still to review from ${escapeHtml(options.listingTitle)}: <strong>${escapeHtml(names.join(', ') || who)}</strong>. A sentence each is plenty.</p>
    ${button}
    ${emailSignOff('take-care')}
    `,
      siteUrl,
      `${who} came to ${options.listingTitle}. A sentence is plenty, by ${options.deadline}.`,
    )
  }

  if (options.firstClass) {
    return wrapEmail(
      `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">You put yourself out there and taught something you know. That takes guts the first time.</p>
    <p style="margin:0 0 16px;">Thank you for trusting us with it.</p>
    <p style="margin:0 0 24px;">How did it feel? Anything we could make easier? Reply to this email. We read every reply.</p>
    <p style="margin:0;padding-top:20px;border-top:1px solid ${EMAIL_COLORS.border};">When you have a minute, leave a few words for ${escapeHtml(who)}. Reviews close ${escapeHtml(options.deadline)}.</p>
    ${button}
    ${howItShows}
    ${emailSignOff('take-care')}
    `,
      siteUrl,
      `Thank you for sharing ${options.listingTitle} with us. We'd love to hear how it felt.`,
      { title: 'You did it!', line: `Your first TryKai class: ${options.listingTitle}` },
    )
  }

  return wrapEmail(
    `
    <p style="margin:0 0 16px;">Thank you for teaching ${escapeHtml(options.listingTitle)}. How were your guests?</p>
    ${guestList(names)}
    ${button}
    ${howItShows}
    <p style="margin:8px 0 0;font-size:14px;color:${EMAIL_COLORS.muted};">Reviews close ${escapeHtml(options.deadline)}.</p>
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `Thank you for teaching. Leave a few words for ${who}?`,
    { title: "That's a wrap!", line: options.listingTitle },
  )
}

// ---------------------------------------------------------------------------
// Out of dates (00077): 24 hours and 7 days after a host's last date. Playful
// on purpose, but only with things we know: the class count is real, and
// guests "miss out" because a class with no dates can't be booked.
// ---------------------------------------------------------------------------

export type HostDatesNudgeKind = 'day_1' | 'day_7'

function classCount(count: number): string {
  return count === 1 ? '1 class' : `${count} classes`
}

export function hostDatesNudgeSubject(kind: HostDatesNudgeKind, classesHeld: number): string {
  if (kind === 'day_7') return '🥺 We miss you. Guests are missing out'
  if (classesHeld < 1) return "💛 Quiet dates happen. Let's go again"
  return `🔥 ${classCount(classesHeld)} down. When's number ${classesHeld + 1}?`
}

/** A host nobody has booked yet gets encouragement: no counts, no "nobody can book". */
export function hostDatesNudgeHtml(options: {
  kind: HostDatesNudgeKind
  hostName?: string | null
  listingId: string
  listingTitle: string
  /** Ended classes that had a guest. 0 when every date went by unbooked. */
  classesHeld: number
  unsubscribeToken?: string | null
  siteUrl?: string
}): string {
  const siteUrl = emailSiteUrl(options.siteUrl)
  const title = options.listingTitle
  const taught = options.classesHeld > 0
  const button = primaryButton(
    `${siteUrl}/hosting?add=${encodeURIComponent(options.listingId)}`,
    taught ? 'Add a date' : 'Try another date',
  )
  const turnOff = options.unsubscribeToken
    ? {
        href: `${siteUrl}/unsubscribe?t=${encodeURIComponent(options.unsubscribeToken)}`,
        label: 'Turn off nudges and offers',
      }
    : undefined

  if (options.kind === 'day_7') {
    return wrapEmail(
      `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">It's been a week since your last date, and it's a bit too quiet around here.</p>
    <p style="margin:0 0 8px;">${
      taught
        ? `Guests are missing out too. With no dates up, nobody can book ${escapeHtml(title)}. Add one and you're back on.`
        : `${escapeHtml(title)} deserves another shot. Add a date when you're ready. We're rooting for you.`
    }</p>
    ${button}
    <p style="margin:16px 0 0;font-size:13px;color:${EMAIL_COLORS.muted};">Taking a break? All good. This is our last nudge until your next date.</p>
    ${emailSignOff('take-care')}
    `,
      siteUrl,
      `It's been a week since your last date. One new date for ${title} and you're back on.`,
      { title: 'We miss you', line: "It's not the same without you." },
      turnOff,
    )
  }

  if (!taught) {
    return wrapEmail(
      `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">No guests this time, and we know that stings. Putting a class out there takes guts, and you've already done that part.</p>
    <p style="margin:0 0 8px;">Sometimes it's just the day. Try a different one for ${escapeHtml(title)} and let's give it another go.</p>
    ${button}
    <p style="margin:16px 0 0;">Want a second pair of eyes on your listing? Reply to this email and we'll help.</p>
    ${emailSignOff('take-care')}
    `,
      siteUrl,
      `Sometimes it's just the day. Try a different one for ${title}.`,
      { title: "We're rooting for you", line: 'Quiet dates happen to great classes too.' },
      turnOff,
    )
  }

  return wrapEmail(
    `
    <p style="margin:0 0 16px;">${emailGreeting(options.hostName)}</p>
    <p style="margin:0 0 16px;">Your calendar just ran out. With no dates up, nobody can book ${escapeHtml(title)}.</p>
    <p style="margin:0 0 8px;">Don't leave us hanging at ${options.classesHeld}. Got a free afternoon? That's number ${options.classesHeld + 1} sorted.</p>
    ${button}
    ${emailSignOff('take-care')}
    `,
    siteUrl,
    `Your calendar just ran out. Pick a day for ${title} and guests can book again.`,
    { title: `${classCount(options.classesHeld)} down`, line: "Let's keep the streak going." },
    turnOff,
  )
}

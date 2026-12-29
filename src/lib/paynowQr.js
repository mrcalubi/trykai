import { encode } from 'uqr'
import { checkoutCanLeaveForWebhook } from './paymentReturn'

/**
 * PayNow QR shown on our own checkout (DECISIONS.md, 30 December 2026).
 *
 * Stripe's pop-up saves the QR as an .svg, which phone galleries do not show,
 * and its image host blocks our page from fetching the picture. Stripe also
 * sends the text inside the QR (`next_action.paynow_display_qr_code.data`), so
 * we draw the picture here and nothing has to be downloaded.
 * https://docs.stripe.com/js/payment_intents/confirm_paynow_payment
 */

export const PAYNOW_QR_POLL_MS = 3000
export const PAYNOW_QR_FILE_NAME = 'trykai-paynow-qr.png'

const CONFIRM_DATA = { payment_method: { billing_details: {} } }
const CONFIRM_OPTIONS = { handleActions: false }

function readQr(intent) {
  const qr = intent?.next_action?.paynow_display_qr_code
  if (!qr?.data && !qr?.image_url_png) return null
  return { data: qr.data || '', imageUrl: qr.image_url_png || '' }
}

/** What a PaymentIntent means once PayNow has been started on it. */
export function paynowOutcome(intent) {
  if (checkoutCanLeaveForWebhook(intent?.status)) return { state: 'paid', status: intent.status }
  if (intent?.status === 'canceled') return { state: 'timedOut' }
  // Stripe puts an unpaid PayNow payment back to this when its QR runs out.
  if (intent?.status === 'requires_payment_method') return { state: 'expired' }
  const qr = readQr(intent)
  return qr ? { state: 'qr', qr } : { state: 'waiting' }
}

/**
 * Starts PayNow and returns the QR. On a retry it looks at the payment first,
 * because the earlier try may have reached Stripe even if the reply was lost.
 * Never throws.
 */
export async function requestPaynowQr(stripe, clientSecret, { retry = false } = {}) {
  try {
    if (!stripe) return { state: 'error', reason: 'stripe_not_loaded' }

    if (retry) {
      const { paymentIntent } = await stripe.retrievePaymentIntent(clientSecret)
      const current = paynowOutcome(paymentIntent)
      if (current.state === 'paid' || current.state === 'timedOut' || current.state === 'qr') return current
    }

    const { paymentIntent, error } = await stripe.confirmPayNowPayment(
      clientSecret,
      CONFIRM_DATA,
      CONFIRM_OPTIONS,
    )
    const result = paynowOutcome(paymentIntent ?? error?.payment_intent)
    if (result.state === 'paid' || result.state === 'timedOut' || result.state === 'qr') return result
    return { state: 'error', reason: error?.code || error?.type || 'qr_missing' }
  } catch (error) {
    return { state: 'error', reason: error?.name || 'confirm_failed' }
  }
}

/**
 * The QR as a PNG data URL, black on white with the quiet border scanners need.
 * Null when the browser cannot draw it.
 */
export function drawQrPng(text, doc = globalThis.document) {
  if (!text) return null
  try {
    const { data, size } = encode(text, { ecc: 'M', border: 4 })
    const scale = Math.max(8, Math.floor(1000 / size))
    const canvas = doc.createElement('canvas')
    canvas.width = size * scale
    canvas.height = size * scale
    const context = canvas.getContext('2d')
    if (!context) return null
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#000000'
    data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) context.fillRect(x * scale, y * scale, scale, scale)
      })
    })
    const url = canvas.toDataURL('image/png')
    return url.startsWith('data:image/png;base64,') ? url : null
  } catch {
    return null
  }
}

function pngFile(dataUrl) {
  const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0))
  return new File([bytes], PAYNOW_QR_FILE_NAME, { type: 'image/png' })
}

/** iPhone, or an iPad (which calls itself a Mac but has a touch screen). */
function isIosDevice(nav) {
  if (/iPhone|iPad|iPod/.test(nav?.userAgent ?? '')) return true
  return nav?.platform === 'MacIntel' && nav?.maxTouchPoints > 1
}

/**
 * Saves the QR picture. iPhones can only put a picture in Photos from the
 * share sheet ("Save Image"), so they get that. Everything else downloads the
 * PNG, because the Android share sheet has no reliable "save" choice.
 *
 * Nothing is awaited before share(): iPhones refuse it unless it runs straight
 * from the tap. Returns 'shared' | 'cancelled' | 'downloaded' | 'failed'.
 */
export async function saveQrPng(dataUrl, { nav = globalThis.navigator, doc = globalThis.document } = {}) {
  try {
    const file = pngFile(dataUrl)
    if (isIosDevice(nav)) {
      // Files only: a title or text makes iPhones hide "Save Image".
      const payload = { files: [file] }
      if (!nav.canShare?.(payload)) return 'failed'
      await nav.share(payload)
      return 'shared'
    }

    const url = URL.createObjectURL(file)
    const link = doc.createElement('a')
    link.href = url
    link.download = PAYNOW_QR_FILE_NAME
    doc.body.appendChild(link)
    link.click()
    link.remove()
    // Give the browser time to start reading it before letting go.
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return 'downloaded'
  } catch (error) {
    return error?.name === 'AbortError' ? 'cancelled' : 'failed'
  }
}

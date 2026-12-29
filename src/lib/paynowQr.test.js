import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { drawQrPng, paynowOutcome, requestPaynowQr, saveQrPng } from './paynowQr'

const PNG = `data:image/png;base64,${btoa('png-bytes')}`
const QR = { data: 'paynow-text', image_url_png: 'https://stripe.test/qr.png' }
const QR_INTENT = { status: 'requires_action', next_action: { paynow_display_qr_code: QR } }
const SHOWN = { state: 'qr', qr: { data: 'paynow-text', imageUrl: 'https://stripe.test/qr.png' } }

describe('paynowOutcome', () => {
  it.each([
    [{ status: 'succeeded' }, { state: 'paid', status: 'succeeded' }],
    [{ status: 'processing' }, { state: 'paid', status: 'processing' }],
    [{ status: 'canceled' }, { state: 'timedOut' }],
    [{ status: 'requires_payment_method' }, { state: 'expired' }],
    [QR_INTENT, SHOWN],
    [{ status: 'requires_action' }, { state: 'waiting' }],
    [undefined, { state: 'waiting' }],
  ])('reads %o', (intent, expected) => {
    expect(paynowOutcome(intent)).toEqual(expected)
  })

  it('still shows a QR when Stripe sends only the picture or only the text', () => {
    const only = (qr) => paynowOutcome({ status: 'requires_action', next_action: { paynow_display_qr_code: qr } })
    expect(only({ image_url_png: 'x.png' }).qr).toEqual({ data: '', imageUrl: 'x.png' })
    expect(only({ data: 'text' }).qr).toEqual({ data: 'text', imageUrl: '' })
  })
})

describe('requestPaynowQr', () => {
  function makeStripe({ confirm = { paymentIntent: QR_INTENT }, retrieve } = {}) {
    return {
      confirmPayNowPayment: vi.fn(async () => confirm),
      retrievePaymentIntent: vi.fn(async () => retrieve ?? {}),
    }
  }

  it('confirms PayNow itself and keeps Stripe from opening its pop-up', async () => {
    const stripe = makeStripe()
    expect(await requestPaynowQr(stripe, 'secret')).toEqual(SHOWN)
    expect(stripe.confirmPayNowPayment).toHaveBeenCalledWith(
      'secret',
      { payment_method: { billing_details: {} } },
      { handleActions: false },
    )
    expect(stripe.retrievePaymentIntent).not.toHaveBeenCalled()
  })

  it.each([
    [QR_INTENT, SHOWN],
    [{ status: 'succeeded' }, { state: 'paid', status: 'succeeded' }],
    [{ status: 'canceled' }, { state: 'timedOut' }],
  ])('on a retry, uses what Stripe already has: %o', async (paymentIntent, expected) => {
    const stripe = makeStripe({ retrieve: { paymentIntent } })
    expect(await requestPaynowQr(stripe, 'secret', { retry: true })).toEqual(expected)
    expect(stripe.confirmPayNowPayment).not.toHaveBeenCalled()
  })

  it('gets a new QR for the same payment after the old one expired', async () => {
    const stripe = makeStripe({ retrieve: { paymentIntent: { status: 'requires_payment_method' } } })
    expect(await requestPaynowQr(stripe, 'secret', { retry: true })).toEqual(SHOWN)
    expect(stripe.confirmPayNowPayment).toHaveBeenCalledOnce()
  })

  it('reads the payment inside an error', async () => {
    const paid = makeStripe({ confirm: { error: { payment_intent: { status: 'succeeded' } } } })
    expect(await requestPaynowQr(paid, 'secret')).toEqual({ state: 'paid', status: 'succeeded' })
    const closed = makeStripe({ confirm: { error: { payment_intent: { status: 'canceled' } } } })
    expect(await requestPaynowQr(closed, 'secret')).toEqual({ state: 'timedOut' })
  })

  it('returns an error instead of throwing', async () => {
    expect(await requestPaynowQr(null, 'secret')).toEqual({ state: 'error', reason: 'stripe_not_loaded' })
    expect(await requestPaynowQr(makeStripe({ confirm: { error: { type: 'api_error' } } }), 'secret')).toEqual({
      state: 'error',
      reason: 'api_error',
    })
    expect(await requestPaynowQr(makeStripe({ confirm: {} }), 'secret')).toEqual({
      state: 'error',
      reason: 'qr_missing',
    })
    const broken = { confirmPayNowPayment: vi.fn(async () => Promise.reject(new TypeError('x'))) }
    expect(await requestPaynowQr(broken, 'secret')).toEqual({ state: 'error', reason: 'TypeError' })
  })
})

describe('drawQrPng', () => {
  function fakeDocument(url = PNG) {
    const context = { fillRect: vi.fn() }
    const canvas = { getContext: () => context, toDataURL: () => url }
    return { context, canvas, createElement: () => canvas }
  }

  it('draws a large square picture with a white border', () => {
    const doc = fakeDocument()
    expect(drawQrPng('paynow-text', doc)).toBe(PNG)
    expect(doc.canvas.width).toBe(doc.canvas.height)
    expect(doc.canvas.width).toBeGreaterThan(900)
    const [background, ...modules] = doc.context.fillRect.mock.calls
    expect(background).toEqual([0, 0, doc.canvas.width, doc.canvas.height])
    const scale = modules[0][2]
    expect(Math.min(...modules.map(([x]) => x))).toBe(scale * 4)
    expect(Math.min(...modules.map(([, y]) => y))).toBe(scale * 4)
  })

  it('returns null when there is nothing to draw or no way to draw it', () => {
    expect(drawQrPng('')).toBeNull()
    expect(drawQrPng('text', { createElement: () => ({ getContext: () => null }) })).toBeNull()
    expect(drawQrPng('text', fakeDocument('data:,'))).toBeNull()
    expect(
      drawQrPng('text', {
        createElement: () => {
          throw new Error('blocked')
        },
      }),
    ).toBeNull()
  })
})

describe('saveQrPng', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)'

  beforeEach(() => {
    vi.useFakeTimers()
    URL.createObjectURL = vi.fn(() => 'blob:qr')
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => {
    vi.useRealTimers()
    delete URL.createObjectURL
    delete URL.revokeObjectURL
  })

  it.each([
    ['iPhone', { userAgent: IPHONE }],
    ['iPad', { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 }],
  ])('opens the share sheet on %s with only the PNG, straight from the tap', async (_, device) => {
    const share = vi.fn(async () => {})
    const saving = saveQrPng(PNG, { nav: { ...device, canShare: () => true, share } })
    // Already called, before anything was awaited.
    expect(share).toHaveBeenCalledOnce()
    expect(await saving).toBe('shared')
    const payload = share.mock.calls[0][0]
    expect(Object.keys(payload)).toEqual(['files'])
    expect(payload.files[0]).toMatchObject({ name: 'trykai-paynow-qr.png', type: 'image/png' })
    expect(await payload.files[0].text()).toBe('png-bytes')
  })

  it('tells a closed share sheet apart from a failure', async () => {
    const nav = (name) => ({
      userAgent: IPHONE,
      canShare: () => true,
      share: async () => {
        throw Object.assign(new Error('x'), { name })
      },
    })
    expect(await saveQrPng(PNG, { nav: nav('AbortError') })).toBe('cancelled')
    expect(await saveQrPng(PNG, { nav: nav('NotAllowedError') })).toBe('failed')
    expect(await saveQrPng(PNG, { nav: { userAgent: IPHONE } })).toBe('failed')
  })

  it.each([
    ['Android', { userAgent: 'Mozilla/5.0 (Linux; Android 16)', canShare: () => true, share: vi.fn() }],
    ['a Mac', { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 }],
  ])('downloads the PNG on %s', async (_, nav) => {
    let clicked
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      clicked = { href: this.href, download: this.download }
    })
    expect(await saveQrPng(PNG, { nav })).toBe('downloaded')
    expect(clicked).toEqual({ href: 'blob:qr', download: 'trykai-paynow-qr.png' })
    expect(URL.createObjectURL.mock.calls[0][0].type).toBe('image/png')
    expect(document.querySelector('a[download]')).toBeNull()
    vi.runAllTimers()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:qr')
    click.mockRestore()
  })
})

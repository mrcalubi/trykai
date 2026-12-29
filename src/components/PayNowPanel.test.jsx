import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Sentry from '@sentry/react'
import PayNowPanel from './PayNowPanel'
import { drawQrPng, saveQrPng } from '../lib/paynowQr'

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }))
vi.mock('../lib/paynowQr', async (original) => ({
  ...(await original()),
  drawQrPng: vi.fn(),
  saveQrPng: vi.fn(),
}))

const PNG = 'data:image/png;base64,cG5n'
const QR_INTENT = {
  status: 'requires_action',
  next_action: { paynow_display_qr_code: { data: 'paynow-text', image_url_png: 'https://stripe.test/qr.png' } },
}

function renderPanel({ confirm = { paymentIntent: QR_INTENT }, retrieve = { paymentIntent: QR_INTENT }, ...overrides } = {}) {
  const stripe = {
    confirmPayNowPayment: vi.fn(async () => confirm),
    retrievePaymentIntent: vi.fn(async () => retrieve),
  }
  const props = {
    stripePromise: Promise.resolve(stripe),
    clientSecret: 'cs_secret',
    totalAmount: 4947,
    onPaid: vi.fn(),
    onTimedOut: vi.fn(),
    onPayByCard: vi.fn(async () => true),
    onStartAgain: vi.fn(),
    ...overrides,
  }
  const utils = render(
    <StrictMode>
      <PayNowPanel {...props} />
    </StrictMode>,
  )
  return { ...utils, props, stripe, user: userEvent.setup() }
}

const qrImage = () => screen.findByRole('img', { name: 'PayNow QR code' })
// What the browser does when the guest comes back from their bank app.
const comeBack = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')))

describe('PayNowPanel', () => {
  beforeEach(() => {
    vi.mocked(Sentry.captureException).mockClear()
    vi.mocked(drawQrPng).mockReset().mockImplementation((text) => (text ? PNG : null))
    vi.mocked(saveQrPng).mockReset().mockResolvedValue('shared')
  })

  it('starts PayNow once and shows our own picture of the QR', async () => {
    const { stripe } = renderPanel()
    expect(await qrImage()).toHaveAttribute('src', PNG)
    expect(drawQrPng).toHaveBeenCalledWith('paynow-text')
    expect(stripe.confirmPayNowPayment).toHaveBeenCalledOnce()
  })

  it('saves the picture, and says what to do when it may not be in the gallery', async () => {
    const { user } = renderPanel()
    await qrImage()

    await user.click(screen.getByRole('button', { name: 'Save QR' }))
    expect(saveQrPng).toHaveBeenCalledWith(PNG)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    vi.mocked(saveQrPng).mockResolvedValue('downloaded')
    await user.click(screen.getByRole('button', { name: 'Save QR' }))
    expect(await screen.findByText(/^Saved\. Not in your photos/)).toBeInTheDocument()

    vi.mocked(saveQrPng).mockResolvedValue('failed')
    await user.click(screen.getByRole('button', { name: 'Save QR' }))
    expect(await screen.findByText(/^That didn't save/)).toBeInTheDocument()
    expect(Sentry.captureException).toHaveBeenCalledOnce()
  })

  it("falls back to Stripe's picture and a screenshot when it cannot draw one", async () => {
    vi.mocked(drawQrPng).mockReturnValue(null)
    renderPanel()
    expect(await qrImage()).toHaveAttribute('src', 'https://stripe.test/qr.png')
    expect(screen.queryByRole('button', { name: 'Save QR' })).not.toBeInTheDocument()
    expect(screen.getByText(/Take a screenshot, then pick it/)).toBeInTheDocument()
  })

  it.each(['succeeded', 'processing'])('moves on once when the guest comes back and it is %s', async (status) => {
    const { stripe, props } = renderPanel()
    await qrImage()
    expect(props.onPaid).not.toHaveBeenCalled()

    stripe.retrievePaymentIntent.mockResolvedValue({ paymentIntent: { status } })
    await comeBack()
    await comeBack()
    await waitFor(() => expect(props.onPaid).toHaveBeenCalledWith(status))
    expect(props.onPaid).toHaveBeenCalledOnce()
  })

  it('keeps checking on its own while the page is open', async () => {
    vi.useFakeTimers()
    try {
      const { stripe } = renderPanel()
      await act(async () => vi.advanceTimersByTimeAsync(0))
      await act(async () => vi.advanceTimersByTimeAsync(6100))
      expect(stripe.retrievePaymentIntent).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks again when the guest comes back, even if an earlier check froze', async () => {
    const { stripe, props } = renderPanel()
    await qrImage()
    stripe.retrievePaymentIntent.mockReturnValue(new Promise(() => {}))
    await comeBack()
    stripe.retrievePaymentIntent.mockResolvedValue({ paymentIntent: { status: 'succeeded' } })
    await comeBack()
    await waitFor(() => expect(props.onPaid).toHaveBeenCalledOnce())
  })

  it('keeps the QR up when a check fails', async () => {
    const { stripe } = renderPanel()
    await qrImage()
    stripe.retrievePaymentIntent.mockRejectedValue(new Error('offline'))
    await comeBack()
    stripe.retrievePaymentIntent.mockResolvedValue({ error: { type: 'api_connection_error' } })
    await comeBack()
    expect(await qrImage()).toBeInTheDocument()
  })

  it('offers a new QR for the same payment when the old one expires', async () => {
    const { stripe, user } = renderPanel()
    await qrImage()
    stripe.retrievePaymentIntent.mockResolvedValue({ paymentIntent: { status: 'requires_payment_method' } })
    await comeBack()

    expect(await screen.findByText('This QR has expired. You have not been charged.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Get a new QR' }))
    expect(await qrImage()).toBeInTheDocument()
    expect(stripe.confirmPayNowPayment).toHaveBeenCalledTimes(2)
  })

  it('says so when the checkout was closed, and starts again', async () => {
    const { stripe, props, user } = renderPanel()
    await qrImage()
    stripe.retrievePaymentIntent.mockResolvedValue({ paymentIntent: { status: 'canceled' } })
    await comeBack()

    await user.click(await screen.findByRole('button', { name: 'Start again' }))
    expect(props.onTimedOut).toHaveBeenCalledOnce()
    expect(props.onStartAgain).toHaveBeenCalledOnce()
  })

  it('can try again after an error, and never reports the secret or the QR', async () => {
    const { stripe, user } = renderPanel({ confirm: { error: { type: 'api_error' } }, retrieve: {} })
    expect(await screen.findByText(/We couldn't load your PayNow QR/)).toBeInTheDocument()
    const [error, context] = vi.mocked(Sentry.captureException).mock.calls[0]
    expect(`${error.message}${JSON.stringify(context)}`).not.toMatch(/cs_secret|paynow-text/)

    stripe.confirmPayNowPayment.mockResolvedValue({ paymentIntent: QR_INTENT })
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await qrImage()).toBeInTheDocument()
  })

  it('shows the error when Stripe itself did not load', async () => {
    renderPanel({ stripePromise: Promise.reject(new Error('blocked')) })
    expect(await screen.findByText(/We couldn't load your PayNow QR/)).toBeInTheDocument()
  })

  it('stops checking while switching to card, so closing the payment is not a time-out', async () => {
    let finish
    const { stripe, props, user } = renderPanel({
      onPayByCard: vi.fn(() => new Promise((resolve) => (finish = resolve))),
    })
    await qrImage()
    await user.click(screen.getByRole('button', { name: 'Pay by card instead' }))
    stripe.retrievePaymentIntent.mockResolvedValue({ paymentIntent: { status: 'canceled' } })
    await comeBack()
    expect(props.onTimedOut).not.toHaveBeenCalled()

    await act(async () => finish(false))
    expect(screen.getByText("That didn't work. Please try again.")).toBeInTheDocument()
  })

  it('does nothing after the guest leaves', async () => {
    let answer
    const { props, stripe, unmount } = renderPanel()
    await qrImage()
    stripe.retrievePaymentIntent.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await comeBack()
    unmount()
    await act(async () => answer({ paymentIntent: { status: 'succeeded' } }))
    expect(props.onPaid).not.toHaveBeenCalled()
  })
})

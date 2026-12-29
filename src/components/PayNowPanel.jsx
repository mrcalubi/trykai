import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Sentry from '@sentry/react'
import FormattedPrice from './FormattedPrice'
import WaitingState from './WaitingState'
import Button from './ui/Button'
import { PAYNOW_QR_POLL_MS, drawQrPng, paynowOutcome, requestPaynowQr, saveQrPng } from '../lib/paynowQr'

// Never send the QR text or the client secret: both can be used to pay.
function report(message, reason) {
  Sentry.captureException(new Error(message), { tags: { area: 'paynow-qr' }, extra: { reason } })
}

const SAVE_NOTES = {
  downloaded: 'Saved. Not in your photos? Take a screenshot instead.',
  failed: "That didn't save. Take a screenshot instead.",
}

/**
 * The PayNow step of checkout: our own QR instead of Stripe's pop-up, so it
 * saves as a picture. It only ever watches the payment. The webhook is still
 * the one thing that confirms a booking.
 *
 * onPayByCard returns false when the unpaid booking could not be closed.
 */
export default function PayNowPanel({
  stripePromise,
  clientSecret,
  totalAmount,
  onPaid,
  onTimedOut,
  onPayByCard,
  onStartAgain,
}) {
  const [view, setView] = useState({ state: 'loading' })
  const [saveNote, setSaveNote] = useState('')
  const [switching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState('')
  const mounted = useRef(false)
  const started = useRef(false)
  const callbacks = useRef({ onPaid, onTimedOut })

  useEffect(() => {
    callbacks.current = { onPaid, onTimedOut }
  }, [onPaid, onTimedOut])

  const show = useCallback((result) => {
    // The guest may have left checkout while Stripe was answering.
    if (!mounted.current) return
    setView(result)
    if (result.state === 'paid') callbacks.current.onPaid(result.status)
    if (result.state === 'timedOut') callbacks.current.onTimedOut()
    if (result.state === 'error') report('paynow_qr_failed', result.reason)
  }, [])

  const load = useCallback(
    async (options) => {
      const stripe = await Promise.resolve(stripePromise).catch(() => null)
      show(await requestPaynowQr(stripe, clientSecret, options))
    },
    [stripePromise, clientSecret, show],
  )

  useEffect(() => {
    mounted.current = true
    // Once only: a second confirm would start PayNow twice on one payment.
    if (!started.current) {
      started.current = true
      void load()
    }
    return () => {
      mounted.current = false
    }
  }, [load])

  // Paused while switching to card: that closes this payment on purpose, which
  // would otherwise read as a time-out.
  const waitingForPayment = view.state === 'qr' && !switching

  useEffect(() => {
    if (!waitingForPayment) return undefined
    let stopped = false
    let checking = false

    async function check() {
      if (stopped || document.visibilityState === 'hidden') return
      checking = true
      try {
        const stripe = await stripePromise
        const { paymentIntent } = await stripe.retrievePaymentIntent(clientSecret)
        if (stopped || !paymentIntent) return
        const result = paynowOutcome(paymentIntent)
        if (result.state === 'qr' || result.state === 'waiting') return
        stopped = true
        show(result)
      } catch {
        // Weak signal, or the guest is in their bank app. The next check covers it.
      } finally {
        checking = false
      }
    }

    const timer = window.setInterval(() => {
      if (!checking) void check()
    }, PAYNOW_QR_POLL_MS)
    // Back from the bank app: look straight away, even if an earlier check never
    // answered. Phones can freeze one when the guest switches apps.
    document.addEventListener('visibilitychange', check)
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [waitingForPayment, stripePromise, clientSecret, show])

  const qrText = view.qr?.data
  const png = useMemo(() => drawQrPng(qrText), [qrText])

  function retry() {
    setSaveNote('')
    setSwitchError('')
    setView({ state: 'loading' })
    void load({ retry: true })
  }

  async function handleSave() {
    const result = await saveQrPng(png)
    if (result === 'failed') report('paynow_qr_save_failed', 'save')
    setSaveNote(SAVE_NOTES[result] ?? '')
  }

  async function handlePayByCard() {
    setSwitchError('')
    setSwitching(true)
    const switched = await onPayByCard()
    if (!mounted.current) return
    setSwitching(false)
    if (switched === false) setSwitchError("That didn't work. Please try again.")
  }

  if (view.state === 'loading') return <WaitingState title="Getting your PayNow QR" />

  if (view.state === 'paid') {
    return <WaitingState title="Confirming your payment" message="Please keep this page open." />
  }

  if (view.state === 'timedOut') {
    return (
      <div className="paynow-panel">
        <p className="error-message" role="alert">
          This checkout timed out. You have not been charged.
        </p>
        <Button className="paynow-panel__button" onClick={onStartAgain}>
          Start again
        </Button>
      </div>
    )
  }

  const payByCard = (
    <>
      <button type="button" className="paynow-panel__card" disabled={switching} onClick={handlePayByCard}>
        Pay by card instead
      </button>
      {switchError ? (
        <p className="error-message" role="alert">
          {switchError}
        </p>
      ) : null}
    </>
  )

  if (view.state !== 'qr') {
    return (
      <div className="paynow-panel">
        <p className="error-message" role="alert">
          {view.state === 'expired'
            ? 'This QR has expired. You have not been charged.'
            : "We couldn't load your PayNow QR. You have not been charged."}
        </p>
        <Button className="paynow-panel__button" disabled={switching} onClick={retry}>
          {view.state === 'expired' ? 'Get a new QR' : 'Try again'}
        </Button>
        {payByCard}
      </div>
    )
  }

  return (
    <div className="paynow-panel">
      <h4 className="paynow-panel__title">
        Pay <FormattedPrice cents={totalAmount} /> with PayNow
      </h4>
      <p className="paynow-panel__text">Scan with your bank app.</p>
      <img
        src={png ?? view.qr.imageUrl}
        alt="PayNow QR code"
        className="paynow-panel__qr"
        width={240}
        height={240}
      />
      {png ? (
        <Button className="paynow-panel__button" onClick={handleSave}>
          Save QR
        </Button>
      ) : null}
      {saveNote ? (
        <p className="paynow-panel__text" role="status">
          {saveNote}
        </p>
      ) : null}
      <p className="paynow-panel__text">
        On this phone? {png ? 'Save the QR' : 'Take a screenshot'}, then pick it from your photos in
        your bank app.
      </p>
      <p className="paynow-panel__small">
        Your bank will show Stripe Payments Singapore. Come back here after you pay.
      </p>
      {payByCard}
    </div>
  )
}

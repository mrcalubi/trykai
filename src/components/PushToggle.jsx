import { useEffect, useState } from 'react'
import Button from './ui/Button'
import { currentPushSubscription, disablePush, enablePush, pushAvailability } from '../lib/webPush'

/** Settings card: notifications for new messages on this device. */
export default function PushToggle() {
  const [availability] = useState(() => pushAvailability())
  const [enabled, setEnabled] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (availability !== 'ready') return undefined
    let cancelled = false
    void currentPushSubscription()
      .then((subscription) => {
        if (!cancelled) setEnabled(Boolean(subscription))
      })
      .catch(() => {
        if (!cancelled) setEnabled(false)
      })
    return () => {
      cancelled = true
    }
  }, [availability])

  if (availability === 'unsupported') return null

  async function toggle() {
    setBusy(true)
    setError('')
    const result = enabled ? await disablePush() : await enablePush()
    setBusy(false)
    if (result.error) {
      setError(result.error)
      return
    }
    setEnabled(!enabled)
  }

  return (
    <section className="edit-card" aria-labelledby="settings-push-heading">
      <h2 id="settings-push-heading" className="edit-card__title">
        Notifications on this device
      </h2>
      {availability === 'needs-install' ? (
        <p className="edit-card__hint">
          On iPhone, add TryKai to your Home Screen first (Share, then Add to Home Screen). Open it from there and
          turn notifications on here.
        </p>
      ) : availability === 'blocked' ? (
        <p className="edit-card__hint">
          Notifications are blocked for TryKai in this browser. Allow them in your browser settings to get new
          messages here.
        </p>
      ) : (
        <>
          <p className="edit-card__hint">
            {enabled
              ? 'On. New messages pop up on this device, as well as by email.'
              : 'Get a notification on this device when someone messages you. Emails still come as usual.'}
          </p>
          {error ? <p className="error-message">{error}</p> : null}
          <div className="settings-telegram__actions">
            <Button
              variant="secondary"
              onClick={toggle}
              loading={busy}
              loadingLabel={enabled ? 'Turning off' : 'Turning on'}
              disabled={enabled === null}
            >
              {enabled ? 'Turn off' : 'Turn on'}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

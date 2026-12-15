import { useState } from 'react'
import { hostRequestLine, requestTimeLabel } from '../lib/dateRequests'

/**
 * Hosting: guests asking for a date on one listing (00070). Accept on a time
 * opens it as a session for everyone and tells the guest to book; Decline
 * tells them those times don't work.
 */
export default function HostDateRequests({ requests, typeNameById, locationNameById, onAccept, onDecline }) {
  const [busy, setBusy] = useState('')
  const [errors, setErrors] = useState({})

  if (!requests?.length) return null

  async function run(row, key, action) {
    setBusy(key)
    setErrors((prev) => ({ ...prev, [row.id]: '' }))
    const result = await action()
    setBusy('')
    if (result?.error) setErrors((prev) => ({ ...prev, [row.id]: result.error }))
  }

  const count = requests.length
  return (
    <section className="host-requests" aria-label="Date requests">
      <p className="host-requests__title">
        {count === 1 ? 'A guest asked for a date' : `${count} guests asked for dates`}
      </p>
      <ul className="host-requests__list">
        {requests.map((row) => (
          <li key={row.id} className="host-requests__item">
            <p className="host-requests__who">{hostRequestLine(row, { typeNameById, locationNameById })}</p>
            <ul className="host-requests__times">
              {row.options.map((iso) => {
                const label = requestTimeLabel(iso)
                const key = `${row.id}|${iso}`
                return (
                  <li key={iso} className="host-requests__time">
                    <span>{label}</span>
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      aria-label={`Accept ${label}`}
                      disabled={Boolean(busy)}
                      onClick={() => run(row, key, () => onAccept(row, iso))}
                    >
                      {busy === key ? 'Opening…' : 'Accept'}
                    </button>
                  </li>
                )
              })}
            </ul>
            <button
              type="button"
              className="keen-panel__link host-requests__decline"
              disabled={Boolean(busy)}
              onClick={() => run(row, `${row.id}|decline`, () => onDecline(row))}
            >
              {busy === `${row.id}|decline` ? 'Declining…' : row.options.length > 1 ? "Can't do any of these" : "Can't do this"}
            </button>
            {errors[row.id] ? <p className="error-message">{errors[row.id]}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

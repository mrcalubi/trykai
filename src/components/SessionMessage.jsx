import { useState } from 'react'
import Button from './ui/Button'
import { CONTACT_NOTE, MESSAGE_MAX_LENGTH, messageSession, sharesContact } from '../lib/messages'

/**
 * Host: one message to every booking on a session ("running late", "venue
 * change"). It lands in each booking's own conversation.
 */
export default function SessionMessage({ sessionId, bookingCount }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  if (!sessionId || bookingCount < 1) return null

  async function send(event) {
    event.preventDefault()
    const body = draft.trim()
    if (!body) return
    setSending(true)
    setError('')
    const result = await messageSession(sessionId, body)
    setSending(false)
    if (result.error) {
      setError(result.error)
      return
    }
    setDraft('')
    setOpen(false)
    setDone(
      result.skipped
        ? `Sent to ${result.sent} of ${result.sent + result.skipped} bookings.`
        : `Sent to ${result.sent === 1 ? 'your guest' : `all ${result.sent} bookings`}.`,
    )
  }

  if (!open) {
    return (
      <div className="session-message">
        <button
          type="button"
          className="host-guest__message"
          onClick={() => {
            setOpen(true)
            setDone('')
          }}
        >
          Message everyone on this session
        </button>
        {done ? (
          <p className="session-message__done" role="status">
            {done}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <form className="session-message session-message--open" onSubmit={send}>
      <label className="session-message__label" htmlFor="session-message-input">
        Message everyone on this session
      </label>
      <textarea
        id="session-message-input"
        className="thread-composer__input"
        rows={3}
        maxLength={MESSAGE_MAX_LENGTH}
        placeholder="Running 10 minutes late, or a change of plan"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      {sharesContact(draft) ? <p className="thread-composer__note">{CONTACT_NOTE}</p> : null}
      <p className="session-message__hint">
        Each booking gets it in their own conversation with you, by email too.
      </p>
      {error ? <p className="error-message">{error}</p> : null}
      <div className="thread-report__actions">
        <Button type="submit" loading={sending} loadingLabel="Sending" disabled={!draft.trim()}>
          Send to {bookingCount === 1 ? '1 booking' : `${bookingCount} bookings`}
        </Button>
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { IMAGE_ACCEPT } from '../lib/reviewPhotos'
import Button from '../components/ui/Button'
import Icon from '../components/ui/Icon'
import PageLoader from '../components/PageLoader'
import {
  CONTACT_BEFORE_BOOKING,
  CONTACT_NOTE,
  MESSAGE_COUNTDOWN_FROM,
  MESSAGE_MAX_LENGTH,
  THREAD_POLL_MS,
  closedLine,
  formatMessageTime,
  formatSessionWhen,
  loadThread,
  messagePhotoUrl,
  threadHref,
  notifyMessagesRead,
  otherPartyLabel,
  quickReplies,
  reportMessage,
  sendMessage,
  senderName,
  senderRole,
  sharesContact,
  uploadMessagePhoto,
} from '../lib/messages'

function MessagePhoto({ path }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let cancelled = false
    void messagePhotoUrl(path).then((value) => {
      if (!cancelled) setUrl(value)
    })
    return () => {
      cancelled = true
    }
  }, [path])
  if (!url) return <span className="thread-msg__photo thread-msg__photo--loading" aria-label="Loading photo" />
  return (
    <a href={url} target="_blank" rel="noreferrer" className="thread-msg__photo-link">
      <img src={url} alt="Photo sent in this conversation" className="thread-msg__photo" />
    </a>
  )
}

function ReportControl({ message, onReported }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  if (message.reported) return <p className="thread-msg__reported">Reported. The TryKai team will take a look.</p>

  if (!open) {
    return (
      <button type="button" className="thread-msg__report" onClick={() => setOpen(true)}>
        Report
      </button>
    )
  }

  async function submit() {
    setSending(true)
    setError('')
    const result = await reportMessage(message.id, reason.trim())
    setSending(false)
    if (result.error) {
      setError(result.error)
      return
    }
    onReported(message.id)
  }

  return (
    <div className="thread-report">
      <label className="thread-report__label" htmlFor={`report-${message.id}`}>
        Report this message to TryKai? Tell us what happened (optional).
      </label>
      <textarea
        id={`report-${message.id}`}
        className="thread-report__input"
        rows={2}
        maxLength={300}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {error ? <p className="error-message">{error}</p> : null}
      <div className="thread-report__actions">
        <Button variant="secondary" loading={sending} loadingLabel="Sending report" onClick={submit}>
          Send report
        </Button>
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function MessageList({ thread, onReported }) {
  const messages = thread.messages ?? []
  // Questions asked before booking (00073), shown to the host and whoever asked them.
  const earlier = thread.kind !== 'inquiry' && Array.isArray(thread.earlier) ? thread.earlier : []
  if (messages.length === 0 && earlier.length === 0) {
    return (
      <p className="thread__empty">
        No messages yet. Say hi, ask a question, or let them know if you&apos;re running late.
      </p>
    )
  }

  function renderMessage(message, index, list) {
    const mine = message.sender_id === thread.me
    const previous = list[index - 1]
    const showName = !previous || previous.sender_id !== message.sender_id
    const role = senderRole(thread, message.sender_id)
    return (
      <li key={message.id} className={`thread-msg${mine ? ' thread-msg--mine' : ''}`}>
        {showName ? (
          <p className="thread-msg__name">
            {senderName(thread, message.sender_id)}
            {role === 'host' && !mine ? <span className="thread-msg__role">Host</span> : null}
          </p>
        ) : null}
        <div className="thread-msg__bubble">
          {message.image_path ? <MessagePhoto path={message.image_path} /> : null}
          {message.body ? <p className="thread-msg__body">{message.body}</p> : null}
        </div>
        <p className="thread-msg__meta">
          <time dateTime={message.created_at}>{formatMessageTime(message.created_at)}</time>
          {message.broadcast ? ' · Sent to everyone on this session' : ''}
          {message.welcome === 'auto' ? ' · Automatic welcome' : message.welcome ? ' · Welcome message' : ''}
        </p>
        {!mine && thread.role !== 'admin' && message.welcome !== 'auto' ? <ReportControl message={message} onReported={onReported} /> : null}
        {mine || thread.role === 'admin' ? (
          message.reported ? <p className="thread-msg__reported">Reported</p> : null
        ) : null}
      </li>
    )
  }

  return (
    <ol className="thread__list">
      {earlier.length ? (
        <li className="thread__divider">
          <span>Questions before booking</span>
        </li>
      ) : null}
      {earlier.map(renderMessage)}
      {earlier.length ? (
        <li className="thread__divider">
          <span>Booking confirmed</span>
        </li>
      ) : null}
      {messages.map(renderMessage)}
    </ol>
  )
}

function Composer({ thread, onSent }) {
  const [draft, setDraft] = useState('')
  const [photo, setPhoto] = useState(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef(null)
  const beforeBooking = thread.kind === 'inquiry'
  const threadId = beforeBooking ? thread.inquiry?.id : thread.booking?.id
  const tooLong = draft.length > MESSAGE_MAX_LENGTH
  const blockedContact = beforeBooking && sharesContact(draft)
  const quick = beforeBooking ? [] : quickReplies(thread.role, thread.booking)

  async function send(value) {
    const body = value.trim()
    if ((!body && !photo) || body.length > MESSAGE_MAX_LENGTH || sending || photoBusy) return
    if (beforeBooking && sharesContact(body)) return
    setSending(true)
    setError('')
    const result = await sendMessage({
      kind: beforeBooking ? 'inquiry' : 'booking',
      threadId,
      body,
      imagePath: photo?.path ?? null,
    })
    setSending(false)
    if (result.error) {
      setError(result.error)
      return
    }
    setDraft('')
    setPhoto(null)
    onSent(result.message, result.bookingId)
  }

  async function pickPhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setPhotoBusy(true)
    setError('')
    const result = await uploadMessagePhoto(file)
    setPhotoBusy(false)
    if (result.error) {
      setError(result.error)
      return
    }
    setPhoto({ path: result.path, preview: URL.createObjectURL?.(file) ?? '' })
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void send(draft)
    }
  }

  return (
    <form
      className="thread-composer"
      onSubmit={(event) => {
        event.preventDefault()
        void send(draft)
      }}
    >
      {quick.length ? (
        <div className="thread-composer__quick" aria-label="Quick messages">
          {quick.map((line) => (
            <button key={line} type="button" className="chip" disabled={sending} onClick={() => send(line)}>
              {line}
            </button>
          ))}
        </div>
      ) : null}
      <label className="visually-hidden" htmlFor="thread-message">
        Message
      </label>
      <textarea
        id="thread-message"
        className="thread-composer__input"
        rows={3}
        placeholder={beforeBooking ? 'Ask about the session' : 'Write a message'}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      {photo ? (
        <div className="thread-composer__photo">
          {photo.preview ? <img src={photo.preview} alt="Photo to send" /> : <span>Photo added</span>}
          <button type="button" className="btn btn--ghost" onClick={() => setPhoto(null)}>
            Remove photo
          </button>
        </div>
      ) : null}
      {blockedContact ? (
        <p className="thread-composer__note thread-composer__note--block" role="alert">
          {CONTACT_BEFORE_BOOKING}
        </p>
      ) : !beforeBooking && sharesContact(draft) ? (
        <p className="thread-composer__note">{CONTACT_NOTE}</p>
      ) : null}
      {draft.length >= MESSAGE_COUNTDOWN_FROM ? (
        <p className={`thread-composer__count${tooLong ? ' thread-composer__count--over' : ''}`} aria-live="polite">
          {MESSAGE_MAX_LENGTH - draft.length} characters left
        </p>
      ) : null}
      {error ? <p className="error-message">{error}</p> : null}
      <div className="thread-composer__actions">
        {/* No photos before booking: one can show a phone number. */}
        {beforeBooking ? null : (
          <input
            ref={fileRef}
            type="file"
            accept={IMAGE_ACCEPT}
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Choose a photo"
            onChange={pickPhoto}
          />
        )}
        {photo || beforeBooking ? null : (
          <button
            type="button"
            className="btn btn--ghost thread-composer__attach"
            disabled={photoBusy || sending}
            onClick={() => fileRef.current?.click()}
          >
            {photoBusy ? 'Adding photo…' : 'Add a photo'}
          </button>
        )}
        <Button
          type="submit"
          loading={sending}
          loadingLabel="Sending"
          disabled={(!draft.trim() && !photo) || tooLong || blockedContact || photoBusy}
        >
          Send
        </Button>
      </div>
    </form>
  )
}

/**
 * One conversation: a booking's at /messages/:bookingId, or a question before
 * booking at /messages/ask/:inquiryId (kind="inquiry").
 */
export default function MessageThreadPage({ kind = 'booking' }) {
  const { bookingId, inquiryId } = useParams()
  const navigate = useNavigate()
  const threadKey = kind === 'inquiry' ? inquiryId : bookingId
  const [thread, setThread] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const seenCount = useRef(-1)
  const endRef = useRef(null)

  const refresh = useCallback(async () => {
    const result = await loadThread(kind, threadKey)
    if (result.error) {
      // Keep showing what we have if a background refresh fails.
      setThread((current) => {
        if (!current || result.missing) setError(result.error)
        return result.missing ? null : current
      })
      setLoading(false)
      return
    }
    setError('')
    // A question conversation that joined a booking carries on there (00073).
    if (result.thread.kind === 'inquiry' && result.thread.booking_id) {
      navigate(threadHref('booking', result.thread.booking_id), { replace: true })
      return
    }
    setThread(result.thread)
    setLoading(false)
    const count = result.thread.messages?.length ?? 0
    if (count !== seenCount.current) {
      seenCount.current = count
      notifyMessagesRead()
    }
  }, [kind, threadKey, navigate])

  useEffect(() => {
    let timer = null
    let cancelled = false
    function tick() {
      if (cancelled) return
      if (document.visibilityState !== 'hidden') void refresh()
      timer = setTimeout(tick, THREAD_POLL_MS)
    }
    void Promise.resolve().then(tick)
    function onVisible() {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  const messageCount = thread?.messages?.length ?? 0
  useEffect(() => {
    if (messageCount) endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messageCount])

  function handleSent(message, movedToBooking) {
    if (movedToBooking && thread?.kind === 'inquiry') {
      navigate(threadHref('booking', movedToBooking), { replace: true })
      return
    }
    setThread((current) =>
      current && !current.messages.some((item) => item.id === message.id)
        ? { ...current, messages: [...current.messages, message] }
        : current,
    )
  }

  function handleReported(messageId) {
    const mark = (list) => list?.map((item) => (item.id === messageId ? { ...item, reported: true } : item))
    setThread((current) =>
      current ? { ...current, messages: mark(current.messages), earlier: mark(current.earlier) } : current,
    )
  }

  if (loading) return <PageLoader />

  if (!thread) {
    return (
      <div className="page page--narrow thread-page">
        <Link to="/messages" className="thread-page__back">
          <Icon name="chevron-left" size={20} strokeWidth={2.2} />
          Messages
        </Link>
        <p className="empty-state">{error || "This conversation isn't available."}</p>
      </div>
    )
  }

  const inquiry = thread.kind === 'inquiry' ? (thread.inquiry ?? {}) : null
  const booking = thread.booking ?? {}
  const closed = closedLine(thread)
  const bookingLink = inquiry
    ? `/listings/${encodeURIComponent(inquiry.listing_id)}`
    : thread.role === 'host'
      ? `/hosting?session=${encodeURIComponent(booking.session_id)}`
      : thread.role === 'admin'
        ? '/admin/bookings'
        : `/bookings/${encodeURIComponent(booking.id)}`
  const bookingLinkLabel = inquiry
    ? 'View listing'
    : thread.role === 'host'
      ? 'View session'
      : thread.role === 'admin'
        ? 'Admin bookings'
        : 'View booking'
  const subLine = inquiry
    ? [inquiry.listing_title, 'Question before booking']
    : [booking.listing_title, booking.starts_at ? formatSessionWhen(booking.starts_at) : null]

  return (
    <div className="page page--narrow thread-page">
      <Link to="/messages" className="thread-page__back">
        <Icon name="chevron-left" size={20} strokeWidth={2.2} />
        Messages
      </Link>
      <header className="thread-page__head">
        <h1 className="thread-page__title">{otherPartyLabel(thread) || subLine[0]}</h1>
        <p className="thread-page__sub">{subLine.filter(Boolean).join(' · ')}</p>
        <Link to={bookingLink} className="thread-page__booking-link">
          {bookingLinkLabel}
        </Link>
      </header>

      {error ? <p className="error-message">{error}</p> : null}
      <MessageList thread={thread} onReported={handleReported} />

      {closed ? (
        <p className="thread-page__closed">
          {closed}
          {inquiry && thread.status === 'closed' && thread.role === 'asker' ? (
            <>
              {' '}
              <Link to={`/messages/ask?listing=${encodeURIComponent(inquiry.listing_id)}`}>Ask again</Link>
            </>
          ) : null}
        </p>
      ) : (
        <Composer thread={thread} onSent={handleSent} />
      )}
      <div ref={endRef} />
      <p className="thread-page__hint">
        {inquiry
          ? 'Book and pay on TryKai so you are covered. TryKai may read messages to help with a problem or a report.'
          : 'Messages are for this booking. TryKai may read them to help with a problem or a report.'}
      </p>
    </div>
  )
}

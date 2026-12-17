import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Button from '../components/ui/Button'
import PageLoader from '../components/PageLoader'
import { CONTACT_BEFORE_BOOKING, MESSAGE_MAX_LENGTH, askHost, loadAskInfo, sharesContact, threadHref } from '../lib/messages'

const STARTERS = ['Is this OK for complete beginners?', 'Can I bring a friend?', 'What should I wear or bring?']

/** A first question to a host before booking: /messages/ask?listing=<id>. */
export default function AskHostPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const listingId = params.get('listing') ?? ''
  const [info, setInfo] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void loadAskInfo(listingId).then((result) => {
      if (cancelled) return
      if (result.error) {
        setLoadError(result.error)
        setInfo({})
        return
      }
      // Booked this listing: questions carry on in the booking conversation (00073).
      if (result.info.booking_id) {
        navigate(threadHref('booking', result.info.booking_id), { replace: true })
        return
      }
      // An open conversation: go there. A closed one (30 quiet days): ask again here.
      if (result.info.inquiry_id && result.info.inquiry_open !== false) {
        navigate(threadHref('inquiry', result.info.inquiry_id), { replace: true })
        return
      }
      setInfo(result.info)
    })
    return () => {
      cancelled = true
    }
  }, [listingId, navigate])

  if (info === null) return <PageLoader />

  const blocked = sharesContact(draft)
  const tooLong = draft.length > MESSAGE_MAX_LENGTH
  const back = listingId ? `/listings/${encodeURIComponent(listingId)}` : '/'

  async function send(event) {
    event.preventDefault()
    const body = draft.trim()
    if (!body || blocked || tooLong) return
    setSending(true)
    setError('')
    const result = await askHost({ listingId, body })
    setSending(false)
    if (result.error) {
      setError(result.error)
      return
    }
    navigate(
      result.bookingId ? threadHref('booking', result.bookingId) : threadHref('inquiry', result.inquiryId),
      { replace: true },
    )
  }

  let unavailable = loadError
  if (!unavailable && info.own_listing) unavailable = 'This is your own listing.'
  if (!unavailable && !info.can_ask) unavailable = "This listing isn't taking questions right now."

  return (
    <div className="page page--narrow thread-page">
      <Link to={back} className="thread-page__back">
        Back to the listing
      </Link>
      {unavailable ? (
        <p className="empty-state">{unavailable}</p>
      ) : (
        <form className="ask-host" onSubmit={send}>
          <h1 className="thread-page__title">Ask {info.host_name} a question</h1>
          <p className="thread-page__sub">{info.listing_title}</p>
          {info.inquiry_id ? (
            <p className="session-message__hint">
              Your last question closed after 30 days without messages. Ask again and {info.host_name} sees the
              earlier messages too.
            </p>
          ) : null}
          <div className="thread-composer__quick" aria-label="Question ideas">
            {STARTERS.map((line) => (
              <button key={line} type="button" className="chip" onClick={() => setDraft(line)}>
                {line}
              </button>
            ))}
          </div>
          <label className="session-message__label" htmlFor="ask-message">
            Your question
          </label>
          <textarea
            id="ask-message"
            className="thread-composer__input"
            rows={4}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {blocked ? (
            <p className="thread-composer__note thread-composer__note--block" role="alert">
              {CONTACT_BEFORE_BOOKING}
            </p>
          ) : null}
          {tooLong ? <p className="thread-composer__count thread-composer__count--over">Up to 1,000 characters.</p> : null}
          {error ? <p className="error-message">{error}</p> : null}
          <p className="session-message__hint">
            {info.host_name} gets an email and replies here. You&apos;ll get an email when they do.
          </p>
          <div className="thread-composer__actions">
            <Button type="submit" loading={sending} loadingLabel="Sending" disabled={!draft.trim() || blocked || tooLong}>
              Send question
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}

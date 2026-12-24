import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import HeardAbout from './HeardAbout'
import Icon from './ui/Icon'
import { formatSessionDateTime } from '../lib/sessionDate'

const FOCUSABLE = 'a[href], button:not([disabled])'

/**
 * Full screen after paying: waiting for the payment, then "You're in!". It sits
 * over the Bookings tab, which does the checking (Bookings.jsx) and shows the
 * plain banner instead when a payment fails or takes too long.
 */
export default function BookingConfirmed({ confirmed, bookingId, booking = null, onClose }) {
  const screenRef = useRef(null)
  const titleRef = useRef(null)

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  // Moves focus when the words change, so a screen reader hears the news.
  useEffect(() => {
    titleRef.current?.focus()
  }, [confirmed])

  function onKeyDown(event) {
    if (event.key === 'Escape' && confirmed) {
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const nodes = [...screenRef.current.querySelectorAll(FOCUSABLE)]
    if (nodes.length === 0) {
      event.preventDefault()
      return
    }
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === titleRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const title = booking?.sessions?.listings?.title
  const startsAt = booking?.sessions?.starts_at

  return createPortal(
    <div
      ref={screenRef}
      className={`booked${confirmed ? ' booked--in' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="booked-title"
      onKeyDown={onKeyDown}
    >
      {confirmed ? (
        <button type="button" className="booked__close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      ) : null}
      <div className="booked__body">
        <img src="/trykai.png" alt="" className="booked__art" width="180" height="180" />
        <h1 id="booked-title" ref={titleRef} tabIndex={-1} className="booked__title">
          {confirmed ? "You're in!" : 'Saving your spot'}
        </h1>
        {confirmed ? (
          <>
            {title ? (
              <div className="booked__class">
                <p className="booked__class-name">{title}</p>
                {startsAt ? <p className="booked__class-when">{formatSessionDateTime(startsAt)}</p> : null}
              </div>
            ) : null}
            <p className="booked__line">Booking confirmed. The details are in your email.</p>
            <Link to={`/bookings/${bookingId}`} className="btn btn--primary booked__cta" onClick={onClose}>
              See my booking
            </Link>
            <HeardAbout bookingId={bookingId} />
          </>
        ) : (
          <p className="booked__line">Checking your payment. This takes a few seconds.</p>
        )}
      </div>
    </div>,
    document.body,
  )
}

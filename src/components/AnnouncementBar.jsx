import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import Icon from './ui/Icon'
import { SocialGlyph } from './profile/ProfileBits'
import WhatsNewDialog from './WhatsNewDialog'
import {
  ANNOUNCEMENTS,
  dismissKey,
  OPEN_WHATS_NEW_EVENT,
  previewAnnouncements,
  ROTATE_MS,
  whatsNewItems,
} from '../lib/announcements'

const CLOCK_MS = 60_000
const SOCIAL_ICONS = new Set(['instagram', 'tiktok'])

function AnnouncementIcon({ name = 'sparkle' }) {
  if (SOCIAL_ICONS.has(name)) return <SocialGlyph kind={name} size={16} />
  return <Icon name={name} size={16} strokeWidth={2.2} />
}

function readClosed(id) {
  try {
    return window.localStorage.getItem(dismissKey(id)) === '1'
  } catch {
    return false
  }
}

function writeClosed(id) {
  try {
    window.localStorage.setItem(dismissKey(id), '1')
  } catch {
    // Private mode: it comes back on the next visit, which is fine.
  }
}

/**
 * Recent updates as one line under the nav (src/lib/announcements.js),
 * rotating every ROTATE_MS when there is more than one, and the What's new
 * card they open. Rotation pauses on hover and keyboard focus. Tapping the bar
 * opens the card; the footer's What's new opens it too, on any page. Close
 * hides every update then in the bar for good on this browser. Opening the
 * card counts as seen: the bar stays for this visit and is gone on the next.
 */
export default function AnnouncementBar({ announcements = ANNOUNCEMENTS }) {
  const { pathname } = useLocation()
  const [now, setNow] = useState(() => Date.now())
  // Read once per visit, so opening the card does not pull the bar away
  // from under the person reading it.
  const [closedAtLoad] = useState(() => new Set(announcements.filter((item) => readClosed(item.id)).map((item) => item.id)))
  const [closedNow, setClosedNow] = useState(() => new Set())
  const [cardOpen, setCardOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)

  const previews = previewAnnouncements({
    announcements,
    pathname,
    now,
    isClosed: (id) => closedAtLoad.has(id) || closedNow.has(id),
  })
  const count = previews.length
  const paused = hovered || focused || cardOpen

  // Starts and ends on time in a tab left open, without a reload.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (count < 2 || paused) return undefined
    const timer = setInterval(() => setIndex((current) => current + 1), ROTATE_MS)
    return () => clearInterval(timer)
  }, [count, paused])

  useEffect(() => {
    function open() {
      setCardOpen(true)
    }
    window.addEventListener(OPEN_WHATS_NEW_EVENT, open)
    return () => window.removeEventListener(OPEN_WHATS_NEW_EVENT, open)
  }, [])

  const shown = count ? index % count : 0
  const preview = previews[shown]

  function openCard() {
    previews.forEach((item) => writeClosed(item.id))
    setCardOpen(true)
  }

  function close() {
    previews.forEach((item) => writeClosed(item.id))
    setClosedNow((current) => new Set([...current, ...previews.map((item) => item.id)]))
  }

  return (
    <>
      {preview ? (
        <aside
          className="announcement-bar"
          aria-label="What's new"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <div className="announcement-bar__bar">
            <button
              type="button"
              className="announcement-bar__main"
              aria-haspopup="dialog"
              onClick={openCard}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
            >
              <span key={preview.id} className="announcement-bar__message">
                <AnnouncementIcon name={preview.icon || undefined} />
                <span className="announcement-bar__text announcement-bar__text--long">{preview.title}</span>
                {/* Only one of the two lines is displayed, so screen readers hear one. */}
                <span className="announcement-bar__text announcement-bar__text--short">
                  {preview.short || preview.title}
                </span>
              </span>
              {count > 1 ? (
                <span className="announcement-bar__dots" aria-hidden="true">
                  {previews.map((item, i) => (
                    <i key={item.id} className={i === shown ? 'is-on' : ''} />
                  ))}
                </span>
              ) : null}
              <span className="announcement-bar__cta">
                What&rsquo;s new
                <Icon name="arrowRight" size={14} strokeWidth={2.4} />
              </span>
            </button>
            <button type="button" className="announcement-bar__close" aria-label="Close" onClick={close}>
              <Icon name="close" size={16} strokeWidth={2.4} />
            </button>
          </div>
        </aside>
      ) : null}
      {cardOpen ? <WhatsNewDialog items={whatsNewItems(announcements, now)} onClose={() => setCardOpen(false)} /> : null}
    </>
  )
}

import { useEffect, useId, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import Icon from './ui/Icon'
import { SocialGlyph } from './profile/ProfileBits'
import { supabase } from '../lib/supabase'
import { firstAccountRow } from '../lib/myAccount'
import { ANNOUNCEMENTS, dismissKey, needsHostCheck, pickAnnouncement } from '../lib/announcements'

const CLOCK_MS = 60_000
const SOCIAL_ICONS = new Set(['instagram', 'tiktok'])

/** A path on TryKai (router Link) or another site (new tab). */
function AnnouncementLink({ link, className, onClick, children }) {
  if (link.href) {
    return (
      <a href={link.href} className={className} target="_blank" rel="noopener noreferrer" onClick={onClick}>
        {children}
        <span className="visually-hidden"> (opens in a new tab)</span>
      </a>
    )
  }
  return (
    <Link to={link.to} className={className} onClick={onClick}>
      {children}
    </Link>
  )
}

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
 * One update line under the nav (src/lib/announcements.js). Tap to read the
 * details when there are any; the link or the close button hides it for good
 * on this browser. Shows nothing, and asks nothing of Supabase, when no
 * announcement is live.
 */
export default function AnnouncementBar({ announcements = ANNOUNCEMENTS }) {
  const { pathname } = useLocation()
  const detailsId = useId()
  const [session, setSession] = useState({ signedIn: null, userId: null })
  const [hostRead, setHostRead] = useState(null) // { userId, isHost }
  const [closed, setClosed] = useState(() => new Set())
  const [openKey, setOpenKey] = useState(null)

  const isClosed = (id) => closed.has(id) || readClosed(id)
  const [now, setNow] = useState(() => Date.now())
  // Live on this page for anybody? Only then is the session worth reading.
  const forAnybody = pickAnnouncement({ announcements, pathname, now, isClosed, ignoreAudience: true })
  const audienceMatters = Boolean(forAnybody) && (forAnybody.audience ?? 'everyone') !== 'everyone'
  const wantsHost = audienceMatters && announcements.some((item) => needsHostCheck(item.audience))
  const { signedIn, userId } = session

  // Starts and ends on time in a tab left open, without a reload.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!audienceMatters) return undefined
    let cancelled = false
    function apply(next) {
      if (cancelled) return
      const user = next?.user ?? null
      setSession({ signedIn: Boolean(user), userId: user?.id ?? null })
    }
    supabase.auth.getSession().then(({ data }) => apply(data?.session))
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, next) => apply(next))
    return () => {
      cancelled = true
      subscription.unsubscribe()
    }
  }, [audienceMatters])

  useEffect(() => {
    if (!wantsHost || !userId) return undefined
    let cancelled = false
    supabase.rpc('my_account').then(({ data, error }) => {
      if (!cancelled) setHostRead({ userId, isHost: !error && Boolean(firstAccountRow(data)?.is_host) })
    })
    return () => {
      cancelled = true
    }
  }, [wantsHost, userId])

  let isHost = null
  if (signedIn === false) isHost = false
  else if (hostRead && hostRead.userId === userId) isHost = hostRead.isHost

  const announcement = pickAnnouncement({
    announcements,
    pathname,
    now,
    viewer: { signedIn, isHost },
    isClosed,
  })
  // Open only for this announcement on this page: a new one, or a new page,
  // starts folded.
  const thisKey = announcement ? `${announcement.id}|${pathname}` : null
  const open = thisKey !== null && openKey === thisKey

  if (!announcement) return null

  function close() {
    writeClosed(announcement.id)
    setClosed((current) => new Set(current).add(announcement.id))
  }

  const { text, short, details, link } = announcement
  const line = (
    <span className="announcement-bar__message">
      <AnnouncementIcon name={announcement.icon || undefined} />
      <span className="announcement-bar__text announcement-bar__text--long">{text}</span>
      <span className="announcement-bar__text announcement-bar__text--short" aria-hidden="true">
        {short || text}
      </span>
    </span>
  )

  let main
  if (details) {
    main = (
      <button
        type="button"
        className="announcement-bar__main"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpenKey(open ? null : thisKey)}
      >
        {line}
        <Icon
          name="chevronDown"
          size={16}
          strokeWidth={2.4}
          className={`announcement-bar__chevron${open ? ' is-open' : ''}`}
        />
      </button>
    )
  } else if (link) {
    main = (
      <AnnouncementLink link={link} className="announcement-bar__main" onClick={close}>
        {line}
        <span className="announcement-bar__cta">
          {link.label}
          <Icon name="arrowRight" size={14} strokeWidth={2.4} />
        </span>
      </AnnouncementLink>
    )
  } else {
    main = <div className="announcement-bar__main announcement-bar__main--static">{line}</div>
  }

  return (
    <aside className="announcement-bar" aria-label="What's new">
      <div className="announcement-bar__bar">
        {main}
        <button type="button" className="announcement-bar__close" aria-label="Close" onClick={close}>
          <Icon name="close" size={16} strokeWidth={2.4} />
        </button>
      </div>
      {details && open ? (
        <div id={detailsId} className="announcement-bar__details">
          <p>{details}</p>
          {link && (link.href || pathname !== link.to) ? (
            <p className="announcement-bar__details-foot">
              <AnnouncementLink link={link} className="announcement-bar__link" onClick={close}>
                {link.label}
              </AnnouncementLink>
            </p>
          ) : null}
        </div>
      ) : null}
    </aside>
  )
}

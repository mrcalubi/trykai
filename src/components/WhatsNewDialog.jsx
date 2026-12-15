import { useEffect, useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import Icon from './ui/Icon'
import { shortDate } from '../lib/announcements'

const FOCUSABLE = 'a[href], button:not([disabled])'

/** A path on TryKai (router Link) or another site (new tab). */
export function AnnouncementLink({ link, className, onClick, children }) {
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

/**
 * The What's new card: Updates, In progress, Bug fixes (src/lib/announcements.js).
 * A sheet on phones, a centred card from 768px. Escape, the close button and
 * a tap on the backdrop close it; focus stays inside while it is open.
 */
export default function WhatsNewDialog({ sections, onClose }) {
  const dialogRef = useRef(null)
  const closeRef = useRef(null)
  const openerRef = useRef(null)
  const scrollRef = useRef(null)

  useLayoutEffect(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    scrollRef.current = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    return () => {
      document.body.style.overflow = scrollRef.current
      const opener = openerRef.current
      if (opener && document.contains(opener)) opener.focus()
    }
  }, [])

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const nodes = [...(dialogRef.current?.querySelectorAll(FOCUSABLE) ?? [])]
      if (nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const active = document.activeElement
      const inside = Boolean(dialogRef.current?.contains(active))
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault()
          last.focus()
        }
      } else if (!inside || active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className="confirm-dialog-backdrop confirm-dialog-backdrop--sheet"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="confirm-dialog confirm-dialog--sheet whats-new"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
      >
        <div className="confirm-dialog__sheet-bar">
          <h2 id="whats-new-title" className="confirm-dialog__sheet-title">
            What&rsquo;s new
          </h2>
          <button ref={closeRef} type="button" className="wizard__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="confirm-dialog__sheet-body whats-new__body">
          {sections.length === 0 ? <p className="whats-new__empty">Nothing new right now.</p> : null}
          {sections.map((section) => (
            <section key={section.kind} className={`whats-new__section whats-new__section--${section.kind}`}>
              <h3 className="whats-new__heading">{section.title}</h3>
              <ul className="whats-new__list">
                {section.items.map((item) => (
                  <li key={item.id} className="whats-new__item">
                    {item.date ? <p className="whats-new__date">{shortDate(item.date)}</p> : null}
                    <p className="whats-new__title">{item.title}</p>
                    {item.body ? <p className="whats-new__text">{item.body}</p> : null}
                    {item.link ? (
                      <AnnouncementLink link={item.link} className="whats-new__link" onClick={item.link.to ? onClose : undefined}>
                        {item.link.label}
                        <Icon name="arrowRight" size={14} strokeWidth={2.4} />
                      </AnnouncementLink>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

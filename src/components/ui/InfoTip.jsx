import { useEffect, useId, useRef, useState } from 'react'
import Icon from './Icon'

/**
 * An ⓘ that reveals a short tip: on hover with a mouse, on keyboard focus, and
 * on tap on a phone (tap again, tap outside or Escape closes it). The tip stays
 * in the page, hidden, so fields can point at it with aria-describedby.
 *
 * The tip opens under the nearest positioned ancestor, full width: give the row
 * or card it belongs to `position: relative`.
 */
export default function InfoTip({ label, id, className = '', children }) {
  const [pinned, setPinned] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const autoId = useId()
  const tipId = id ?? autoId
  const ref = useRef(null)

  useEffect(() => {
    function onKey(event) {
      if (event.key !== 'Escape') return
      setPinned(false)
      setDismissed(true)
    }
    document.addEventListener('keydown', onKey)
    if (!pinned) return () => document.removeEventListener('keydown', onKey)
    function onPointerDown(event) {
      if (!ref.current?.contains(event.target)) setPinned(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [pinned])

  const classes = [
    'info-tip',
    pinned ? 'info-tip--open' : '',
    dismissed && !pinned ? 'info-tip--dismissed' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span
      ref={ref}
      className={classes}
      onPointerLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
    >
      <button
        type="button"
        className="info-tip__button"
        aria-label={label}
        aria-expanded={pinned}
        aria-describedby={tipId}
        onClick={() => {
          setDismissed(false)
          setPinned((value) => !value)
        }}
      >
        <Icon name="info" size={16} />
      </button>
      <span id={tipId} role="tooltip" className="info-tip__bubble">
        {children}
      </span>
    </span>
  )
}

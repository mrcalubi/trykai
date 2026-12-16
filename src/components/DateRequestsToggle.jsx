import InfoTip from './ui/InfoTip'
import { DATE_REQUESTS_SETTING } from '../lib/dateRequests'

/**
 * Whether guests may suggest dates for this listing (00071), with an ⓘ that
 * reveals what happens when they do. `variant="switch"` matches Edit listing's
 * rows; the default card matches the Create listing wizard.
 */
export default function DateRequestsToggle({ checked, onChange, variant = 'card' }) {
  const { title, hint, tip } = DATE_REQUESTS_SETTING
  const infoTip = (
    <InfoTip label="How date requests work" id="date-requests-tip">
      {tip}
    </InfoTip>
  )

  if (variant === 'switch') {
    return (
      <div className="edit-field date-requests-setting">
        <div className="edit-field__row">
          <div>
            <p className="edit-field__label date-requests-setting__label">
              <span id="date-requests-label">{title}</span>
              {infoTip}
            </p>
            <p className="edit-field__hint">{hint}</p>
          </div>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            aria-labelledby="date-requests-label"
            aria-describedby="date-requests-tip"
            checked={checked}
            onChange={(event) => onChange(event.target.checked)}
          />
        </div>
      </div>
    )
  }

  // The ⓘ sits on the card's top-right corner, outside the label, so tapping it
  // never ticks the box and its name never joins the checkbox's.
  return (
    <div className="date-requests-setting date-requests-setting--card">
      <label className="toggle-card">
        <input
          type="checkbox"
          checked={checked}
          aria-describedby="date-requests-tip"
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="toggle-card__copy">
          <span className="toggle-card__title">{title}</span>
          <span className="toggle-card__hint">{hint}</span>
        </span>
      </label>
      <span className="date-requests-setting__info">{infoTip}</span>
    </div>
  )
}

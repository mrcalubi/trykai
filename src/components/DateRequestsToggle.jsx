import Icon from './ui/Icon'
import { DATE_REQUESTS_SETTING } from '../lib/dateRequests'

/**
 * Whether guests may suggest dates for this listing (00071), with a tip on
 * what happens when they do. `variant="switch"` matches Edit listing's rows;
 * the default card matches the Create listing wizard.
 */
export default function DateRequestsToggle({ checked, onChange, variant = 'card' }) {
  const { title, hint, tip } = DATE_REQUESTS_SETTING
  const tipBox = (
    <p id="date-requests-tip" className="edit-tip date-requests-setting__tip">
      <Icon name="sparkle" size={18} />
      <span>{tip}</span>
    </p>
  )

  if (variant === 'switch') {
    return (
      <div className="edit-field date-requests-setting">
        <div className="edit-field__row">
          <div>
            <p className="edit-field__label" id="date-requests-label">
              {title}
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
        {tipBox}
      </div>
    )
  }

  return (
    <div className="date-requests-setting">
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
      {tipBox}
    </div>
  )
}

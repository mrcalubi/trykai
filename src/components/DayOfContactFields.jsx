import { dayOfPhoneError, formatDayOfPhone, parseDayOfPhone } from '../lib/dayOfPhone'

/**
 * Settings, hosts only: the contact number for the day and whether confirmed
 * guests see it. The switch needs a complete number, so it greys out without
 * one. Clearing the number turns sharing off; fixing a digit does not.
 */
export default function DayOfContactFields({
  phone,
  onPhoneChange,
  share,
  onShareChange,
  error,
  onErrorChange,
}) {
  const canShare = Boolean(parseDayOfPhone(phone))

  return (
    <div className="day-of-contact">
      <div className="ui-field">
        <div className="day-of-contact__label-row">
          <label htmlFor="settings-day-of-phone" className="ui-field__label">
            Contact number for the day
          </label>
          <span id="settings-day-of-phone-optional" className="day-of-contact__optional">
            Optional
          </span>
        </div>
        <div className="day-of-contact__control">
          <span className="day-of-contact__prefix" aria-hidden="true">
            +65
          </span>
          <input
            id="settings-day-of-phone"
            type="tel"
            className={`ui-input day-of-contact__input${error ? ' ui-input--error' : ''}`}
            placeholder="8-digit number"
            autoComplete="tel-national"
            value={phone}
            aria-invalid={error ? true : undefined}
            aria-describedby={
              error ? 'settings-day-of-phone-error' : 'settings-day-of-phone-optional'
            }
            onChange={(event) => {
              const next = event.target.value
              onPhoneChange(next)
              onErrorChange('')
              if (!next.trim()) onShareChange(false)
            }}
            onBlur={() => {
              onPhoneChange(formatDayOfPhone(phone))
              onErrorChange(dayOfPhoneError(phone))
            }}
          />
        </div>
        {error ? (
          <p id="settings-day-of-phone-error" className="error-message" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div className={`day-of-contact__share${canShare ? '' : ' day-of-contact__share--off'}`}>
        <label htmlFor="settings-day-of-share" className="day-of-contact__share-copy">
          <span id="settings-day-of-share-title" className="day-of-contact__share-title">
            Share with confirmed guests
          </span>
          <span id="settings-day-of-share-hint" className="day-of-contact__share-hint">
            From 24 hours before the session until it ends.
          </span>
        </label>
        <input
          id="settings-day-of-share"
          type="checkbox"
          role="switch"
          className="switch"
          aria-labelledby="settings-day-of-share-title"
          aria-describedby="settings-day-of-share-hint"
          checked={share && canShare}
          disabled={!canShare}
          onChange={(event) => onShareChange(event.target.checked)}
        />
      </div>
    </div>
  )
}

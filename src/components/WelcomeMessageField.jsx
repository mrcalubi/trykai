import { WELCOME_MAX_LENGTH, defaultWelcome } from '../lib/welcomeMessage'

/** The host's own first message for one listing, with what guests get if it's empty. */
export default function WelcomeMessageField({ value, onChange, title }) {
  const left = WELCOME_MAX_LENGTH - value.length
  return (
    <div className="edit-field">
      <label className="edit-field__label" htmlFor="welcome-message">
        Your message
      </label>
      <p className="edit-field__hint" id="welcome-message-hint">
        Good for asking guests to pick a design or colour, or telling them what to wear.
      </p>
      <textarea
        id="welcome-message"
        className="input input--textarea"
        rows={5}
        maxLength={WELCOME_MAX_LENGTH}
        value={value}
        placeholder="Hi! So glad you're coming. Which design would you like to make?"
        aria-describedby="welcome-message-hint"
        onChange={(event) => onChange(event.target.value)}
      />
      {left <= 100 ? (
        <p className="edit-field__hint" aria-live="polite">
          {left} characters left
        </p>
      ) : null}
      {value.trim() ? null : (
        <div className="welcome-default">
          <p className="edit-field__hint">Leave it empty and guests get this, with their own name:</p>
          <p className="welcome-default__text">{defaultWelcome(title)}</p>
        </div>
      )}
      <p className="edit-field__hint">The chat shows up in your Messages once they reply.</p>
    </div>
  )
}

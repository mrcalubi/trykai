import { useId, useState } from 'react'
import { edgeFunctionErrorMessage } from '../lib/edgeFunctionError'
import { autoDatesListingLine, autoDatesSavedLine, closedDayLabel } from '../lib/autoDates'
import { WEEKDAYS, selectableDateWindow } from '../lib/sessionBatch'
import Button from './ui/Button'

const MAX_TIMES = 8

/** The days and times a host's dates add themselves (00079). One set for all their listings. */
export default function AdminAutoDates({ hostId, hostName, saved, callFunction, onSaved }) {
  const titleId = useId()
  const [weekdays, setWeekdays] = useState(saved.weekdays)
  const [times, setTimes] = useState(saved.start_times.length > 0 ? saved.start_times : [''])
  const [closed, setClosed] = useState(saved.closed_dates)
  const [closedDraft, setClosedDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const { minDateKey } = selectableDateWindow()

  function toggleDay(id) {
    setWeekdays((prev) => (prev.includes(id) ? prev.filter((day) => day !== id) : [...prev, id].sort((a, b) => a - b)))
  }

  // Needs a tap on Add: typing a year on a computer gives 0002, 0020 on the way.
  function addClosed() {
    setClosed((prev) => (prev.includes(closedDraft) ? prev : [...prev, closedDraft].sort()))
    setClosedDraft('')
  }

  async function save(on) {
    setBusy(on ? 'on' : 'off')
    setNotice('')
    setError('')
    const { data, error: fnError } = await callFunction({
      action: 'set_auto_dates',
      host_id: hostId,
      on,
      ...(on ? { weekdays, start_times: times.filter(Boolean), closed_dates: closed } : {}),
    })
    setBusy('')
    if (fnError || data?.error) {
      setError(await edgeFunctionErrorMessage(fnError, data))
      return
    }
    setNotice(autoDatesSavedLine(hostName, on, Number(data?.added) || 0))
    void onSaved()
  }

  return (
    <section className="auto-dates" aria-labelledby={titleId}>
      <h3 id={titleId} className="auto-dates__title">
        Dates that add themselves <span className="auto-dates__state">{saved.on ? 'On' : 'Off'}</span>
      </h3>
      <p className="hint">
        Keeps 80 days open, adding a day each night. Starts after the last date already there. Nothing before that
        changes.
      </p>
      <ul className="auto-dates__listings">
        {saved.listings.map((listing) => (
          <li key={listing.id}>{autoDatesListingLine(listing)}</li>
        ))}
      </ul>

      <p className="label">Days</p>
      <div className="add-dates__days" role="group" aria-label={`Days for ${hostName}`}>
        {WEEKDAYS.map((day) => (
          <button
            key={day.id}
            type="button"
            className={`add-dates__day${weekdays.includes(day.id) ? ' add-dates__day--on' : ''}`}
            aria-pressed={weekdays.includes(day.id)}
            onClick={() => toggleDay(day.id)}
          >
            {day.label}
          </button>
        ))}
      </div>

      <p className="label">Start times</p>
      <ul className="auto-dates__times">
        {times.map((time, index) => (
          <li key={index} className="auto-dates__row">
            <input
              type="time"
              aria-label={`Start time ${index + 1}`}
              value={time}
              onChange={(event) => setTimes((prev) => prev.map((row, i) => (i === index ? event.target.value : row)))}
            />
            {times.length > 1 ? (
              <button
                type="button"
                className="link-btn"
                aria-label={`Remove start time ${index + 1}`}
                onClick={() => setTimes((prev) => prev.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {times.length < MAX_TIMES ? (
        <button type="button" className="link-btn" onClick={() => setTimes((prev) => [...prev, ''])}>
          Add a time
        </button>
      ) : null}

      <label className="label" htmlFor={`${titleId}-closed`}>
        Closed days
      </label>
      <p className="hint">Add these first. A day that&apos;s already open stays open until the host removes it.</p>
      <div className="auto-dates__row">
        <input
          id={`${titleId}-closed`}
          type="date"
          min={minDateKey}
          value={closedDraft}
          onChange={(event) => setClosedDraft(event.target.value)}
        />
        <Button variant="secondary" disabled={!closedDraft || closedDraft < minDateKey} onClick={addClosed}>
          Add
        </Button>
      </div>
      {closed.length > 0 ? (
        <ul className="auto-dates__closed">
          {closed.map((dateKey) => (
            <li key={dateKey} className="provided-custom__chip">
              {closedDayLabel(dateKey)}
              <button
                type="button"
                aria-label={`Remove ${closedDayLabel(dateKey)}`}
                onClick={() => setClosed((prev) => prev.filter((day) => day !== dateKey))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {notice ? <p className="success-message" role="status">{notice}</p> : null}
      {error ? <p className="error-message" role="alert">{error}</p> : null}
      <div className="auto-dates__actions">
        <Button
          loading={busy === 'on'}
          disabled={Boolean(busy) || weekdays.length === 0 || !times.some(Boolean)}
          onClick={() => save(true)}
        >
          {saved.on ? 'Save' : 'Turn on'}
        </Button>
        {saved.on ? (
          <Button variant="secondary" loading={busy === 'off'} disabled={Boolean(busy)} onClick={() => save(false)}>
            Turn off
          </Button>
        ) : null}
      </div>
    </section>
  )
}

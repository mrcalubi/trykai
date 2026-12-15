import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { EVENTS, track } from '../lib/analytics'
import { edgeFunctionErrorMessage } from '../lib/edgeFunctionError'
import { keenBadge, keenCountsById } from '../lib/keen'
import { searchWithBook } from '../lib/returnTo'
import {
  DATE_REQUEST_ERROR,
  DATE_REQUEST_MAX_OPTIONS,
  EMPTY_OPTION,
  draftToOptions,
  firstRequestRow,
  optionsToDraft,
  requestDateBounds,
  requestGroupMax,
  requestTimeLabel,
} from '../lib/dateRequests'
import Button from './ui/Button'

/**
 * A guest suggests up to 3 times to the host (00070). On a listing with no
 * dates it fills the booking card; on one with dates it sits under the
 * calendar as "None of these work? Suggest a time". The host accepts one
 * (which opens it as a date for everyone) or declines, and the guest is told
 * either way. Signed-out guests go to log in first.
 *
 * A host can turn requests off for a listing (00071): then there is no form
 * or link, but a guest who already asked still sees (and can cancel) theirs.
 */
export default function DateRequestPanel({
  listingId,
  hostName,
  viewerId,
  hasDates = false,
  classes = [],
  places = [],
  maxGuests,
  cutoffHours,
  acceptsRequests = true,
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const host = hostName || 'the host'
  const [request, setRequest] = useState(null)
  const [open, setOpen] = useState(!hasDates)
  const [rows, setRows] = useState([{ ...EMPTY_OPTION }])
  const [groupSize, setGroupSize] = useState(1)
  const [typeId, setTypeId] = useState('')
  const [placeId, setPlaceId] = useState('')
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const bounds = useMemo(() => requestDateBounds(cutoffHours), [cutoffHours])
  const groupMax = requestGroupMax(maxGuests)
  const pickClass = classes.length > 1
  const pickPlace = places.length > 1

  useEffect(() => {
    if (hasDates || !acceptsRequests) return undefined
    let cancelled = false
    supabase.rpc('listing_keen_counts', { p_listing_ids: [listingId] }).then(({ data }) => {
      if (!cancelled) setCount(keenCountsById(data)[listingId] ?? 0)
    })
    return () => {
      cancelled = true
    }
  }, [listingId, hasDates, acceptsRequests])

  useEffect(() => {
    if (!viewerId) return undefined
    let cancelled = false
    supabase.rpc('my_date_request', { p_listing_id: listingId }).then(({ data }) => {
      const row = firstRequestRow(data)
      if (cancelled || !row) return
      setRequest(row)
      setGroupSize(row.group_size ?? 1)
      setTypeId(row.type_id ?? '')
      setPlaceId(row.location_id ?? '')
      if (row.status === 'pending') {
        setRows(optionsToDraft(row.options))
        setOpen(false)
      } else if (row.status === 'accepted') {
        setOpen(false)
      }
    })
    return () => {
      cancelled = true
    }
  }, [listingId, viewerId])

  function setRow(index, field, value) {
    setRows((list) => list.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
  }

  async function submit() {
    setError('')
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session) {
      navigate('/login', { state: { from: location } })
      return
    }
    const checked = draftToOptions(rows, cutoffHours)
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    if (pickClass && !typeId) {
      setError('Pick a class.')
      return
    }
    if (pickPlace && !placeId) {
      setError('Pick a place.')
      return
    }
    setBusy(true)
    const { data, error: fnError } = await supabase.functions.invoke('date-requests', {
      body: {
        action: 'send',
        listing_id: listingId,
        options: checked.value,
        group_size: groupSize,
        type_id: pickClass ? typeId : null,
        location_id: pickPlace ? placeId : null,
      },
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
    setBusy(false)
    if (fnError || !data?.request) {
      setError((await edgeFunctionErrorMessage(fnError, data)) || DATE_REQUEST_ERROR)
      return
    }
    if (request?.status !== 'pending') {
      if (!hasDates) setCount((value) => value + 1)
      track(EVENTS.dateRequested, {
        listing_id: listingId,
        options: checked.value.length,
        group_size: groupSize,
        has_dates: hasDates,
      })
    }
    setRequest(data.request)
    setOpen(false)
  }

  async function cancel() {
    setError('')
    setBusy(true)
    const { error: rpcError } = await supabase.rpc('cancel_my_date_request', { p_listing_id: listingId })
    setBusy(false)
    if (rpcError) {
      setError(DATE_REQUEST_ERROR)
      return
    }
    setRequest(null)
    setRows([{ ...EMPTY_OPTION }])
    setOpen(!hasDates)
    if (!hasDates) setCount((value) => Math.max(0, value - 1))
  }

  function book() {
    navigate({ pathname: location.pathname, search: searchWithBook(location.search, request.session_id) })
  }

  const badge = hasDates ? '' : keenBadge(count)
  const status = request?.status
  const inline = hasDates ? ' date-request--inline' : ''

  if (status === 'accepted' && request.accepted_starts_at) {
    const when = requestTimeLabel(request.accepted_starts_at)
    return (
      <div className={`keen-panel date-request date-request--done${inline}`} aria-live="polite">
        <p className="keen-panel__title">{host} said yes</p>
        <p className="keen-panel__text">
          {when} is open. Your spot isn&apos;t held, so book soon.
        </p>
        {request.session_id ? (
          <Button variant="primary" className="keen-panel__button" onClick={book}>
            Book {when}
          </Button>
        ) : null}
      </div>
    )
  }

  if (status === 'pending' && !open) {
    const times = request.options ?? []
    return (
      <div className={`keen-panel date-request date-request--done${inline}`} aria-live="polite">
        <p className="keen-panel__title">Request sent</p>
        <p className="keen-panel__text">We&apos;ll tell you when {host} replies.</p>
        <ul className="date-request__times">
          {times.map((iso) => (
            <li key={iso}>{requestTimeLabel(iso)}</li>
          ))}
        </ul>
        {badge ? <p className="keen-panel__count">{badge}</p> : null}
        <div className="date-request__actions">
          {acceptsRequests ? (
            <button type="button" className="keen-panel__link" onClick={() => setOpen(true)} disabled={busy}>
              Change times
            </button>
          ) : null}
          <button type="button" className="keen-panel__link" onClick={cancel} disabled={busy}>
            Cancel request
          </button>
        </div>
        {error ? <p className="error-message">{error}</p> : null}
      </div>
    )
  }

  if (!acceptsRequests) {
    if (hasDates) return null
    return (
      <div className="keen-panel date-request">
        <p className="keen-panel__title">No dates yet</p>
        <p className="keen-panel__text">{host} hasn&apos;t added dates yet. Check back soon.</p>
      </div>
    )
  }

  let title = hasDates ? 'Suggest a time' : 'No dates yet'
  let text = `Suggest a time and we'll ask ${host} to open it.`
  if (status === 'declined') {
    title = `${host} can't make those times`
    text = `Try other times, or ask ${host} what suits.`
  } else if (status === 'expired') {
    title = `${host} didn't get to it in time`
    text = 'Those times are too close now. Try other times?'
  }

  if (hasDates && !open) {
    if (status === 'declined' || status === 'expired') {
      return (
        <div className="date-request date-request--answered" aria-live="polite">
          <p className="date-request__answered">{title}.</p>
          <button type="button" className="date-request__open" onClick={() => setOpen(true)}>
            <span>Suggest other times</span>
          </button>
        </div>
      )
    }
    return (
      <button type="button" className="date-request__open" onClick={() => setOpen(true)}>
        None of these work? <span>Suggest a time</span>
      </button>
    )
  }

  return (
    <div className={`keen-panel date-request${inline}`}>
      <p className="keen-panel__title">{title}</p>
      <p className="keen-panel__text">{text}</p>
      {badge ? <p className="keen-panel__count">{badge}</p> : null}

      <p className="keen-panel__label">
        When suits you? <span>Up to {DATE_REQUEST_MAX_OPTIONS}. {host} picks one.</span>
      </p>
      <div className="date-request__rows">
        {rows.map((row, index) => (
          <div key={index} className="date-request__row">
            <label className="date-request__field">
              <span className="visually-hidden">Date {index + 1}</span>
              <input
                type="date"
                className="input"
                value={row.date}
                min={bounds.minDateKey}
                max={bounds.maxDateKey}
                onChange={(event) => setRow(index, 'date', event.target.value)}
              />
            </label>
            <label className="date-request__field date-request__field--time">
              <span className="visually-hidden">Time {index + 1}</span>
              <input
                type="time"
                className="input"
                step={900}
                value={row.time}
                onChange={(event) => setRow(index, 'time', event.target.value)}
              />
            </label>
            {rows.length > 1 ? (
              <button
                type="button"
                className="date-request__remove"
                aria-label={`Remove time ${index + 1}`}
                onClick={() => setRows((list) => list.filter((_, i) => i !== index))}
              >
                ×
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {rows.length < DATE_REQUEST_MAX_OPTIONS ? (
        <button
          type="button"
          className="keen-panel__link date-request__add"
          onClick={() => setRows((list) => [...list, { ...EMPTY_OPTION }])}
        >
          + Add another time
        </button>
      ) : null}

      {pickClass ? (
        <label className="date-request__select">
          <span className="keen-panel__label">Which class?</span>
          <select className="input" value={typeId} onChange={(event) => setTypeId(event.target.value)}>
            <option value="">Pick a class</option>
            {classes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {pickPlace ? (
        <label className="date-request__select">
          <span className="keen-panel__label">Where?</span>
          <select className="input" value={placeId} onChange={(event) => setPlaceId(event.target.value)}>
            <option value="">Pick a place</option>
            {places.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="guest-stepper keen-panel__stepper">
        <div className="guest-stepper__row">
          <p className="guest-stepper__label">How many of you?</p>
          <div className="guest-stepper__controls">
            <button
              type="button"
              className="guest-stepper__btn"
              aria-label="Fewer people"
              disabled={groupSize <= 1}
              onClick={() => setGroupSize((n) => n - 1)}
            >
              −
            </button>
            <span className="guest-stepper__count" aria-live="polite">
              {groupSize}
            </span>
            <button
              type="button"
              className="guest-stepper__btn"
              aria-label="More people"
              disabled={groupSize >= groupMax}
              onClick={() => setGroupSize((n) => n + 1)}
            >
              +
            </button>
          </div>
        </div>
      </div>

      <Button
        variant="primary"
        className="keen-panel__button"
        onClick={submit}
        loading={busy}
        loadingLabel="Sending"
      >
        {status === 'pending' ? 'Update request' : 'Send request'}
      </Button>
      <p className="date-request__note">No payment yet. You&apos;ll book once {host} says yes.</p>
      {status === 'pending' ? (
        <button type="button" className="keen-panel__link" onClick={() => setOpen(false)} disabled={busy}>
          Keep my request as it is
        </button>
      ) : null}
      {hasDates && status !== 'pending' ? (
        <button type="button" className="keen-panel__link" onClick={() => setOpen(false)}>
          Never mind
        </button>
      ) : null}
      {error ? <p className="error-message">{error}</p> : null}
    </div>
  )
}

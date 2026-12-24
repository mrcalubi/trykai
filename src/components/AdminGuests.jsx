import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { edgeFunctionErrorMessage } from '../lib/edgeFunctionError'
import PageLoader from './PageLoader'

const LABELS = {
  team: 'Team',
  known: 'Known',
  organic: 'Organic',
  likely_organic: 'Likely organic',
  organic_friend: 'Organic (friend)',
  through_host: 'Came through a host',
  word_of_mouth: 'Word of mouth',
  google: 'Google',
  other: 'Other',
  unknown_source: 'Source unknown',
  unsorted: 'Unsorted',
}

const TAGS = [
  { value: 'team', label: 'Team' },
  { value: 'known', label: 'Know them' },
  { value: 'stranger', label: "Don't know them" },
]

const HEARD = {
  instagram: "TryKai's Instagram",
  tiktok: "TryKai's TikTok",
  google: 'Google',
  friend: 'a friend',
  host: 'the host',
  other: 'other',
}

const LINKS = { instagram: 'Instagram', tiktok: 'TikTok', google: 'Google' }

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`
}

function howTheyCame(guest) {
  if (guest.heard_from) return `Said: ${HEARD[guest.heard_from] ?? guest.heard_from}`
  if (!guest.link) return ''
  const name = LINKS[guest.link] ?? guest.link
  // Instagram marks a host's bio link the same way as an untagged one of ours.
  const unsure = (guest.link === 'instagram' || guest.link === 'tiktok') && !guest.link_is_ours
  return `Came from ${name}${unsure ? " (could be a host's link)" : ''}`
}

function activity(guest) {
  return [
    guest.bookings > 0 ? plural(guest.bookings, 'booking', 'bookings') : '',
    guest.seats > 0 ? `${plural(guest.seats, 'seat', 'seats')} on a friend's booking` : '',
    guest.first_listing ? `first: ${guest.first_listing}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Guests tab on /admin/bookings: tag who the team knows, see how each came. */
export default function AdminGuests() {
  const [data, setData] = useState(null)
  const [savingId, setSavingId] = useState(null)
  const [error, setError] = useState('')

  const call = useCallback(async (body) => {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    const { data: result, error: fnError } = await supabase.functions.invoke('admin-bookings', {
      body,
      headers: { Authorization: `Bearer ${session?.access_token}` },
    })
    if (fnError || result?.error) {
      setError(await edgeFunctionErrorMessage(fnError, result))
      return
    }
    setError('')
    setData(result)
  }, [])

  useEffect(() => {
    void Promise.resolve().then(() => call({ action: 'guests' }))
  }, [call])

  async function tag(guest, value) {
    setSavingId(guest.id)
    // Tapping the tag you already set takes it off again.
    const relation = !guest.relation_is_auto && guest.relation === value ? null : value
    await call({ action: 'tag', user_id: guest.id, relation })
    setSavingId(null)
  }

  if (!data) return error ? <p className="error-message">{error}</p> : <PageLoader />

  return (
    <>
      <p className="admin-guests__summary">
        <strong>{plural(data.organic_bookings, 'organic booking', 'organic bookings')}</strong>
        {' · '}
        {data.to_tag > 0 ? `${plural(data.to_tag, 'guest', 'guests')} to tag` : 'Everyone is tagged'}
      </p>
      {error && <p className="error-message">{error}</p>}
      {data.guests.length === 0 ? (
        <p className="empty-state">No guests yet.</p>
      ) : (
        <div className="admin-bookings">
          {data.guests.map((guest) => (
            <article key={guest.id} className="dashboard-card">
              <p className="admin-guest__head">
                <strong>{guest.name}</strong>
                <span className={`admin-guest__label${guest.needs_tag ? ' admin-guest__label--todo' : ''}`}>
                  {LABELS[guest.label] ?? guest.label}
                </span>
              </p>
              {guest.email && <p className="dashboard-card__meta">{guest.email}</p>}
              <p className="dashboard-card__meta">{activity(guest)}</p>
              {howTheyCame(guest) && <p className="dashboard-card__meta">{howTheyCame(guest)}</p>}
              <div className="admin-guest__tags" role="group" aria-label={`Tag ${guest.name}`}>
                {TAGS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`chip${guest.relation === option.value ? ' chip--active' : ''}`}
                    aria-pressed={guest.relation === option.value}
                    disabled={savingId !== null}
                    onClick={() => tag(guest, option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  )
}

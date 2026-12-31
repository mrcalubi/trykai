import { useCallback, useEffect, useState } from 'react'
import { edgeFunctionErrorMessage } from '../lib/edgeFunctionError'
import { parallelSwitchedLine } from '../lib/parallelListings'
import AdminAutoDates from './AdminAutoDates'

/** Which hosts can run two listings at the same time (00078). */
export default function AdminParallelHosts({ callFunction }) {
  const [hosts, setHosts] = useState([])
  const [autoDates, setAutoDates] = useState({})
  const [busyId, setBusyId] = useState(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  // Only hosts switched on here come back. Before 00079 is live, none do.
  const loadAutoDates = useCallback(async () => {
    const { data } = await callFunction({ action: 'auto_dates' })
    setAutoDates(data?.hosts ?? {})
  }, [callFunction])

  useEffect(() => {
    let cancelled = false
    void Promise.resolve(callFunction({ action: 'parallel_hosts' })).then(({ data }) => {
      if (cancelled) return
      setHosts(data?.hosts ?? [])
      if (data?.hosts?.some((host) => host.on)) void loadAutoDates()
    })
    return () => {
      cancelled = true
    }
  }, [callFunction, loadAutoDates])

  async function toggle(host) {
    const on = !host.on
    setBusyId(host.id)
    setNotice('')
    setError('')
    const { data, error: fnError } = await callFunction({ action: 'set_parallel', host_id: host.id, on })
    setBusyId(null)
    if (fnError || data?.error) {
      setError(await edgeFunctionErrorMessage(fnError, data))
      return
    }
    setHosts((prev) => prev.map((row) => (row.id === host.id ? { ...row, on } : row)))
    setNotice(parallelSwitchedLine(host.name, on, Number(data?.changed) || 0))
    void loadAutoDates()
  }

  if (hosts.length === 0) return null

  return (
    <section className="parallel-hosts" aria-labelledby="parallel-hosts-title">
      <h2 id="parallel-hosts-title" className="listing-review__heading">
        Listings at the same time
      </h2>
      <p className="hint">
        Off: a booking hides the host&apos;s other listings at that time. Turn it on only for hosts with a team who can
        run both.
      </p>
      {notice ? <p className="success-message" role="status">{notice}</p> : null}
      {error ? <p className="error-message">{error}</p> : null}
      <ul className="parallel-hosts__list">
        {hosts.map((host) => (
          <li key={host.id}>
            <label className="parallel-hosts__row">
              <span>
                <strong className="parallel-hosts__name">{host.name}</strong>
                <span className="parallel-hosts__listings">{host.listings.join(' · ')}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                aria-label={`${host.name} can run listings at the same time`}
                checked={host.on}
                disabled={busyId === host.id}
                onChange={() => toggle(host)}
              />
            </label>
            {host.on && autoDates[host.id] ? (
              <AdminAutoDates
                hostId={host.id}
                hostName={host.name}
                saved={autoDates[host.id]}
                callFunction={callFunction}
                onSaved={loadAutoDates}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

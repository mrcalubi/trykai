import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import PageLoader from '../components/PageLoader'
import { formatMessageTime, formatSessionWhen, loadThreads, threadHref } from '../lib/messages'

function previewLine(thread) {
  const body = String(thread.last_body ?? '').replace(/\s+/g, ' ').trim() || (thread.last_has_photo ? 'Sent a photo' : '')
  return thread.last_from_me ? `You: ${body}` : body
}

function contextLine(thread) {
  const parts = [thread.listing_title]
  if (thread.thread_kind === 'inquiry') parts.push(thread.role === 'host' ? 'Question from a guest' : 'Your question')
  else {
    parts.push(formatSessionWhen(thread.starts_at))
    if (thread.role === 'host') parts.push('Your guest')
  }
  if (thread.status !== 'open') parts.push('Closed')
  return parts.join(' · ')
}

/** Every conversation the signed-in person is in: /messages. */
export default function Messages() {
  const [threads, setThreads] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void loadThreads().then((result) => {
      if (cancelled) return
      if (result.error) setError(result.error)
      setThreads(result.threads ?? [])
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (threads === null) return <PageLoader />

  return (
    <div className="page page--narrow">
      <h1 className="dashboard-heading">Messages</h1>
      {error ? <p className="error-message">{error}</p> : null}
      {threads.length === 0 && !error ? (
        <div className="empty-state empty-state--boxed">
          <p>No messages yet.</p>
          <p>
            Ask a host a question from any listing, or message your host from a booking in{' '}
            <Link to="/bookings">Bookings</Link>. Hosts can message guests from a session on{' '}
            <Link to="/hosting">Hosting</Link>.
          </p>
        </div>
      ) : (
        <ul className="inbox">
          {threads.map((thread) => (
            <li key={`${thread.thread_kind}-${thread.thread_id}`}>
              <Link
                to={threadHref(thread.thread_kind, thread.thread_id)}
                className={`inbox-item${thread.unread > 0 ? ' inbox-item--unread' : ''}`}
              >
                <span className="inbox-item__avatar" aria-hidden="true">
                  {(thread.other_name || '?').trim().charAt(0).toUpperCase()}
                </span>
                <span className="inbox-item__text">
                  <span className="inbox-item__top">
                    <span className="inbox-item__name">{thread.other_name}</span>
                    <time className="inbox-item__time" dateTime={thread.last_at}>
                      {formatMessageTime(thread.last_at)}
                    </time>
                  </span>
                  <span className="inbox-item__listing">{contextLine(thread)}</span>
                  <span className="inbox-item__preview">{previewLine(thread)}</span>
                </span>
                {thread.unread > 0 ? (
                  <span className="inbox-item__badge" aria-label={`${thread.unread} unread`}>
                    {thread.unread > 9 ? '9+' : thread.unread}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

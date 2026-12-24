import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import PageLoader from './PageLoader'
import { markTeamDevice } from '../lib/teamDevice'

/**
 * Gate for the internal review routes. `is_admin` has no client SELECT grant,
 * so this asks `my_verification()`, which returns only the caller's own row.
 * The Edge Function checks admin status again server-side; this only decides
 * what to render.
 *
 * A session revoked elsewhere (logging out on another device does this) still
 * passes the database check until its token expires, but every admin Edge
 * Function answers 401. `getUser()` asks the auth server, so a dead session
 * goes to login here instead of showing "Unauthorized" on the page.
 */
function isSessionRejected(error) {
  return (
    error?.name === 'AuthSessionMissingError' || error?.status === 401 || error?.status === 403
  )
}

export default function RequireAdmin({ children }) {
  const navigate = useNavigate()
  const location = useLocation()
  const checkStarted = useRef(false)
  const [state, setState] = useState('checking')

  useEffect(() => {
    // Redirecting changes `location`, which would re-run this from /login.
    if (checkStarted.current) return
    checkStarted.current = true

    async function checkAdmin() {
      const [{ data, error }, { error: userError }] = await Promise.all([
        supabase.rpc('my_verification'),
        supabase.auth.getUser(),
      ])
      if (isSessionRejected(userError)) {
        // Clear the stored session first, or login would see it and bounce back.
        await supabase.auth.signOut({ scope: 'local' })
        navigate('/login', { state: { from: location }, replace: true })
        return
      }
      const row = Array.isArray(data) ? data[0] : data
      const allowed = !error && Boolean(row?.is_admin)
      // The team's own visits are not counted from here on.
      if (allowed) markTeamDevice()
      setState(allowed ? 'allowed' : 'denied')
    }

    void checkAdmin()
  }, [navigate, location])

  if (state === 'checking') {
    return <PageLoader />
  }

  if (state === 'denied') {
    return (
      <div className="page page--narrow page--centered">
        <p className="error-message">This page is for the TryKai team only.</p>
      </div>
    )
  }

  return children
}

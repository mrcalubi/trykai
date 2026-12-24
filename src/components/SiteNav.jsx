import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { ACCOUNT_UPDATED_EVENT, firstAccountRow } from '../lib/myAccount'
import { MESSAGES_READ_EVENT, UNREAD_POLL_MS, loadUnreadCount } from '../lib/messages'
import { messagesEnabled } from '../lib/features'
import TopNav from './ui/TopNav'

/**
 * Live chrome: the TopNav wired to the real session.
 *
 * Mounted once in App so every route gets the same bar. The style-guide renders
 * TopNav directly with made-up props; this is the only place it reads auth.
 */
export default function SiteNav() {
  const [user, setUser] = useState(null)
  const [displayName, setDisplayName] = useState('')
  const [avatarUrl, setAvatarUrl] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [verificationStatus, setVerificationStatus] = useState(null)
  const [unreadMessages, setUnreadMessages] = useState(0)
  const [listingIds, setListingIds] = useState([])
  const creatingListing = useLocation().pathname === '/create-listing'

  useEffect(() => {
    function applySession(session) {
      const nextUser = session?.user ?? null
      setUser(nextUser)
      if (!nextUser) {
        setDisplayName('')
        setAvatarUrl('')
        setIsAdmin(false)
        setVerificationStatus(null)
        setListingIds([])
      }
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      applySession(session)
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session)
    })

    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!user) return undefined

    function loadAccount() {
      supabase.rpc('my_account').then(({ data, error }) => {
        const row = firstAccountRow(data)
        setDisplayName(!error && row?.display_name ? row.display_name : '')
        setAvatarUrl(!error && row?.avatar_url ? row.avatar_url : '')
      })
    }

    loadAccount()

    // `is_admin` has no client SELECT grant, so the menu asks the same
    // caller-scoped function RequireAdmin uses. The review function checks
    // again server-side; this only decides whether to show the link.
    // `verification_status` here picks Host a session vs Become a host.
    supabase.rpc('my_verification').then(({ data, error }) => {
      const row = Array.isArray(data) ? data[0] : data
      setIsAdmin(!error && Boolean(row?.is_admin))
      setVerificationStatus(error ? null : row?.verification_status ?? null)
    })

    window.addEventListener(ACCOUNT_UPDATED_EVENT, loadAccount)
    return () => window.removeEventListener(ACCOUNT_UPDATED_EVENT, loadAccount)
  }, [user])

  // A host with a live listing gets Add dates in the menu instead of Host a
  // session. Asked again after Create listing, so a first listing counts.
  const hostId = verificationStatus === 'approved' ? user?.id : null
  useEffect(() => {
    if (!hostId || creatingListing) return undefined
    let cancelled = false
    supabase
      .from('listings')
      .select('id')
      .eq('host_id', hostId)
      .eq('is_active', true)
      .limit(2)
      .then(({ data }) => {
        if (!cancelled) setListingIds((data ?? []).map((row) => row.id))
      })
    return () => {
      cancelled = true
    }
  }, [hostId, creatingListing])

  // Unread booking messages (00064): on sign-in, every minute while the tab is
  // visible, when the tab comes back, and right after a thread is opened.
  // Nothing to poll while messages are switched off (src/lib/features.js).
  useEffect(() => {
    if (!user || !messagesEnabled()) return undefined
    let cancelled = false
    function refresh() {
      if (document.visibilityState === 'hidden') return
      void loadUnreadCount().then((count) => {
        if (!cancelled) setUnreadMessages(count)
      })
    }
    refresh()
    const timer = setInterval(refresh, UNREAD_POLL_MS)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener(MESSAGES_READ_EVENT, refresh)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener(MESSAGES_READ_EVENT, refresh)
    }
  }, [user])

  return (
    <TopNav
      isLoggedIn={Boolean(user)}
      isAdmin={isAdmin}
      verificationStatus={verificationStatus}
      listingIds={listingIds}
      userId={user?.id}
      avatarUrl={avatarUrl || undefined}
      name={displayName}
      unreadMessages={user ? unreadMessages : 0}
    />
  )
}

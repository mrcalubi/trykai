import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom'
import { loadStripe } from '@stripe/stripe-js'
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js'
import { supabase } from '../lib/supabase'
import { messagesEnabled } from '../lib/features'
import ReviewCard from '../components/ReviewCard'
import HostRating from '../components/HostRating'
import BioPreview from '../components/BioPreview'
import PhotoLightbox from '../components/PhotoLightbox'
import SessionCalendar from '../components/SessionCalendar'
import { GuestCancellationNote } from '../components/CancellationPolicy'
import FormattedPrice from '../components/FormattedPrice'
import PageLoader from '../components/PageLoader'
import WaitingState from '../components/WaitingState'
import {
  formatDayTitle,
  formatMonthTitle,
  groupSessionsByDay,
  monthBounds,
  sessionCountLabel,
  shiftMonth,
  singaporeDateKey,
  singaporeMonthKey,
} from '../lib/sessionCalendar'
import {
  addonGuestUnitCents,
  BRING_A_FRIEND_FEE_WAIVER,
  bookTogetherSavingCents,
  calculateBookingCharge,
  discountedLessonCents,
  guestFacingPriceCents,
  isPayNowTooFarAhead,
  MAX_GUESTS_PER_BOOKING,
  nextGroupTierHint,
  PAYNOW_TOO_FAR_AHEAD_MESSAGE,
  paynowDiscountRate,
} from '../lib/pricing'
import { loadPublicListingAddons } from '../lib/listingAddons'
import { isMissingSessionTypes, loadPublicSessionTypes, sessionsOfType } from '../lib/sessionTypes'
import {
  addonLineLabel,
  checkoutAddonPayload,
  clampAddonQuantities,
  addonLimitLabel,
  addonTileIcon,
  guestAddonPriceParts,
  pickedAddonLines,
} from '../lib/bookingAddons'
import CheckoutAddons from '../components/CheckoutAddons'
import PayNowPanel from '../components/PayNowPanel'
import { bookingClosedMessage, bookingCutoffHours, isBookingClosed } from '../lib/bookingCutoff'
import { shouldBringCheckoutIntoView } from '../lib/checkoutScroll'
import { formatDuration } from '../lib/duration'
import { edgeFunctionErrorMessage, isPayNowTooFarAheadError } from '../lib/edgeFunctionError'
import { isLowSpots, spotsLabel } from '../lib/listingSpots'
import { checkoutCanLeaveForWebhook } from '../lib/paymentReturn'
import { publicName } from '../lib/publicName'
import { PAGE_LOAD_ERROR, withIssuedAtRetry } from '../lib/pageLoad'
import { listingReportSubject, reportMailto } from '../lib/reportMailto'
import { formatSessionDay, formatSessionTime } from '../lib/sessionDate'
import { sessionTimeRange } from '../lib/hostSessions'
import { SHARE_NOTES, shareOrCopy } from '../lib/share'
import { EVENTS, currentAttribution, track } from '../lib/analytics'
import { BackRowActions } from '../components/BackButton'
import ViewableAvatar from '../components/ViewableAvatar'
import Button from '../components/ui/Button'
import { normalisePromoCode, promoRequestedCents, withPromo } from '../lib/promo'
import Icon from '../components/ui/Icon'
import { formatCents } from '../lib/cancellationPolicy'
import VerifiedBadge from '../components/VerifiedBadge'
import DateRequestPanel from '../components/DateRequestPanel'
import { acceptsDateRequests } from '../lib/dateRequests'
import { ClassCards } from '../components/ListingClasses'
import BookingPickers from '../components/BookingPickers'
import { datesMeta, matching, samePriceLine, upcoming } from '../lib/bookingPickers'
import {
  areasLine,
  isMissingListingLocations,
  loadPublicLocations,
  loadRevealedPlaces,
  placeTitle,
  sessionsAt,
  teamNote,
} from '../lib/listingLocations'
import { landingFor, sessionsOfClass, withoutClosed } from '../lib/classCalendar'
import { usePageTitle } from '../lib/pageTitle'
import { MOSAIC_VISIBLE_PHOTOS } from '../lib/listingPhotos'
import { hostRatingFromRpc } from '../lib/twoWayReviews'
import { loadRepliesInto, replaceReply } from '../lib/reviewReplies'
import { bookParam, searchWithBook, searchWithoutBook } from '../lib/returnTo'

const stripePromise = loadStripe(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY)

function upcomingSessions(listingId, columns) {
  return supabase
    .from('sessions')
    .select(columns)
    .eq('listing_id', listingId)
    .eq('status', 'open')
    .gt('starts_at', new Date().toISOString())
}

function HostAvatar({ host }) {
  return (
    <ViewableAvatar
      avatarUrl={host?.avatar_url}
      displayName={publicName(host)}
      name={publicName(host) || 'Anonymous'}
      className="detail-host__avatar"
    />
  )
}

function googleMapsUrl(address) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
}

function defaultCheckoutRail(startsAt, serverBlocked = false) {
  return serverBlocked || isPayNowTooFarAhead(startsAt) ? 'card' : 'paynow'
}

function visibleAreaLabel(revealedAddress, area) {
  if (typeof revealedAddress === 'string' && revealedAddress.trim()) return revealedAddress.trim()
  if (typeof area === 'string' && area.trim()) return area.trim()
  return ''
}

// Card payments. PayNow has its own step, PayNowPanel.
function CheckoutForm({ totalAmount, bookingId, onSuccess, onPaymentFailed }) {
  const stripe = useStripe()
  const elements = useElements()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e) {
    e.preventDefault()
    if (!stripe || !elements) return

    setError('')
    setLoading(true)

    const { error: confirmError, paymentIntent } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/dashboard?booking=${bookingId}`,
      },
      redirect: 'if_required',
    })

    if (confirmError || !checkoutCanLeaveForWebhook(paymentIntent?.status)) {
      setLoading(false)
      // Left open too long: the hourly clean-up closed this payment in Stripe.
      const timedOut = confirmError?.payment_intent?.status === 'canceled'
      setError(
        timedOut
          ? 'This checkout timed out. You have not been charged. Tap Cancel and book again.'
          : confirmError?.message || 'Payment was not completed. You have not been charged.',
      )
      // A declined card can be retried on this same payment. Cancelling the
      // payment sheet, or Stripe cancelling the intent, closes the checkout.
      if (timedOut || paymentIntent?.status === 'canceled') onPaymentFailed?.()
      return
    }

    onSuccess(paymentIntent.status)
  }

  return (
    <div className="payment-form-wrap">
      {loading ? (
        <div className="payment-form-wrap__wait">
          <WaitingState
            title="Confirming your payment"
            message="Your payment goes through Stripe. Please keep this page open."
          />
        </div>
      ) : null}
      <form
        onSubmit={handleSubmit}
        className="payment-form"
        inert={loading || undefined}
        aria-hidden={loading || undefined}
      >
        <p className="payment-form__total">
          Total: <FormattedPrice cents={totalAmount} />
        </p>
        <PaymentElement />
        {error && <p className="error-message">{error}</p>}
        <div className="payment-form__actions">
          <button type="submit" disabled={!stripe || loading} className="btn btn--primary">
            Pay <FormattedPrice cents={totalAmount} />
          </button>
          <p className="payment-form__secure">Payments are processed securely by Stripe.</p>
        </div>
      </form>
    </div>
  )
}

export default function ListingDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()

  const [listing, setListing] = useState(null)
  usePageTitle(listing?.title)
  // { firstMonth, lastMonth, todayKey } when the listing has upcoming sessions, else null.
  const [sessionRange, setSessionRange] = useState(null)
  const [visibleMonth, setVisibleMonth] = useState(null)
  const [selectedDateKey, setSelectedDateKey] = useState(null)
  // Keyed by `${listingId}:${monthKey}` so a late reply never lands on another listing.
  const [sessionsByMonth, setSessionsByMonth] = useState({})
  const [monthError, setMonthError] = useState(null)
  const requestedMonths = useRef(new Set())
  const [reviews, setReviews] = useState([])
  const [hostRating, setHostRating] = useState({ average: null, reviewCount: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [checkoutSessionId, setCheckoutSessionId] = useState(null)
  const [guestsCount, setGuestsCount] = useState(1)
  const [checkoutRail, setCheckoutRail] = useState(null)
  const [clientSecret, setClientSecret] = useState(null)
  const [bookingId, setBookingId] = useState(null)
  const [totalAmount, setTotalAmount] = useState(null)
  const [bookingLoading, setBookingLoading] = useState(false)
  const [paymentError, setPaymentError] = useState('')
  const [payNowBlockedByServer, setPayNowBlockedByServer] = useState(false)
  const [revealedAddress, setRevealedAddress] = useState(null)
  const [viewerId, setViewerId] = useState(null)
  const [activePhoto, setActivePhoto] = useState(0)
  const [lightboxIndex, setLightboxIndex] = useState(null)
  const [hostVerified, setHostVerified] = useState(false)
  const bookingRef = useRef(null)

  // On desktop the booking card sticks while you browse, but checkout is taller
  // than the screen and flows with the page. Opening it from far down left the
  // guest looking at an empty column, with add-ons and the guest count above.
  // Bring its top into view instead (phones show checkout full screen already).
  useEffect(() => {
    if (!checkoutSessionId) return
    const card = bookingRef.current
    const isDesktop = Boolean(window.matchMedia?.('(min-width: 1024px)')?.matches)
    if (shouldBringCheckoutIntoView(isDesktop, card?.getBoundingClientRect?.().top)) {
      card.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    }
  }, [checkoutSessionId])
  const [bookingInView, setBookingInView] = useState(false)
  const [shareNote, setShareNote] = useState('')
  const [listingAddons, setListingAddons] = useState([])
  const [sessionTypes, setSessionTypes] = useState({ active: [], byId: {} })
  const [typeFilter, setTypeFilter] = useState(null)
  // A listing with classes or several places also loads every upcoming date,
  // so the pickers can count them and picking one can jump the calendar to its
  // next date.
  const [allSessions, setAllSessions] = useState(null)
  const hasClasses = sessionTypes.active.length > 0
  // Listing locations (00059): every place's dates show, each naming its place,
  // until the guest picks one. `?location=<id>` opens on that place.
  const [places, setPlaces] = useState({ active: [], byId: {}, several: false })
  const [placeFilter, setPlaceFilter] = useState(null)
  const [revealedPlaces, setRevealedPlaces] = useState({})
  const [addonsAvailable, setAddonsAvailable] = useState(false)
  const [addonQuantities, setAddonQuantities] = useState({})
  const [addonNote, setAddonNote] = useState('')
  // Promo code at checkout (DECISIONS.md, 10 December 2026). `promo` holds the
  // public terms check-promo-code returned; the server checks again on pay.
  const [promo, setPromo] = useState(null)
  const [promoOpen, setPromoOpen] = useState(false)
  const [promoInput, setPromoInput] = useState('')
  const [promoError, setPromoError] = useState('')
  const [promoChecking, setPromoChecking] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const [addonRemaining, setAddonRemaining] = useState({})

  useEffect(() => {
    async function fetchListing() {
      setRevealedAddress(null)
      setSessionRange(null)
      setVisibleMonth(null)
      setSelectedDateKey(null)

      const listingSelect = `
          id,
          title,
          description,
          category,
          area,
          price_per_person,
          group_pricing,
          duration_mins,
          max_guests,
          photo_urls,
          whats_provided,
          what_to_bring,
          booking_cutoff_hours,
          accepts_date_requests,
          host_id,
          review_status,
          users!host_id (
            display_name,
            bio,
            avatar_url,
            stripe_payouts_enabled
          )
        `
      let { data: listingData, error: listingError } = await withIssuedAtRetry(() =>
        supabase.from('listings').select(listingSelect).eq('id', id).eq('is_active', true).single()
      )
      if (
        listingError &&
        /group_pricing|what_to_bring|booking_cutoff_hours|accepts_date_requests/.test(listingError.message ?? '')
      ) {
        let retrySelect = listingSelect
        if (/group_pricing/.test(listingError.message ?? '')) {
          retrySelect = retrySelect.replace(/\s*group_pricing,\n/, '\n')
        }
        if (/what_to_bring/.test(listingError.message ?? '')) {
          retrySelect = retrySelect.replace(/\s*what_to_bring,\n/, '\n')
        }
        if (/booking_cutoff_hours/.test(listingError.message ?? '')) {
          retrySelect = retrySelect.replace(/\s*booking_cutoff_hours,\n/, '\n')
        }
        if (/accepts_date_requests/.test(listingError.message ?? '')) {
          retrySelect = retrySelect.replace(/\s*accepts_date_requests,\n/, '\n')
        }
        ;({ data: listingData, error: listingError } = await withIssuedAtRetry(() =>
          supabase
            .from('listings')
            .select(retrySelect)
            .eq('id', id)
            .eq('is_active', true)
            .single()
        ))
      }

      if (listingError) {
        setError(PAGE_LOAD_ERROR)
        setLoading(false)
        return
      }

      setListing(listingData)
      track(EVENTS.listingViewed, {
        listing_id: listingData.id,
        category: listingData.category,
        price_cents: listingData.price_per_person,
      })

      const addonsResult = await loadPublicListingAddons(supabase, listingData.id)
      setListingAddons(addonsResult.addons)
      setAddonsAvailable(addonsResult.available)
      setTypeFilter(null)
      loadPublicSessionTypes(supabase, listingData.id).then(setSessionTypes)
      setPlaceFilter(null)
      setRevealedPlaces({})
      loadPublicLocations(supabase, listingData.id).then((loaded) => {
        setPlaces(loaded)
        const wanted = new URLSearchParams(window.location.search).get('location')
        if (wanted && loaded.several && loaded.active.some((place) => place.id === wanted)) {
          setPlaceFilter(wanted)
        }
      })

      // `is_id_verified` arrives with migration 00023; before that the column
      // is missing and the badge simply stays hidden.
      setHostVerified(false)
      if (listingData.host_id) {
        supabase
          .from('users')
          .select('is_id_verified')
          .eq('id', listingData.host_id)
          .maybeSingle()
          .then(({ data, error: verifiedError }) => {
            setHostVerified(!verifiedError && data?.is_id_verified === true)
          })
      }

      const bookableAfter = new Date(
        Date.now() + bookingCutoffHours(listingData.booking_cutoff_hours) * 60 * 60 * 1000,
      ).toISOString()
      const [firstSessionResult, firstBookableResult, lastSessionResult, reviewsResult, hostRatingResult, authResult] =
        await Promise.all([
          upcomingSessions(id, 'starts_at').order('starts_at', { ascending: true }).limit(1),
          upcomingSessions(id, 'starts_at')
            .gt('starts_at', bookableAfter)
            .order('starts_at', { ascending: true })
            .limit(1),
          upcomingSessions(id, 'starts_at').order('starts_at', { ascending: false }).limit(1),
          supabase.rpc('reviews_for_listing', { p_listing_id: id }),
          listingData.host_id
            ? supabase.rpc('host_rating', { p_host_id: listingData.host_id })
            : Promise.resolve({ data: null, error: null }),
          supabase.auth.getSession(),
        ])

      const sessionRangeError = firstSessionResult.error || lastSessionResult.error
      if (sessionRangeError) {
        setError(PAGE_LOAD_ERROR)
      } else {
        const ownListing = authResult.data?.session?.user?.id === listingData.host_id
        // Guests don't see dates past the cutoff, so open on the month of the
        // first one they can book. The host sees them all.
        const firstStart =
          (ownListing ? null : firstBookableResult.data?.[0]?.starts_at) ?? firstSessionResult.data?.[0]?.starts_at
        const lastStart = lastSessionResult.data?.[0]?.starts_at ?? firstStart
        if (firstStart) {
          const first = singaporeMonthKey(firstStart)
          const last = singaporeMonthKey(lastStart)
          setSessionRange({
            firstMonth: first,
            lastMonth: last > first ? last : first,
            todayKey: singaporeDateKey(Date.now()),
          })
          setVisibleMonth(first)
        }
      }

      if (!reviewsResult.error) {
        const reviewRows = reviewsResult.data ?? []
        setReviews(reviewRows)
        void loadRepliesInto(reviewRows, setReviews)
      }

      setHostRating(hostRatingFromRpc(hostRatingResult.data, hostRatingResult.error))

      const userId = authResult.data?.session?.user?.id
      setViewerId(userId ?? null)
      if (userId) {
        const { data: address } = await supabase.rpc('listing_address', {
          listing_id: id,
        })
        if (address) {
          setRevealedAddress(address)
        }
        setRevealedPlaces(await loadRevealedPlaces(supabase, id))
      }

      setLoading(false)
    }

    fetchListing()
  }, [id])

  useEffect(() => {
    if (!visibleMonth) return
    const cacheKey = `${id}:${visibleMonth}`
    if (requestedMonths.current.has(cacheKey)) return
    requestedMonths.current.add(cacheKey)

    async function fetchMonth() {
      const { startIso, endIso } = monthBounds(visibleMonth)
      const monthQuery = (columns) =>
        withIssuedAtRetry(() =>
          upcomingSessions(id, columns)
            .gte('starts_at', startIso)
            .lt('starts_at', endIso)
            .order('starts_at', { ascending: true })
        )
      // type_id arrives with 00056 and location_id with 00059; before them,
      // read without.
      let { data, error: fetchError } = await monthQuery(
        'id, starts_at, duration_mins, spots_remaining, type_id, location_id'
      )
      if (fetchError && isMissingListingLocations(fetchError)) {
        ;({ data, error: fetchError } = await monthQuery(
          'id, starts_at, duration_mins, spots_remaining, type_id'
        ))
      }
      if (fetchError && isMissingSessionTypes(fetchError)) {
        ;({ data, error: fetchError } = await monthQuery('id, starts_at, duration_mins, spots_remaining'))
      }

      if (fetchError) {
        requestedMonths.current.delete(cacheKey)
        setMonthError({ cacheKey, message: PAGE_LOAD_ERROR })
        return
      }
      setSessionsByMonth((prev) => ({ ...prev, [cacheKey]: data ?? [] }))
    }

    fetchMonth()
  }, [id, visibleMonth])

  const severalPlaces = places.several
  useEffect(() => {
    if (!hasClasses && !severalPlaces) return undefined
    let cancelled = false
    const classQuery = (columns) =>
      withIssuedAtRetry(() =>
        upcomingSessions(id, columns)
          .order('starts_at', { ascending: true })
          .limit(200)
      )
    void classQuery('id, starts_at, duration_mins, spots_remaining, type_id, location_id')
      .then((result) =>
        result.error && isMissingListingLocations(result.error)
          ? classQuery('id, starts_at, duration_mins, spots_remaining, type_id')
          : result
      )
      .then(({ data, error: fetchError }) => {
        if (cancelled) return
        setAllSessions(fetchError ? [] : (data ?? []))
      })
    return () => {
      cancelled = true
    }
  }, [id, hasClasses, severalPlaces])

  // Back from log in with ?book=<session>: go to that date and open checkout
  // for that time once, so the guest lands straight on Confirm and pay.
  const pendingBook = bookParam(location.search)
  const resumedBookRef = useRef(false)
  const [resumeBookId, setResumeBookId] = useState(null)
  // True from arriving with ?book= until checkout opens (or that time is
  // gone). ?book= leaves the address straight away, so it can't say this.
  const [resumingBook, setResumingBook] = useState(() => Boolean(pendingBook))
  useEffect(() => {
    if (!pendingBook || resumedBookRef.current || loading || !listing || !viewerId) return
    resumedBookRef.current = true
    navigate(
      { pathname: location.pathname, search: searchWithoutBook(location.search), hash: location.hash },
      { replace: true },
    )
    // Right after log in the new token can be a second ahead of the database
    // clock, so this read gets the same one retry as the calendar's.
    void withIssuedAtRetry(() =>
      supabase.from('sessions').select('id, starts_at, listing_id').eq('id', pendingBook).maybeSingle(),
    ).then(({ data, error: lookupError }) => {
      if (data?.starts_at && data.listing_id === listing.id) {
        setVisibleMonth(singaporeMonthKey(data.starts_at))
        setSelectedDateKey(singaporeDateKey(data.starts_at))
        setResumeBookId(data.id)
      } else if (lookupError) {
        // Still open it if that time shows up in the dates the page loads.
        setResumeBookId(pendingBook)
      } else {
        setResumingBook(false)
      }
    })
    // Runs once per arrival from log in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingBook, loading, listing, viewerId])

  const resumeMonthRows = visibleMonth ? sessionsByMonth[`${id}:${visibleMonth}`] : undefined
  useEffect(() => {
    if (!resumeBookId || loading || resumeMonthRows === undefined) return
    if ((hasClasses || places.several) && !allSessions) return
    const bookId = resumeBookId
    void Promise.resolve().then(() => {
      setResumeBookId(null)
      setResumingBook(false)
      const onThisListing =
        resumeMonthRows.some((row) => row.id === bookId) || (allSessions ?? []).some((row) => row.id === bookId)
      if (onThisListing) void handleBook(bookId)
    })
    // handleBook reads the latest state itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeBookId, loading, resumeMonthRows, allSessions])

  // On phones checkout covers the screen, so the page behind it must not scroll.
  useEffect(() => {
    if (!checkoutSessionId) return undefined
    document.body.classList.add('checkout-open')
    return () => document.body.classList.remove('checkout-open')
  }, [checkoutSessionId])

  useEffect(() => {
    if (!shareNote) return undefined
    const timer = setTimeout(() => setShareNote(''), 2500)
    return () => clearTimeout(timer)
  }, [shareNote])

  async function shareListing() {
    const result = await shareOrCopy({
      url: `${window.location.origin}/listings/${id}`,
      title: listing?.title ?? 'TryKai',
    })
    if (SHARE_NOTES[result]) setShareNote(SHARE_NOTES[result])
    if (result === 'shared' || result === 'copied') {
      track(EVENTS.inviteFriendShared, { from: 'listing', listing_id: id, method: result })
    }
  }

  // The phone booking bar steps aside once the booking card itself is on screen.
  useEffect(() => {
    const node = bookingRef.current
    if (!node || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      ([entry]) => setBookingInView(entry.isIntersecting),
      { rootMargin: '0px 0px -96px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [loading, listing])

  useEffect(() => {
    if (!checkoutSessionId || !addonsAvailable) return undefined
    let cancelled = false
    supabase.rpc('session_addon_remaining', { p_session_id: checkoutSessionId }).then(({ data, error }) => {
      if (cancelled || error) return
      const next = {}
      for (const row of data ?? []) {
        if (row?.addon_id) next[row.addon_id] = Number(row.remaining)
      }
      setAddonRemaining(next)
    })
    return () => {
      cancelled = true
    }
  }, [checkoutSessionId, addonsAvailable])

  // CSS scroll-snap does the swiping; this only keeps the position dots in step.
  function trackGalleryPosition(e) {
    const { scrollLeft, clientWidth } = e.currentTarget
    if (!clientWidth) return
    setActivePhoto(Math.round(scrollLeft / clientWidth))
  }

  async function abandonUnpaidCheckout(id) {
    if (!id) return null
    const {
      data: { session },
    } = await supabase.auth.getSession()
    return supabase.functions.invoke('abandon-checkout', {
      body: { booking_id: id },
      headers: { Authorization: `Bearer ${session?.access_token}` },
    })
  }

  // Back to "Confirm and pay" with the guests, extras and code still picked.
  function returnToCheckout() {
    setClientSecret(null)
    setBookingId(null)
    setTotalAmount(null)
  }

  // Close the PayNow payment before a card one can start, so a guest who has
  // already scanned the QR is never charged twice.
  async function switchPayNowToCard() {
    const { data, error: fnError } = (await abandonUnpaidCheckout(bookingId).catch(() => null)) ?? {}
    if (fnError || !data || data.error) return false
    if (!data.abandoned) {
      // Paid, or no longer waiting to be paid. The dashboard shows which.
      handlePaymentSuccess('processing')
      return true
    }
    setCheckoutRail('card')
    returnToCheckout()
    return true
  }

  function cancelPayment() {
    const unpaidId = bookingId
    setCheckoutSessionId(null)
    setGuestsCount(1)
    setAddonQuantities({})
    setAddonNote('')
    setNoteOpen(false)
    setBreakdownOpen(false)
    setAddonRemaining({})
    setCheckoutRail(defaultCheckoutRail(findCachedSession(checkoutSessionId)?.starts_at, payNowBlockedByServer))
    setClientSecret(null)
    setBookingId(null)
    setTotalAmount(null)
    setPaymentError('')
    setPayNowBlockedByServer(false)
    void abandonUnpaidCheckout(unpaidId)
  }

  function showMonth(monthKey) {
    setVisibleMonth(monthKey)
    setSelectedDateKey(null)
  }

  function handlePaymentSuccess(paymentStatus) {
    const payment = paymentStatus === 'processing' ? 'processing' : 'succeeded'
    navigate(`/dashboard?booking=${bookingId}&payment=${payment}`)
  }

  function hostCanTakePayments() {
    return listing?.users?.stripe_payouts_enabled === true
  }

  function viewerIsHost() {
    return Boolean(viewerId) && listing?.host_id === viewerId
  }

  async function handleBook(sessionId) {
    const {
      data: { session },
    } = await supabase.auth.getSession()

    if (!session) {
      // Remember the chosen time, so checkout reopens for it after log in.
      navigate('/login', {
        state: { from: { pathname: location.pathname, search: searchWithBook(location.search, sessionId), hash: '' } },
      })
      return
    }

    if (session.user?.id && listing?.host_id === session.user.id) {
      setPaymentError('This is your own listing, so you cannot book it.')
      return
    }

    if (!hostCanTakePayments()) {
      setPaymentError('This host is still setting up payouts, so this session cannot be booked yet.')
      return
    }

    // From state, not render values: handleBook can run from an effect while
    // the page is still loading, before those are defined.
    const chosen = findCachedSession(sessionId)
    if (chosen && isBookingClosed(chosen.starts_at, listing?.booking_cutoff_hours)) {
      setPaymentError(bookingClosedMessage(listing?.booking_cutoff_hours))
      return
    }

    setPaymentError('')
    setClientSecret(null)
    setBookingId(null)
    setTotalAmount(null)
    setPayNowBlockedByServer(false)
    setCheckoutRail(defaultCheckoutRail(findCachedSession(sessionId)?.starts_at))
    setGuestsCount(1)
    setAddonQuantities({})
    setAddonNote('')
    setNoteOpen(false)
    setBreakdownOpen(false)
    setAddonRemaining({})
    setCheckoutSessionId(sessionId)
    track(EVENTS.checkoutStarted, { listing_id: listing?.id, session_id: sessionId })
  }

  function changeGuests(next) {
    if (next === guestsCount) return
    if (clientSecret) {
      const unpaidId = bookingId
      setClientSecret(null)
      setBookingId(null)
      setTotalAmount(null)
      setCheckoutRail(
        defaultCheckoutRail(findCachedSession(checkoutSessionId)?.starts_at, payNowBlockedByServer),
      )
      void abandonUnpaidCheckout(unpaidId)
    }
    setGuestsCount(next)
    setAddonQuantities((current) =>
      clampAddonQuantities(current, listingAddons, next, addonRemaining),
    )
  }

  function findCachedSession(sessionId) {
    if (!sessionId) return null
    const fromList = (allSessions ?? []).find((row) => row.id === sessionId)
    if (fromList) return fromList
    for (const rows of Object.values(sessionsByMonth)) {
      const found = rows?.find((row) => row.id === sessionId)
      if (found) return found
    }
    return null
  }

  async function applyPromo(event) {
    event?.preventDefault?.()
    const code = normalisePromoCode(promoInput)
    if (!code) {
      setPromoError('Codes are 3 to 20 letters or numbers.')
      return
    }
    setPromoChecking(true)
    setPromoError('')
    const {
      data: { session },
    } = await supabase.auth.getSession()
    const { data, error: fnError } = await supabase.functions.invoke('check-promo-code', {
      body: { code },
      headers: { Authorization: `Bearer ${session?.access_token}` },
    })
    setPromoChecking(false)
    if (fnError || data?.error || !data?.promo) {
      setPromoError(await edgeFunctionErrorMessage(fnError, data))
      return
    }
    setPromo(data.promo)
    setPromoInput('')
    track(EVENTS.promoApplied, { listing_id: listing?.id, code })
  }

  function removePromo() {
    setPromo(null)
    setPromoOpen(false)
    setPromoError('')
  }

  async function startPayment(paymentRail) {
    const {
      data: { session },
    } = await supabase.auth.getSession()

    if (!session || !checkoutSessionId) return

    if (paymentRail === 'paynow' && isPayNowTooFarAhead(findCachedSession(checkoutSessionId)?.starts_at)) {
      setPayNowBlockedByServer(true)
      setCheckoutRail('card')
      return
    }

    const shownCharge = withPromo(
      calculateBookingCharge({
        lessonCents: discountedLessonCents(
          listing.price_per_person,
          guestsCount,
          groupPricing,
        ),
        addons: pickedAddonLines(listingAddons, addonQuantities),
        rail: paymentRail,
        seats: guestsCount,
      }),
      promo,
      paymentRail,
    )
    const shownAmount = shownCharge.totalAmount

    setCheckoutRail(paymentRail)
    setBookingLoading(true)
    track(EVENTS.paymentMethodChosen, {
      listing_id: listing?.id,
      rail: paymentRail,
      guests: guestsCount,
      total_cents: shownAmount,
    })
    setPaymentError('')

    const picked = pickedAddonLines(listingAddons, addonQuantities)
    const { data, error: fnError } = await supabase.functions.invoke('create-payment-intent', {
      body: {
        session_id: checkoutSessionId,
        guests_count: guestsCount,
        payment_rail: paymentRail,
        addons: checkoutAddonPayload(picked),
        addon_note: addonNote.trim() || null,
        ...(currentAttribution() ? { attribution: currentAttribution() } : {}),
        ...(shownCharge.promoDiscount > 0 ? { promo_code: promo.code } : {}),
      },
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    })

    setBookingLoading(false)

    if (fnError || data?.error) {
      const message = await edgeFunctionErrorMessage(fnError, data)
      if (data?.code === 'promo_unavailable') {
        setPromo(null)
        setPromoOpen(true)
        setPromoError(message)
        setPaymentError('')
        return
      }
      if (isPayNowTooFarAheadError(data, message)) {
        setPayNowBlockedByServer(true)
        setCheckoutRail('card')
        setPaymentError('')
        return
      }
      setPaymentError(message)
      return
    }

    if (!data?.clientSecret || !data?.booking_id) {
      setPaymentError('Failed to start payment. Please try again.')
      return
    }

    if (data.total_amount !== shownAmount) {
      console.error('checkout price mismatch', {
        shown: shownAmount,
        server: data.total_amount,
      })
      setPaymentError('The price has changed. Please refresh.')
      void abandonUnpaidCheckout(data.booking_id)
      return
    }

    setClientSecret(data.clientSecret)
    setBookingId(data.booking_id)
    setTotalAmount(data.total_amount)
  }

  if (loading) {
    return <PageLoader />
  }

  if (error || !listing) {
    return (
      <div className="page page--narrow page--centered">
        <p className="error-message">{error || 'Listing not found.'}</p>
        <Link to="/" className="back-link">
          ← Back to browse
        </Link>
      </div>
    )
  }

  const host = listing.users
  const areaLabel = visibleAreaLabel(revealedAddress, listing.area)
  // Several locations (00059): "Tampines + 1 more"; addresses live in Where you'll be.
  const factsArea = places.several ? areasLine(places.active) : areaLabel
  const photos = listing.photo_urls?.length ? listing.photo_urls : []
  const groupPricing = listing.group_pricing !== false
  const pickedAddons = pickedAddonLines(listingAddons, addonQuantities)
  const lessonCents = discountedLessonCents(listing.price_per_person, guestsCount, groupPricing)
  const cardCharge = withPromo(
    calculateBookingCharge({
      lessonCents,
      addons: pickedAddons,
      rail: 'card',
      seats: guestsCount,
    }),
    promo,
    'card',
  )
  const paynowCharge = withPromo(
    calculateBookingCharge({
      lessonCents,
      addons: pickedAddons,
      rail: 'paynow',
      seats: guestsCount,
    }),
    promo,
    'paynow',
  )
  const cardPrice = checkoutSessionId
    ? cardCharge.totalAmount
    : guestFacingPriceCents(listing.price_per_person, 1, groupPricing)
  const paynowPrice = paynowCharge.totalAmount
  const canTakePayments = hostCanTakePayments()
  const isOwnListing = viewerIsHost()
  const publicSessionRange = isOwnListing || canTakePayments ? sessionRange : null

  const monthCacheKey = visibleMonth ? `${id}:${visibleMonth}` : null
  const monthSessions = monthCacheKey ? sessionsByMonth[monthCacheKey] : undefined
  // Guests never see a session past the booking cutoff: it can't be booked, and
  // a day of "Booking closed" cards is a dead end. The host still sees them.
  const shownMonthSessions =
    monthSessions && !isOwnListing ? withoutClosed(monthSessions, listing.booking_cutoff_hours) : monthSessions
  const activeTypes = sessionTypes.active
  const filterType = activeTypes.find((type) => type.id === typeFilter) ?? null
  const multiPlace = places.several
  const hasPickers = multiPlace || activeTypes.length > 1
  const shownPlace = multiPlace ? (places.active.find((place) => place.id === placeFilter) ?? null) : null
  /** A session's place, only when the listing runs at several. */
  const placeOf = (session) => (multiPlace ? (places.byId[session?.location_id]?.name ?? '') : '')
  const sessionsByDay = monthSessions
    ? groupSessionsByDay(
        sessionsAt(sessionsOfType(shownMonthSessions, filterType?.id), shownPlace?.id),
        visibleMonth,
      )
    : {}
  const countsByDay = Object.fromEntries(
    Object.entries(sessionsByDay).map(([dateKey, daySessions]) => [dateKey, daySessions.length])
  )
  const activeDateKey = sessionsByDay[selectedDateKey]
    ? selectedDateKey
    : (Object.keys(sessionsByDay).sort()[0] ?? null)
  const daySessions = activeDateKey ? sessionsByDay[activeDateKey] : []
  const checkoutSession =
    daySessions.find((session) => session.id === checkoutSessionId) ??
    (allSessions ?? []).find((session) => session.id === checkoutSessionId) ??
    null
  const cutoffHours = listing.booking_cutoff_hours

  /**
   * After a class or place filter: stay on this month when it still has a
   * matching date, otherwise jump to the first one the guest can book.
   */
  function landOn(sessions, classId) {
    const shown = sessionsOfClass(sessions, classId)
    if (shown.some((session) => singaporeMonthKey(session.starts_at) === visibleMonth)) return
    const land = landingFor(sessions, classId, { cutoffHours })
    if (!land.monthKey) return
    setVisibleMonth(land.monthKey)
    setSelectedDateKey(land.dateKey)
  }

  /** Does this class run at this place (either may be "any")? */
  function runsAt(classId, placeId) {
    if (!classId || !placeId || !allSessions) return true
    return upcoming(matching(allSessions, { classId, placeId })).length > 0
  }

  /**
   * The Where field and the place list on the left are one choice. A place
   * without the chosen class shows every class again.
   */
  function choosePlace(nextId) {
    const classId = runsAt(typeFilter, nextId) ? typeFilter : null
    setPlaceFilter(nextId)
    setTypeFilter(classId)
    if (allSessions) landOn(sessionsAt(allSessions, nextId), classId)
  }

  /**
   * The What you'll make field and the class cards are one choice. A class
   * that doesn't run at the chosen place shows every place again.
   */
  function chooseClass(nextId) {
    const placeId = runsAt(nextId, shownPlace?.id ?? null) ? (shownPlace?.id ?? null) : null
    setTypeFilter(nextId)
    setPlaceFilter(placeId)
    if (allSessions) landOn(sessionsAt(allSessions, placeId), nextId)
  }

  /** Left-side "See dates": pick, and bring the booking card into view on phones. */
  function seeDates(pick) {
    pick()
    if (window.matchMedia?.('(max-width: 1023px)').matches) {
      bookingRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    }
  }
  const checkoutTypeName = sessionTypes.byId[checkoutSession?.type_id]?.name ?? ''
  const checkoutPlaceName = placeOf(checkoutSession)
  const paynowBlocked =
    payNowBlockedByServer || isPayNowTooFarAhead(checkoutSession?.starts_at)
  const displayRail = paynowBlocked || checkoutRail !== 'paynow' ? 'card' : 'paynow'
  const checkoutPrice = checkoutSessionId
    ? displayRail === 'paynow'
      ? paynowCharge.totalAmount
      : cardCharge.totalAmount
    : guestFacingPriceCents(listing.price_per_person, 1, groupPricing)
  const listingRating =
    reviews.length > 0
      ? reviews.reduce((sum, review) => sum + Number(review.rating || 0), 0) / reviews.length
      : null
  // When every review the host has is on this listing, the host's rating is the
  // listing's rating; the facts row already shows it, so the host card skips it.
  const hostRatingRepeats = listingRating != null && hostRating.reviewCount <= reviews.length
  const showBookBar = Boolean(publicSessionRange) && !checkoutSessionId && !isOwnListing
  const nextHint = checkoutSession
    ? nextGroupTierHint(
        guestsCount,
        groupPricing,
        Math.min(checkoutSession.spots_remaining, MAX_GUESTS_PER_BOOKING),
      )
    : ''
  // Booking together vs everyone booking alone, card prices. While the
  // bring-a-friend waiver is on (DECISIONS.md, 8 November 2026) this includes
  // the friends' booking fees; since 2 December 2026 it is the group discount
  // and the S$2.50 floor paid once.
  const friendSavingCents = bookTogetherSavingCents(listing.price_per_person, 2, groupPricing)
  const togetherSavingCents = bookTogetherSavingCents(listing.price_per_person, guestsCount, groupPricing)
  const maxBookable = checkoutSession
    ? Math.min(checkoutSession.spots_remaining, MAX_GUESTS_PER_BOOKING)
    : Math.min(Number(listing.max_guests) || MAX_GUESTS_PER_BOOKING, MAX_GUESTS_PER_BOOKING)
  const canBringFriend = maxBookable > 1 && friendSavingCents > 0

  function renderDaySessions() {
    if (!monthSessions) {
      return monthError?.cacheKey === monthCacheKey ? (
        <p className="error-message">{monthError.message}</p>
      ) : (
        <p className="hint">Loading sessions…</p>
      )
    }

    if (!activeDateKey) {
      return (
        <p className="empty-state">
          No {filterType ? `${filterType.name} ` : ''}sessions{shownPlace ? ` at ${shownPlace.name}` : ''} in{' '}
          {formatMonthTitle(visibleMonth)}.
        </p>
      )
    }

    return (
      <>
        <h3 className="session-day__title">
          {formatDayTitle(activeDateKey)} · {sessionCountLabel(daySessions.length)}
        </h3>
        {daySessions.map((session) => {
          // A time names only what the guest hasn't picked yet.
          const className = filterType || activeTypes.length < 2 ? '' : (sessionTypes.byId[session.type_id]?.name ?? '')
          const placeName = shownPlace ? '' : placeOf(session)
          return (
          <div key={session.id} className="session-card">
            <div className="session-card__info">
              <p className="session-card__when">
                <span id={`session-${session.id}-time`} className="session-card__date">
                  {sessionTimeRange(session, listing)}
                </span>
                <span
                  className={`session-card__meta${
                    isLowSpots(session.spots_remaining) ? ' session-card__meta--low' : ''
                  }`}
                >
                  {spotsLabel(session.spots_remaining)}
                </span>
              </p>
              {className || placeName ? (
                <p className="session-card__what">
                  {className ? <span className="session-card__type">{className}</span> : null}
                  {className && placeName ? <span aria-hidden="true"> · </span> : null}
                  {placeName ? (
                    <span className="session-card__place">
                      <Icon name="pin" size={14} />
                      {placeName}
                    </span>
                  ) : null}
                </p>
              ) : null}
            </div>
            <div className="session-card__actions">
              {isBookingClosed(session.starts_at, listing.booking_cutoff_hours) ? (
                <p className="session-card__closed">Booking closed</p>
              ) : (
                <button
                  type="button"
                  onClick={() => handleBook(session.id)}
                  disabled={session.spots_remaining === 0 || !canTakePayments || isOwnListing}
                  aria-describedby={`session-${session.id}-time`}
                  className="btn btn--book"
                >
                  Book
                </button>
              )}
            </div>
          </div>
          )
        })}
      </>
    )
  }

  const hostName = publicName(host) || 'Anonymous'
  const hostProfile = listing.host_id ? `/u/${listing.host_id}` : null
  const reportHref = reportMailto({
    subject: listingReportSubject(listing.title),
    url: typeof window === 'undefined' ? '' : window.location.href,
    id: listing.id,
  })
  const duration = formatDuration(listing.duration_mins)
  const maxGuests = Number(listing.max_guests)
  // The code comes off last (after the PayNow saving), so the PayNow saving and
  // its badge are the same with or without a code, and the receipt reads card
  // price, PayNow saving, promo.
  const cardTotalBeforePromo = cardCharge.totalAmount + cardCharge.promoDiscount
  const paynowTotalBeforePromo = paynowCharge.totalAmount + paynowCharge.promoDiscount
  const paynowSaving = cardTotalBeforePromo - paynowTotalBeforePromo
  const showPaynowSaving = displayRail === 'paynow' && paynowSaving > 0
  const paynowRatePercent = Math.round(paynowDiscountRate(cardTotalBeforePromo) * 100)
  const promoDiscount = displayRail === 'paynow' ? paynowCharge.promoDiscount : cardCharge.promoDiscount
  const checkoutPriceBeforePromo = displayRail === 'paynow' ? paynowTotalBeforePromo : cardTotalBeforePromo
  // What the code asks for on this booking, before the booking-fee cap.
  const promoRequested = promo ? promoRequestedCents(promo, checkoutPriceBeforePromo) : 0
  // "$224 × 1 guest" when the card price splits evenly per guest.
  const cardLessonPerGuest =
    cardCharge.cardLessonTotal % guestsCount === 0 ? cardCharge.cardLessonTotal / guestsCount : null

  function closePromoField() {
    setPromoOpen(false)
    setPromoInput('')
    setPromoError('')
  }

  // The note opens inside the booking box, next to who it's for.
  function renderHostNote() {
    if (!noteOpen && !addonNote) {
      return (
        <button type="button" className="checkout-summary__note-link" onClick={() => setNoteOpen(true)}>
          <Icon name="chat" size={18} />
          <span className="checkout-summary__note-label">Add a note for {hostName}</span>
          <span className="checkout-summary__optional" aria-hidden="true">
            Optional
          </span>
        </button>
      )
    }
    return (
      <div className="checkout-summary__note">
        <div className="checkout-summary__note-head">
          <label htmlFor="checkout-host-note" className="checkout-summary__note-title">
            <Icon name="chat" size={18} />
            Note for {hostName}
          </label>
          <button
            type="button"
            className="checkout-link"
            onClick={() => {
              setAddonNote('')
              setNoteOpen(false)
            }}
          >
            Remove
          </button>
        </div>
        <textarea
          id="checkout-host-note"
          className="input checkout-summary__note-input"
          rows={2}
          maxLength={120}
          autoFocus={noteOpen && !addonNote}
          value={addonNote}
          onChange={(event) => setAddonNote(event.target.value.slice(0, 120))}
        />
        <p className="checkout-summary__note-hint">{hostName} sees this with your booking.</p>
      </div>
    )
  }

  // Right under the total it changes. Applied: what the code really takes off,
  // and why when that is less than it asks for (it only comes off our fee).
  function renderPromoApplied() {
    if (!promo) return null
    if (promoDiscount <= 0) {
      return (
        <div className="checkout-promo checkout-promo--idle">
          <p className="checkout-promo__applied">
            <span className="checkout-promo__code">
              <Icon name="tag" size={16} />
              <strong>{promo.code}</strong>
            </span>
            <button type="button" className="checkout-link" onClick={removePromo}>
              Remove
            </button>
          </p>
          <p className="checkout-promo__hint">
            {promo.min_spend_cents && checkoutPriceBeforePromo < promo.min_spend_cents ? (
              <>
                Works on bookings from <FormattedPrice cents={promo.min_spend_cents} />.
              </>
            ) : (
              "This code doesn't take anything off this booking."
            )}
          </p>
        </div>
      )
    }
    return (
      <div className="checkout-promo checkout-promo--applied">
        <p className="checkout-promo__applied">
          <span className="checkout-promo__code">
            <Icon name="tag" size={16} />
            <span>
              <strong>{promo.code}</strong> · <FormattedPrice cents={promoDiscount} /> off
            </span>
          </span>
          <button type="button" className="checkout-link" onClick={removePromo}>
            Remove
          </button>
        </p>
        {promoRequested > promoDiscount ? (
          <p className="checkout-promo__hint">
            Codes come off the booking fee, so <FormattedPrice cents={promoDiscount} /> of the{' '}
            <FormattedPrice cents={promoRequested} /> applies here.
          </p>
        ) : null}
      </div>
    )
  }

  function renderPromoField() {
    if (promo || !promoOpen) return null
    return (
      <form className="checkout-promo" onSubmit={applyPromo} noValidate>
        <div className="checkout-promo__row">
          <span className={`checkout-promo__field${promoError ? ' checkout-promo__field--error' : ''}`}>
            <Icon name="tag" size={16} />
            <input
              id="checkout-promo"
              className="checkout-promo__input"
              aria-label="Promo code"
              aria-invalid={promoError ? 'true' : undefined}
              aria-describedby={promoError ? 'checkout-promo-error' : undefined}
              value={promoInput}
              onChange={(e) => {
                setPromoInput(e.target.value.toUpperCase())
                if (promoError) setPromoError('')
              }}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </span>
          <Button
            type="submit"
            className="checkout-promo__apply"
            disabled={!promoInput.trim()}
            loading={promoChecking}
            loadingLabel="Checking code"
          >
            Apply
          </Button>
        </div>
        {promoError ? (
          <p id="checkout-promo-error" className="checkout-promo__error" role="alert">
            <Icon name="info" size={16} />
            {promoError}
          </p>
        ) : null}
      </form>
    )
  }

  function renderCheckout() {
    return (
      <section className="checkout" aria-labelledby="checkout-title">
        <header className="checkout__header">
          <button type="button" className="checkout__back" aria-label="Cancel" onClick={cancelPayment}>
            <Icon name="chevronLeft" size={22} />
          </button>
          <h3 id="checkout-title" className="checkout__title">
            Confirm and pay
          </h3>
        </header>

        <div className="checkout__body">
          {paymentError && <p className="error-message checkout__error">{paymentError}</p>}

          {checkoutSession && (
            <div className="checkout-summary">
              <div className="checkout-summary__main">
                {photos[0] ? (
                  <img src={photos[0]} alt="" className="checkout-summary__photo" />
                ) : (
                  <span className="checkout-summary__photo" aria-hidden="true" />
                )}
                <div className="checkout-summary__copy">
                  <p className="checkout-summary__title">{listing.title}</p>
                  <p className="checkout-summary__meta">
                    with {hostName}
                    {checkoutPlaceName || listing.area ? ` · ${checkoutPlaceName || listing.area}` : ''}
                  </p>
                  {checkoutTypeName ? <p className="session-card__type">{checkoutTypeName}</p> : null}
                  <p className="session-card__date">{formatSessionDay(checkoutSession.starts_at)}</p>
                  <p className="session-card__meta">
                    {formatSessionTime(checkoutSession.starts_at)} ·{' '}
                    {formatDuration(checkoutSession.duration_mins)}
                  </p>
                </div>
                <button type="button" className="checkout-summary__change" onClick={cancelPayment}>
                  Change
                </button>
              </div>
              {clientSecret ? null : renderHostNote()}
            </div>
          )}

          {!clientSecret ? (
            <>
              {checkoutSession && (
                <div className="guest-stepper">
                  <div className="guest-stepper__row">
                    <div>
                      <p className="guest-stepper__label">Guests</p>
                      {isLowSpots(checkoutSession.spots_remaining) ? (
                        <p className="guest-stepper__spots guest-stepper__spots--low">
                          {spotsLabel(checkoutSession.spots_remaining)} in this session
                        </p>
                      ) : null}
                      {guestsCount > 1 && togetherSavingCents > 0 ? (
                        <p className="guest-stepper__saving">
                          Group price applied, you save {formatCents(togetherSavingCents)}
                        </p>
                      ) : guestsCount === 1 && canBringFriend ? (
                        <button
                          type="button"
                          className="guest-stepper__hint"
                          onClick={() => changeGuests(2)}
                        >
                          Add a friend and save {formatCents(friendSavingCents)}
                        </button>
                      ) : nextHint ? (
                        <button
                          type="button"
                          className="guest-stepper__hint"
                          onClick={() => changeGuests(guestsCount + 1)}
                        >
                          {nextHint}
                        </button>
                      ) : null}
                    </div>
                    <div className="guest-stepper__controls">
                      <button
                        type="button"
                        className="guest-stepper__btn"
                        aria-label="Fewer guests"
                        disabled={guestsCount <= 1 || bookingLoading}
                        onClick={() => changeGuests(guestsCount - 1)}
                      >
                        −
                      </button>
                      <span className="guest-stepper__count" aria-live="polite">
                        {guestsCount}
                      </span>
                      <button
                        type="button"
                        className="guest-stepper__btn"
                        aria-label="More guests"
                        disabled={
                          bookingLoading ||
                          guestsCount >=
                            Math.min(checkoutSession.spots_remaining, MAX_GUESTS_PER_BOOKING)
                        }
                        onClick={() => changeGuests(guestsCount + 1)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {addonsAvailable && listingAddons.length > 0 ? (
                <CheckoutAddons
                  addons={listingAddons}
                  quantities={addonQuantities}
                  guestsCount={guestsCount}
                  remainingById={addonRemaining}
                  onApply={(next) =>
                    setAddonQuantities(
                      clampAddonQuantities(next, listingAddons, guestsCount, addonRemaining),
                    )
                  }
                />
              ) : null}

              <div className="payment-rails" role="radiogroup" aria-labelledby="pay-with-label">
                <p className="checkout__label" id="pay-with-label">
                  Pay with
                </p>
                <button
                  type="button"
                  role="radio"
                  className="payment-rail payment-rail--paynow"
                  disabled={paynowBlocked || bookingLoading}
                  aria-checked={!paynowBlocked && displayRail === 'paynow'}
                  onClick={() => setCheckoutRail('paynow')}
                >
                  <span className="payment-rail__radio" aria-hidden="true" />
                  <span className="payment-rail__copy">
                    <span className="payment-rail__name">PayNow</span>
                  </span>
                  {paynowBlocked || paynowSaving <= 0 ? null : (
                    <span className="paynow-badge paynow-badge--fill">
                      Save <FormattedPrice cents={paynowSaving} />
                    </span>
                  )}
                </button>
                {paynowBlocked ? (
                  <p className="payment-rails__hint">{PAYNOW_TOO_FAR_AHEAD_MESSAGE}</p>
                ) : null}
                <button
                  type="button"
                  role="radio"
                  className="payment-rail"
                  disabled={bookingLoading}
                  aria-checked={paynowBlocked || displayRail === 'card'}
                  onClick={() => setCheckoutRail('card')}
                >
                  <span className="payment-rail__radio" aria-hidden="true" />
                  <span className="payment-rail__copy">
                    <span className="payment-rail__name">Card</span>
                  </span>
                  <span className="payment-rail__hint">Credit or debit card</span>
                </button>
              </div>

              <div className="checkout-total">
                <p className="checkout-total__row">
                  <span>Total, all in</span>
                  <span className="checkout-total__amounts">
                    {promoDiscount > 0 ? (
                      <s className="checkout-total__was">
                        <span className="visually-hidden">Was </span>
                        <FormattedPrice cents={checkoutPriceBeforePromo} />
                      </s>
                    ) : null}
                    <span className="checkout-total__amount">
                      <FormattedPrice cents={checkoutPrice} />
                    </span>
                  </span>
                </p>
                {renderPromoField()}
                {renderPromoApplied()}
                <div className="checkout-total__links">
                  <button
                    type="button"
                    className="checkout-total__toggle"
                    aria-expanded={breakdownOpen}
                    aria-controls="price-breakdown"
                    onClick={() => setBreakdownOpen((open) => !open)}
                  >
                    {breakdownOpen ? 'Hide price breakdown' : 'Show price breakdown'}
                  </button>
                  {promo ? null : promoOpen ? (
                    <button
                      type="button"
                      className="checkout-total__toggle"
                      aria-label="Cancel promo code"
                      onClick={closePromoField}
                    >
                      Cancel
                    </button>
                  ) : (
                    <button type="button" className="checkout-total__toggle" onClick={() => setPromoOpen(true)}>
                      Add a promo code
                    </button>
                  )}
                </div>
                {breakdownOpen ? (
                  <div id="price-breakdown" className="price-breakdown">
                    <p className="price-breakdown__row">
                      <span>
                        {cardLessonPerGuest != null ? (
                          <>
                            <FormattedPrice cents={cardLessonPerGuest} /> × {guestsCount} guest
                            {guestsCount === 1 ? '' : 's'}
                          </>
                        ) : (
                          <>
                            {guestsCount} guest{guestsCount === 1 ? '' : 's'}, all in
                          </>
                        )}
                      </span>
                      <span className="price-breakdown__amount">
                        <FormattedPrice cents={cardCharge.cardLessonTotal} />
                      </span>
                    </p>
                    {pickedAddons.map((addon) => (
                      <p key={addon.id} className="price-breakdown__row">
                        <span>{addonLineLabel(addon.name, addon.quantity)}</span>
                        <span className="price-breakdown__amount">
                          <FormattedPrice cents={addonGuestUnitCents(addon.hostUnitCents) * addon.quantity} />
                        </span>
                      </p>
                    ))}
                    {showPaynowSaving ? (
                      <p className="price-breakdown__row price-breakdown__row--saving">
                        <span>PayNow saving ({paynowRatePercent}%)</span>
                        <span className="price-breakdown__amount">
                          −<FormattedPrice cents={paynowSaving} />
                        </span>
                      </p>
                    ) : null}
                    {promoDiscount > 0 ? (
                      <p className="price-breakdown__row price-breakdown__row--saving">
                        <span>Promo {promo?.code}</span>
                        <span className="price-breakdown__amount">
                          −<FormattedPrice cents={promoDiscount} />
                        </span>
                      </p>
                    ) : null}
                    <p className="price-breakdown__note">Booking fee included. Nothing extra at the door.</p>
                  </div>
                ) : null}
              </div>

              <div className="checkout-pay-bar">
                <Button
                  className="checkout-pay"
                  loading={bookingLoading}
                  loadingLabel="Getting your payment ready"
                  onClick={() => startPayment(displayRail)}
                >
                  {/* One span: the button lays out its children with a gap. */}
                  <span className="checkout-pay__label">
                    Pay <FormattedPrice cents={checkoutPrice} />{' '}
                    {displayRail === 'paynow' ? 'with PayNow' : 'by card'}
                  </span>
                </Button>
                <p className="payment-agree">
                  Refund minus the booking fee if you cancel 48+ hours before. By booking, you agree
                  to the <Link to="/terms#part-3-booking">Booking terms</Link> and{' '}
                  <Link to="/cancellation-policy">Cancellation Policy</Link>.
                </p>
              </div>
            </>
          ) : checkoutRail === 'paynow' ? (
            <PayNowPanel
              key={clientSecret}
              stripePromise={stripePromise}
              clientSecret={clientSecret}
              totalAmount={totalAmount}
              onPaid={handlePaymentSuccess}
              onTimedOut={() => void abandonUnpaidCheckout(bookingId)}
              onPayByCard={switchPayNowToCard}
              onStartAgain={returnToCheckout}
            />
          ) : (
            <Elements stripe={stripePromise} options={{ clientSecret }}>
              <CheckoutForm
                totalAmount={totalAmount}
                bookingId={bookingId}
                onSuccess={handlePaymentSuccess}
                onPaymentFailed={() => void abandonUnpaidCheckout(bookingId)}
              />
            </Elements>
          )}
        </div>
      </section>
    )
  }

  return (
    <div
      className={`page page--detail page--listing${showBookBar ? ' page--with-book-bar' : ''}`}
    >
      <BackRowActions>
        <button type="button" className="share-button" aria-label="Share" onClick={shareListing}>
          <Icon name="share" size={18} />
        </button>
      </BackRowActions>
      {shareNote ? (
        <p className="share-note" role="status">
          {shareNote}
        </p>
      ) : null}

      {isOwnListing && listing.review_status && listing.review_status !== 'approved' ? (
        <div className="detail-review-banner" role="status">
          <p className="detail-review-banner__title">
            {listing.review_status === 'changes_requested'
              ? 'One thing to change before guests can see this'
              : 'Only you can see this for now'}
          </p>
          <p className="detail-review-banner__body">
            {listing.review_status === 'changes_requested' ? (
              <>
                See the note on your <Link to="/hosting">Hosting</Link> page, then{' '}
                <Link to={`/edit-listing/${listing.id}`}>edit your listing</Link>.
              </>
            ) : (
              "We're taking a quick look before it goes live. We'll email you when it does."
            )}
          </p>
        </div>
      ) : null}

      {photos.length > 0 ? (
        <div className="detail-gallery">
          <div
            className="detail-gallery__scroller"
            data-photo-count={Math.min(photos.length, MOSAIC_VISIBLE_PHOTOS)}
            onScroll={trackGalleryPosition}
          >
            {photos.map((url, i) => (
              <button
                key={url}
                type="button"
                className="detail-gallery__photo"
                aria-label={`View photo ${i + 1} of ${photos.length}`}
                onClick={() => setLightboxIndex(i)}
              >
                <img src={url} alt={`${listing.title} ${i + 1}`} />
              </button>
            ))}
          </div>
          {photos.length > MOSAIC_VISIBLE_PHOTOS ? (
            <button
              type="button"
              className="detail-gallery__show-all"
              onClick={() => setLightboxIndex(0)}
            >
              Show all {photos.length} photos
            </button>
          ) : null}
          {photos.length > 1 && (
            <>
              <div className="detail-gallery__dots" aria-hidden="true">
                {photos.map((url, i) => (
                  <span
                    key={url}
                    className={`detail-gallery__dot${i === activePhoto ? ' detail-gallery__dot--active' : ''}`}
                  />
                ))}
              </div>
              <span className="detail-gallery__count" aria-hidden="true">
                {activePhoto + 1} / {photos.length}
              </span>
            </>
          )}
        </div>
      ) : (
        <div className="detail-gallery__placeholder" aria-hidden="true">
          <Icon name="camera" size={56} strokeWidth={1.2} />
        </div>
      )}

      {lightboxIndex !== null && (
        <PhotoLightbox
          photos={photos}
          title={listing.title}
          startIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}

      <div className="detail-layout">
        <div className="detail-main">
          {listing.category ? <span className="detail-category">{listing.category}</span> : null}
          <h1 className="detail-title">{listing.title}</h1>
          {duration || maxGuests > 0 || factsArea || listingRating ? (
            <div className="detail-facts">
              {duration ? (
                <p className="detail-fact">
                  <Icon name="clock" size={17} />
                  {duration}
                </p>
              ) : null}
              {maxGuests > 0 ? (
                <p className="detail-fact">
                  <Icon name="users" size={17} />
                  Up to {maxGuests} guest{maxGuests === 1 ? '' : 's'}
                </p>
              ) : null}
              {factsArea ? (
                <p className="detail-fact detail-area">
                  <Icon name="pin" size={17} />
                  {factsArea}
                </p>
              ) : null}
              {listingRating ? (
                <a href="#reviews" className="detail-fact detail-fact--link">
                  <Icon name="star" size={17} />
                  {listingRating.toFixed(1)} · {reviews.length} review{reviews.length === 1 ? '' : 's'}
                </a>
              ) : null}
            </div>
          ) : null}

          <div className="detail-host">
            <div className="detail-host__top">
              <HostAvatar host={host} />
              <div className="detail-host__copy">
                <p className="detail-host__label">Your host</p>
                <p className="detail-host__name">
                  {hostProfile ? (
                    <Link to={hostProfile} className="detail-host__link">
                      {hostName}
                    </Link>
                  ) : (
                    hostName
                  )}
                </p>
                {hostVerified ? <VerifiedBadge /> : null}
                {hostRatingRepeats ? null : (
                  <HostRating average={hostRating.average} reviewCount={hostRating.reviewCount} />
                )}
              </div>
            </div>
            {typeof host?.bio === 'string' && host.bio.trim() ? (
              <BioPreview bio={host.bio} />
            ) : null}
            {hostProfile ? (
              <Link to={hostProfile} className="detail-host__profile">
                View {hostName}&apos;s profile
              </Link>
            ) : null}
            {!messagesEnabled() || (viewerId && viewerId === listing.host_id) ? null : (
              <Link to={`/messages/ask?listing=${encodeURIComponent(listing.id)}`} className="detail-host__ask">
                <Icon name="chat" size={16} />
                Ask {hostName} a question
              </Link>
            )}
          </div>

          <section className="detail-section">
            <h2 className="detail-section__title">About this experience</h2>
            <p className="detail-description">{listing.description}</p>
          </section>

          {hasClasses ? (
            <ClassCards
              classes={activeTypes}
              sessions={allSessions ?? []}
              places={multiPlace ? places.active : []}
              filterId={typeFilter}
              onPick={(nextId) => seeDates(() => chooseClass(nextId))}
            />
          ) : null}

          {listing.whats_provided?.length > 0 || listing.what_to_bring?.length > 0 ? (
            <div className="detail-pair">
              {listing.whats_provided?.length > 0 ? (
                <section className="detail-section">
                  <h2 className="detail-section__title">What&apos;s provided</h2>
                  <ul className="detail-list detail-list--checks">
                    {listing.whats_provided.map((item) => (
                      <li key={item}>
                        <Icon name="check" size={18} strokeWidth={2.4} />
                        {item}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {listing.what_to_bring?.length > 0 ? (
                <section className="detail-section">
                  <h2 className="detail-section__title">What to bring</h2>
                  <ul className="detail-list detail-list--checks detail-list--bring">
                    {listing.what_to_bring.map((item) => (
                      <li key={item}>
                        <span className="detail-list__dot" aria-hidden="true" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          ) : null}
        </div>

        <aside id="booking" ref={bookingRef} className="detail-sidebar">
          <div className={`detail-booking-card${checkoutSessionId ? ' detail-booking-card--checkout' : ''}`}>
            <p className="detail-booking-card__price">
              <FormattedPrice cents={checkoutPrice} />
              {!checkoutSessionId && <span className="detail-booking-card__unit"> / person</span>}
            </p>
            {!checkoutSessionId && publicSessionRange && (
              <p className="detail-booking-card__note">
                {hasPickers ? (
                  <>
                    {/* Phones show the price in the bottom bar, so this reads as the section title. */}
                    <span className="detail-booking-card__phone-title">Pick a date</span>
                    <span className="detail-booking-card__fees">
                      Booking fee included.
                      <span className="detail-booking-card__same">
                        {samePriceLine({ places: multiPlace, classes: activeTypes.length > 1 })}
                      </span>
                    </span>
                  </>
                ) : (
                  'Pick a date, then a time'
                )}
              </p>
            )}
            {!checkoutSessionId && publicSessionRange && canBringFriend && !isOwnListing && (
              <p className="bring-friend bring-friend--line">
                <Icon name="users" size={16} strokeWidth={2} className="bring-friend__icon" />
                <span>
                  <strong>Bring a friend, save {formatCents(friendSavingCents)}.</strong>{' '}
                  {BRING_A_FRIEND_FEE_WAIVER
                    ? 'Their seat skips the booking fee.'
                    : 'Booking together costs less than booking alone.'}
                </span>
              </p>
            )}

            {paymentError && !checkoutSessionId && (
              <p className="error-message detail-booking-card__error">{paymentError}</p>
            )}

            {checkoutSessionId && renderCheckout()}

            {!publicSessionRange && isOwnListing && (
              <p className="empty-state">No upcoming sessions yet. Add dates from your Hosting tab.</p>
            )}
            {!publicSessionRange && !isOwnListing && (
              <DateRequestPanel
                key={id}
                listingId={id}
                hostName={hostName}
                viewerId={viewerId}
                classes={activeTypes}
                places={multiPlace ? places.active : []}
                maxGuests={listing.max_guests}
                cutoffHours={cutoffHours}
                acceptsRequests={acceptsDateRequests(listing)}
              />
            )}

            {publicSessionRange && !checkoutSessionId && hasPickers ? (
              <BookingPickers
                sessions={allSessions}
                places={multiPlace ? places.active : []}
                classes={activeTypes}
                placeId={shownPlace?.id ?? null}
                classId={filterType?.id ?? null}
                onPlace={choosePlace}
                onClass={chooseClass}
              />
            ) : null}

            {publicSessionRange && !checkoutSessionId && (
              <>
                <div className="detail-calendar">
                  <SessionCalendar
                    monthKey={visibleMonth}
                    countsByDay={countsByDay}
                    selectedDateKey={activeDateKey}
                    todayKey={publicSessionRange.todayKey}
                    onSelectDate={setSelectedDateKey}
                    onPrevMonth={() => showMonth(shiftMonth(visibleMonth, -1))}
                    onNextMonth={() => showMonth(shiftMonth(visibleMonth, 1))}
                    canGoPrev={visibleMonth > publicSessionRange.firstMonth}
                    canGoNext={visibleMonth < publicSessionRange.lastMonth}
                    loading={!monthSessions}
                  />
                </div>
                <div className="session-day">{renderDaySessions()}</div>
                {/* Not while a ?book= return is about to open checkout. */}
                {isOwnListing || pendingBook || resumingBook ? null : (
                  <DateRequestPanel
                    key={`${id}-dates`}
                    listingId={id}
                    hostName={hostName}
                    viewerId={viewerId}
                    hasDates
                    classes={activeTypes}
                    places={multiPlace ? places.active : []}
                    maxGuests={listing.max_guests}
                    cutoffHours={cutoffHours}
                    acceptsRequests={acceptsDateRequests(listing)}
                  />
                )}
              </>
            )}

            {isOwnListing && sessionRange && (
              <p className="hint detail-booking-card__hint">
                This is your own listing. Hosts cannot book their own sessions.
              </p>
            )}

            {isOwnListing && sessionRange && !canTakePayments && (
              <p className="hint detail-booking-card__hint">
                Guests can&apos;t book until your payouts are set up.{' '}
                <Link to={`/u/${listing.host_id}?tab=hosting`}>Set up payouts</Link>
              </p>
            )}

            <GuestCancellationNote />
          </div>
        </aside>

        <div className="detail-main detail-main--after">
          {addonsAvailable && listingAddons.length > 0 ? (
            <section className="detail-section extras-menu">
              <h2 className="detail-section__title">Add a little extra</h2>
              <p className="extras-menu__intro">Optional. Pick any of these when you book.</p>
              <ul className="extras-menu__list">
                {listingAddons.map((addon) => {
                  const price = guestAddonPriceParts(addon)
                  const limit = addonLimitLabel(addon)
                  return (
                    <li key={addon.id} className="extras-menu__item">
                      {addon.photo?.remoteUrl ? (
                        <img src={addon.photo.remoteUrl} alt="" className="extras-menu__thumb" />
                      ) : (
                        <span className="extras-menu__thumb extras-menu__thumb--empty" aria-hidden="true">
                          <Icon name={addonTileIcon(addon)} size={24} />
                        </span>
                      )}
                      <p className="extras-menu__name">{addon.name}</p>
                      {addon.description ? (
                        <p className="extras-menu__desc">{addon.description}</p>
                      ) : null}
                      <p className="extras-menu__price">
                        <span className="extras-menu__amount">{price.amount}</span>
                        <span className="extras-menu__unit"> {price.unit}</span>
                      </p>
                      {limit ? <p className="extras-menu__limit">{limit}</p> : null}
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}

          {places.several ? (
            <section className="detail-section">
              <h2 className="detail-section__title">Where you&apos;ll be</h2>
              <p className="detail-location__team">{teamNote(hostName)}</p>
              <div className="detail-location detail-location--several">
                {places.active.map((place) => {
                  const revealed = revealedPlaces[place.id]?.fullAddress ?? ''
                  const on = shownPlace?.id === place.id
                  const dates = allSessions ? datesMeta(matching(allSessions, { placeId: place.id })) : ''
                  const placeMeta = [place.label && place.area ? place.area : '', dates].filter(Boolean).join(' · ')
                  return (
                    <div key={place.id} className={`detail-location__row${on ? ' detail-location__row--on' : ''}`}>
                      <span className="detail-location__icon">
                        <Icon name="pin" size={20} />
                      </span>
                      <div className="detail-location__copy">
                        {revealed ? (
                          <>
                            <p className="detail-location__title">{revealed}</p>
                            <p className="detail-location__note">{place.name} · from your confirmed booking.</p>
                            <a
                              href={googleMapsUrl(revealed)}
                              target="_blank"
                              rel="noreferrer"
                              className="detail-location__link"
                            >
                              Open in Google Maps
                            </a>
                          </>
                        ) : (
                          <>
                            <p className="detail-location__title">{place.label || placeTitle(place)}</p>
                            {placeMeta ? <p className="detail-location__meta">{placeMeta}</p> : null}
                          </>
                        )}
                      </div>
                      {publicSessionRange && !checkoutSessionId ? (
                        <button
                          type="button"
                          className="class-pick__see detail-location__see"
                          aria-pressed={on}
                          aria-label={on ? `Showing dates at ${place.name}` : `See dates at ${place.name}`}
                          onClick={() => seeDates(() => choosePlace(on ? null : place.id))}
                        >
                          {on ? (
                            <>
                              <Icon name="check" size={14} strokeWidth={2.6} />
                              Showing
                            </>
                          ) : (
                            'See dates'
                          )}
                        </button>
                      ) : null}
                    </div>
                  )
                })}
                <p className="detail-location__note detail-location__note--all">
                  Each place has its own dates. The exact address is sent once your booking is confirmed.
                </p>
              </div>
            </section>
          ) : areaLabel ? (
            <section className="detail-section">
              <h2 className="detail-section__title">Where you&apos;ll be</h2>
              <div className="detail-location">
                <div className="detail-location__row">
                  <span className="detail-location__icon">
                    <Icon name="pin" size={20} />
                  </span>
                  <div className="detail-location__copy">
                    {revealedAddress ? (
                      <>
                        <p className="detail-location__title">{areaLabel}</p>
                        <p className="detail-location__note">From your confirmed booking.</p>
                        <a
                          href={googleMapsUrl(areaLabel)}
                          target="_blank"
                          rel="noreferrer"
                          className="detail-location__link"
                        >
                          Open in Google Maps
                        </a>
                      </>
                    ) : (
                      <>
                        <p className="detail-location__title">{areaLabel}, Singapore</p>
                        <p className="detail-location__note">
                          Exact address sent once your booking is confirmed.
                        </p>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          <section id="reviews" className="detail-section detail-reviews">
            <h2 className="detail-section__title">
              Reviews{reviews.length > 0 ? ` (${reviews.length})` : ''}
            </h2>
            {reviews.length === 0 ? (
              <div className="empty-state empty-state--boxed">
                <p>No reviews yet.</p>
                <p>Your review will help the next guest decide.</p>
              </div>
            ) : (
              <div className="reviews-list">
                {reviews.map((review) => (
                  <ReviewCard
                    key={review.id}
                    review={review}
                    listingTitle={listing.title}
                    viewerId={viewerId}
                    canReply={isOwnListing}
                    hostName={hostName}
                    onReplyChange={(reviewId, reply) => setReviews(replaceReply(reviewId, reply))}
                  />
                ))}
              </div>
            )}
          </section>

          {isOwnListing ? null : (
            <nav className="detail-links" aria-label="Reporting">
              <a href={reportHref} className="detail-links__row">
                Report this listing
                <Icon name="chevronRight" size={18} />
              </a>
            </nav>
          )}
        </div>
      </div>

      {showBookBar ? (
        <div className={`book-bar${bookingInView ? ' book-bar--away' : ''}`}>
          <div className="book-bar__price">
            <p className="book-bar__amount">
              <FormattedPrice cents={cardPrice} />
              <span className="book-bar__unit"> / person, all in</span>
            </p>
            <p className="book-bar__note">
              <FormattedPrice cents={paynowPrice} /> with PayNow
            </p>
          </div>
          <a href="#booking" className="btn btn--primary">
            Choose a date
          </a>
        </div>
      ) : null}
    </div>
  )
}

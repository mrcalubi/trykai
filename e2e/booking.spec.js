import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { stubAllExternalCalls, stubStripePayNow } from './support/network'
import {
  hoursFromNow,
  LATTE_ART,
  OPEN_SESSION,
  SIGNED_IN_USER,
  SOLD_OUT_SESSION,
  makeAuthSession,
} from './support/fixtures'
import { formatSessionDay, formatSessionTime } from '../src/lib/sessionDate'
import { formatDayLabel, singaporeDateKey, singaporeMonthKey } from '../src/lib/sessionCalendar'
import { formatBookingWhenDay } from '../src/lib/bookingPage'

test.describe('listing detail', () => {
  test('shows the host, price, description and what is provided', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.getByText('Your host')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Mei', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: "View Mei's profile" })).toHaveAttribute(
      'href',
      '/u/host-1'
    )
    await expect(page.getByText('Pick a date, then a time')).toBeVisible()
    await expect(page.locator('.detail-area')).toHaveText('Tiong Bahru')
    // Phones show the price in the bottom bar, wider screens in the booking card.
    await expect(page.getByText('$51').filter({ visible: true }).first()).toBeVisible()
    await expect(page.getByText('No reviews yet.')).toBeVisible()
    await expect(page.locator('.detail-host__rating')).toHaveCount(0)
    await expect(page.getByText('Pull your first rosetta in ninety minutes.')).toBeVisible()
    await expect(page.getByRole('listitem').filter({ hasText: 'Materials' })).toBeVisible()
    await expect(page.getByRole('link', { name: '⚑ Report' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'More actions' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Report this listing' })).toBeVisible()
  })

  test('lists a bookable session with its remaining spots', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.locator('.session-card').getByText('3 spots left')).toBeVisible()
    await expect(page.locator('.session-card__date')).toHaveText(/^\d{1,2}:\d{2}( am| pm)? – \d{1,2}:\d{2} (am|pm)$/)
    await expect(page.getByRole('button', { name: 'Book' })).toBeEnabled()
  })

  test('hides a session inside the cutoff from guests', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [{ ...LATTE_ART, booking_cutoff_hours: 3 }],
      sessions: [{ ...OPEN_SESSION, starts_at: hoursFromNow(2), spots_remaining: 3, status: 'open' }],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.getByText(/^No sessions in /)).toBeVisible()
    await expect(page.getByText('Booking closed')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Book' })).toHaveCount(0)
  })

  test('will not let a sold-out session be booked', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [SOLD_OUT_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.getByRole('button', { name: 'Book' })).toBeDisabled()
  })

  test('picks a date on the calendar, then books one of that day’s times', async ({ page }) => {
    const tenth = {
      ...OPEN_SESSION,
      id: 'session-tenth',
      starts_at: '2099-06-10T03:00:00.000Z',
      duration_mins: 90,
      spots_remaining: 3,
      status: 'open',
    }
    const twentieth = {
      ...OPEN_SESSION,
      id: 'session-twentieth',
      starts_at: '2099-06-20T11:00:00.000Z',
      duration_mins: 45,
      spots_remaining: 2,
      status: 'open',
    }
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [tenth, twentieth],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    const card = page.locator('.detail-booking-card')
    const calendar = page.locator('.session-calendar')
    await expect(calendar).toBeVisible()
    await expect(page.getByRole('heading', { name: /10 Jun · 1 session/ })).toBeVisible()

    const cardBox = await card.boundingBox()
    const calendarBox = await calendar.boundingBox()
    expect(calendarBox.width).toBeLessThanOrEqual(cardBox.width + 1)
    expect(await calendar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)

    await page.getByRole('button', { name: /20 June, 1 session/ }).click()
    await expect(page.getByRole('heading', { name: /20 Jun · 1 session/ })).toBeVisible()
    await expect(page.getByText('7:00 – 7:45 pm')).toBeVisible()
    await expect(page.getByText('2 spots left')).toBeVisible()
    await expect(page.getByText('11:00 am – 12:30 pm')).toBeHidden()

    await page.getByRole('button', { name: 'Book' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('says when there is nothing available to book', async ({ page }) => {
    await stubAllExternalCalls(page, { listings: [LATTE_ART], sessions: [], reviews: [] })
    await page.goto('/listings/listing-latte')

    await expect(page.getByText('No dates yet')).toBeVisible()
    await expect(page.getByText('Pick a date, then a time')).toHaveCount(0)

    // Signed out, "Send request" goes to log in first.
    await page.getByRole('button', { name: 'Send request' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('disables PayNow when the session is more than 80 days away', async ({ page }) => {
    await stubAllExternalCalls(
      page,
      {
        listings: [LATTE_ART],
        sessions: [{ ...OPEN_SESSION, starts_at: hoursFromNow(81 * 24) }],
        reviews: [],
        users: [{ id: SIGNED_IN_USER.id, full_name: 'Kai Guest', avatar_url: null, is_host: false }],
      },
      { session: makeAuthSession() }
    )

    await page.goto('/login')
    await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
    await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/$/)

    await page.goto('/listings/listing-latte')
    await page.getByRole('button', { name: 'Book' }).click()

    await expect(page.getByRole('radio', { name: /PayNow/ })).toBeDisabled()
    await expect(
      page.getByText('PayNow is available for sessions within 80 days. Please pay by card.')
    ).toBeVisible()
    await expect(page.locator('.detail-booking-card__price')).toContainText('$51')
  })

  test('shows the PayNow QR on our page and saves it as a PNG picture', async ({ page }) => {
    await stubAllExternalCalls(
      page,
      {
        listings: [LATTE_ART],
        sessions: [OPEN_SESSION],
        reviews: [],
        users: [{ id: SIGNED_IN_USER.id, full_name: 'Kai Guest', avatar_url: null, is_host: false }],
      },
      {
        session: makeAuthSession(),
        functions: {
          'create-payment-intent': { clientSecret: 'cs_e2e', booking_id: 'booking-e2e', total_amount: 4947 },
        },
      }
    )
    await stubStripePayNow(page)

    await page.goto('/login')
    await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
    await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/$/)

    await page.goto('/listings/listing-latte')
    await page.getByRole('button', { name: 'Book' }).click()
    await page.getByRole('button', { name: /^Pay .* with PayNow$/ }).click()

    // Drawn by us, not loaded from Stripe.
    await expect(page.getByRole('img', { name: 'PayNow QR code' })).toHaveAttribute('src', /^data:image\/png/)

    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save QR' }).click()
    const download = await downloading
    expect(download.suggestedFilename()).toBe('trykai-paynow-qr.png')
    const file = await readFile(await download.path())
    expect(file.subarray(1, 4).toString()).toBe('PNG')
    // Width and height from the PNG header: square, and big enough to scan.
    expect(file.readUInt32BE(16)).toBe(file.readUInt32BE(20))
    expect(file.readUInt32BE(16)).toBeGreaterThan(900)
    await expect(page.getByText(/^Saved\./)).toBeVisible()
  })

  test('expands a long host bio in place', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [
        {
          ...LATTE_ART,
          users: {
            ...LATTE_ART.users,
            bio: 'I pull rosettas.\nAlso pour-overs.\nAnd cortados.',
          },
        },
      ],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.getByText(/I pull rosettas/)).toBeVisible()
    const more = page.getByRole('button', { name: '… more' })
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByText('And cortados.')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /More about/ })).toHaveCount(0)

    await more.click()
    await expect(page.getByText('I pull rosettas.')).toBeVisible()
    await expect(page.getByText('Also pour-overs.')).toBeVisible()
    await expect(page.getByText('And cortados.')).toBeVisible()
    const less = page.getByRole('button', { name: 'Less' })
    await expect(less).toHaveAttribute('aria-expanded', 'true')

    await less.click()
    await expect(page.getByRole('button', { name: '… more' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await expect(page.getByRole('button', { name: 'Less' })).toHaveCount(0)
    await expect(page.getByText('And cortados.')).toHaveCount(0)
  })

  test('reveals the guest cancellation policy on request', async ({ page }) => {
    await stubAllExternalCalls(page, { listings: [LATTE_ART], sessions: [], reviews: [] })
    await page.goto('/listings/listing-latte')

    await expect(page.getByText(/Refund minus the booking fee if you cancel 48\+ hours before/)).toBeVisible()
    await expect(page.getByText('Guest cancels 48+ hours before session:')).toBeHidden()
    await page.getByRole('button', { name: 'Cancellation policy' }).click()

    await expect(page.getByText('Guest cancels 48+ hours before session:')).toBeVisible()
    await expect(page.getByText('Guest cancels 24–48 hours before session:')).toBeVisible()
    await expect(page.getByText('Guest cancels 6–24 hours before session:')).toBeVisible()
    await expect(
      page.getByText('Guest cancels under 6 hours before session, or does not show up:')
    ).toBeVisible()
    await expect(page.getByText('If the host cancels, you get a full refund')).toBeVisible()
    await expect(page.getByText(/host receives a strike/)).toHaveCount(0)
  })

  test('a signed-out visitor still sees reviews for this listing', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [OPEN_SESSION],
      reviews: [{ id: 'r-this', rating: 5 }],
      'rpc/host_rating': [{ average: 5, review_count: 1 }],
      'rpc/reviews_for_listing': [
        {
          id: 'r-this',
          rating: 5,
          comment: 'Great latte class',
          created_at: '2026-03-14T02:00:00.000Z',
          users: { full_name: 'Guest' },
        },
      ],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.getByText('Great latte class')).toBeVisible()
    await expect(page.getByText('5.0 · 1 review')).toBeVisible()
  })

  test('shows a helpful message for a listing that does not exist', async ({ page }) => {
    await stubAllExternalCalls(page, { listings: [] })
    await page.goto('/listings/does-not-exist')

    await expect(page.getByRole('link', { name: /Back to browse/ })).toBeVisible()
  })
})

/** Inline so the gallery never waits on a real photo host. */
function fakePhoto(hue) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="hsl(${hue} 50% 60%)"/></svg>`
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

function withPhotos(count) {
  return {
    ...LATTE_ART,
    photo_urls: [20, 200, 320, 90, 45, 160, 280, 10].slice(0, count).map(fakePhoto),
  }
}

test.describe('listing detail gallery', () => {
  test('swipes on a phone and moves the position indicator', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome', 'phone gallery only')
    await stubAllExternalCalls(page, {
      listings: [withPhotos(3)],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    const dots = page.locator('.detail-gallery__dot')
    await expect(dots).toHaveCount(3)
    await expect(dots.nth(0)).toHaveClass(/--active/)

    const scroller = page.locator('.detail-gallery__scroller')
    await scroller.evaluate((el) => el.scrollBy({ left: el.clientWidth, behavior: 'instant' }))

    await expect(dots.nth(1)).toHaveClass(/--active/)
    await expect(dots.nth(0)).not.toHaveClass(/--active/)
  })

  test('stacks one photo per screen on a phone', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chrome', 'phone gallery only')
    await stubAllExternalCalls(page, {
      listings: [withPhotos(2)],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    const scroller = await page.locator('.detail-gallery__scroller').boundingBox()
    const first = await page.locator('.detail-gallery__photo').first().boundingBox()

    expect(Math.round(first.width)).toBe(Math.round(scroller.width))
    // 4/3, so the second photo is off to the side rather than stacked below.
    expect(Math.round(first.height)).toBe(Math.round((first.width * 3) / 4))
  })

  for (const count of [1, 2, 3, 4, 5]) {
    test(`fits all ${count} photos inside the capped desktop mosaic`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium', 'desktop mosaic only')
      await stubAllExternalCalls(page, {
        listings: [withPhotos(count)],
        sessions: [OPEN_SESSION],
        reviews: [],
      })
      await page.goto('/listings/listing-latte')

      const photos = page.locator('.detail-gallery__photo')
      await expect(photos).toHaveCount(count)

      const gallery = await page.locator('.detail-gallery__scroller').boundingBox()
      expect(gallery.height).toBeLessThanOrEqual(440)

      // A photo taller than its track used to overflow and get clipped.
      for (let i = 0; i < count; i += 1) {
        const photo = await photos.nth(i).boundingBox()
        expect(photo.height).toBeGreaterThan(0)
        expect(photo.y).toBeGreaterThanOrEqual(gallery.y - 1)
        expect(photo.y + photo.height).toBeLessThanOrEqual(gallery.y + gallery.height + 1)
      }
    })
  }

  test('keeps a single photo narrower than the page on desktop', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'desktop mosaic only')
    await stubAllExternalCalls(page, {
      listings: [withPhotos(1)],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    const gallery = await page.locator('.detail-gallery__scroller').boundingBox()
    const content = await page.locator('.detail-layout').boundingBox()

    expect(gallery.width).toBeLessThan(content.width * 0.75)
    // The title has to survive above the fold next to the booking card.
    await expect(page.getByRole('heading', { level: 1 })).toBeInViewport()
    await expect(page.locator('.detail-booking-card__price')).toBeInViewport()
  })

  test('offers Show all on the desktop mosaic when there are more than five photos', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'desktop mosaic only')
    await stubAllExternalCalls(page, {
      listings: [withPhotos(6)],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await expect(page.getByRole('button', { name: 'Show all 6 photos' })).toBeVisible()
    await page.getByRole('button', { name: 'Show all 6 photos' }).click()
    const dialog = page.getByRole('dialog', { name: 'Learn latte art with me photos' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('1 / 6')).toBeVisible()
  })

  test('opens a clicked photo full size and steps through the set', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [withPhotos(3)],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await page.getByRole('button', { name: 'View photo 1 of 3' }).click()

    const dialog = page.getByRole('dialog', { name: 'Learn latte art with me photos' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAttribute('aria-modal', 'true')
    await expect(dialog.getByText('1 / 3')).toBeVisible()

    await page.getByRole('button', { name: 'Next photo' }).click()
    await expect(dialog.getByText('2 / 3')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('keeps the lightbox frame and arrows still across mixed aspect ratios', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'desktop overlay geometry')

    const frames = [
      { hue: 20, w: 1600, h: 900 },
      { hue: 200, w: 900, h: 1600 },
      { hue: 320, w: 1000, h: 1000 },
      { hue: 90, w: 2100, h: 700 },
      { hue: 45, w: 700, h: 2100 },
    ]
    const listing = {
      ...LATTE_ART,
      photo_urls: frames.map(({ hue, w, h }) => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${hue} 50% 60%)"/></svg>`
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
      }),
    }

    await stubAllExternalCalls(page, {
      listings: [listing],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')
    await page.getByRole('button', { name: 'View photo 1 of 5' }).click()

    const dialog = page.getByRole('dialog')
    const stage = page.locator('.lightbox__stage')
    const photo = page.locator('.lightbox__photo')
    const prev = page.getByRole('button', { name: 'Previous photo' })
    const next = page.getByRole('button', { name: 'Next photo' })

    await expect(dialog).toBeVisible()
    await expect(photo).toHaveCSS('object-fit', 'contain')

    const firstStage = await stage.boundingBox()
    const firstPrev = await prev.boundingBox()
    const firstNext = await next.boundingBox()
    const naturals = []

    for (let i = 0; i < frames.length; i += 1) {
      if (i > 0) {
        await next.click()
        await expect(dialog.getByText(`${i + 1} / 5`)).toBeVisible()
      }

      const [naturalWidth, naturalHeight] = await photo.evaluate((img) => [
        img.naturalWidth,
        img.naturalHeight,
      ])
      naturals.push(`${naturalWidth}x${naturalHeight}`)

      const stageBox = await stage.boundingBox()
      const prevBox = await prev.boundingBox()
      const nextBox = await next.boundingBox()
      const photoBox = await photo.boundingBox()

      expect(Math.round(stageBox.width)).toBe(Math.round(firstStage.width))
      expect(Math.round(stageBox.height)).toBe(Math.round(firstStage.height))
      expect(Math.round(stageBox.x)).toBe(Math.round(firstStage.x))
      expect(Math.round(stageBox.y)).toBe(Math.round(firstStage.y))
      expect(Math.round(prevBox.x)).toBe(Math.round(firstPrev.x))
      expect(Math.round(prevBox.y)).toBe(Math.round(firstPrev.y))
      expect(Math.round(nextBox.x)).toBe(Math.round(firstNext.x))
      expect(Math.round(nextBox.y)).toBe(Math.round(firstNext.y))
      expect(Math.round(photoBox.width)).toBe(Math.round(firstStage.width))
      expect(Math.round(photoBox.height)).toBe(Math.round(firstStage.height))
    }

    expect(new Set(naturals).size).toBe(frames.length)
  })
})

test.describe('booking requires an account', () => {
  test('sends a signed-out visitor to log in', async ({ page }) => {
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await page.getByRole('button', { name: 'Book' }).click()

    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  })

  test('never asks for a payment intent before the visitor signs in', async ({ page }) => {
    const functionCalls = []
    page.on('request', (request) => {
      if (request.url().includes('/functions/v1/')) functionCalls.push(request.url())
    })
    await stubAllExternalCalls(page, {
      listings: [LATTE_ART],
      sessions: [OPEN_SESSION],
      reviews: [],
    })
    await page.goto('/listings/listing-latte')

    await page.getByRole('button', { name: 'Book' }).click()
    await expect(page).toHaveURL(/\/login$/)

    expect(functionCalls).toEqual([])
  })

  test('brings a guest back to Confirm and pay for the time they picked after log in', async ({ page }) => {
    // Two days after the first open session, so the page has to jump past its default date.
    const pickedSession = {
      id: 'session-picked',
      listing_id: 'listing-latte',
      starts_at: hoursFromNow(120),
      duration_mins: 90,
      spots_remaining: 4,
      status: 'open',
    }
    await stubAllExternalCalls(
      page,
      {
        listings: [LATTE_ART],
        sessions: [{ ...OPEN_SESSION, status: 'open' }, pickedSession],
        reviews: [],
        users: [{ id: SIGNED_IN_USER.id, display_name: 'Kai', is_host: false }],
      },
      { session: makeAuthSession() },
    )
    // The shared stub ignores filters, so answer the page's look-up of one session by id here.
    const lookedUp = []
    await page.route(
      (url) => url.pathname === '/rest/v1/sessions' && (url.searchParams.get('id') ?? '').startsWith('eq.'),
      (route) => {
        const request = route.request()
        const id = new URL(request.url()).searchParams.get('id').slice(3)
        lookedUp.push(id)
        const row = [{ ...OPEN_SESSION, status: 'open' }, pickedSession].find((s) => s.id === id) ?? null
        const single = (request.headers().accept ?? '').includes('vnd.pgrst.object')
        return route.fulfill({
          status: single && !row ? 406 : 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify(single ? (row ?? { code: 'PGRST116' }) : row ? [row] : []),
        })
      },
    )

    await page.goto('/listings/listing-latte')
    const pickedDay = singaporeDateKey(pickedSession.starts_at)
    if (singaporeMonthKey(pickedSession.starts_at) !== singaporeMonthKey(OPEN_SESSION.starts_at)) {
      await page.getByRole('button', { name: 'Next month' }).click()
    }
    await page.getByRole('button', { name: new RegExp(`^${formatDayLabel(pickedDay)},`) }).click()
    await page.getByRole('button', { name: 'Book' }).click()

    await expect(page).toHaveURL(/\/login$/)
    await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
    await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
    await page.getByRole('button', { name: 'Log in' }).click()

    // Back on the listing with ?book= gone, and checkout open for the picked time.
    await expect(page).toHaveURL(/\/listings\/listing-latte$/)
    const checkout = page.getByRole('region', { name: 'Confirm and pay' })
    await expect(checkout).toBeVisible()
    await expect(checkout.locator('.session-card__date')).toHaveText(formatSessionDay(pickedSession.starts_at))
    await expect(checkout.locator('.session-card__meta')).toContainText(formatSessionTime(pickedSession.starts_at))
    await expect(page.getByRole('button', { name: 'Add a note for Mei' })).toBeVisible()
    expect(lookedUp).toEqual([pickedSession.id])
  })
})

test.describe('booking reviews', () => {
  async function signInAndOpenBookings(page, { bookings, reviews = [] }) {
    await stubAllExternalCalls(
      page,
      {
        users: [
          { id: SIGNED_IN_USER.id, full_name: 'Kai Guest', avatar_url: null, is_host: false },
        ],
        bookings,
        reviews,
      },
      { session: makeAuthSession() }
    )

    await page.goto('/login')
    await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
    await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/$/)

    await page.goto('/bookings')
    await expect(page).toHaveURL(new RegExp(`/u/${SIGNED_IN_USER.id}`))
    await expect(page.getByRole('heading', { name: 'My Bookings' })).toBeVisible()
  }

  const endedBooking = {
    id: 'booking-past',
    status: 'confirmed',
    guest_id: SIGNED_IN_USER.id,
    session_id: 'session-past',
    guests_count: 1,
    total_amount: 4500,
    platform_fee: 675,
    sessions: {
      starts_at: hoursFromNow(-5),
      duration_mins: 90,
      listings: {
        id: 'listing-latte',
        title: 'Learn latte art with me',
        host_id: 'host-1',
      },
    },
  }

  test('keeps the status badge and Leave a review on one centred line', async ({ page }) => {
    await signInAndOpenBookings(page, { bookings: [endedBooking] })

    const actions = page.locator('.booking-card__actions')
    const badge = actions.locator('.badge')
    const reviewButton = actions.getByRole('link', { name: 'Leave a review' })

    await expect(reviewButton).toHaveClass(/ui-button--secondary/)
    await expect(badge).toHaveText('confirmed')

    const badgeBox = await badge.boundingBox()
    const buttonBox = await reviewButton.boundingBox()
    expect(badgeBox).toBeTruthy()
    expect(buttonBox).toBeTruthy()
    const badgeMid = badgeBox.y + badgeBox.height / 2
    const buttonMid = buttonBox.y + buttonBox.height / 2
    expect(Math.abs(badgeMid - buttonMid)).toBeLessThan(4)
  })

  test('fills every star up to the one under the pointer', async ({ page }) => {
    await signInAndOpenBookings(page, { bookings: [endedBooking] })

    await page.getByRole('link', { name: 'Leave a review' }).click()
    await expect(page).toHaveURL(/\/bookings\/booking-past#review$/)
    await page.getByRole('button', { name: '4 stars' }).hover()

    await expect(page.locator('.star-picker__btn--active')).toHaveCount(4)
  })
})

test('books with an add-on and shows it on the confirmation', async ({ page }) => {
  const booking = {
    id: 'booking-addon',
    guest_id: SIGNED_IN_USER.id,
    status: 'confirmed',
    guests_count: 1,
    total_amount: 6800,
    platform_fee: 600,
    payment_rail: 'card',
    sessions: {
      starts_at: hoursFromNow(72),
      duration_mins: 90,
      listings: {
        id: LATTE_ART.id,
        title: LATTE_ART.title,
        photo_urls: [],
        whats_provided: ['Materials'],
        host_id: 'host-1',
        users: { display_name: 'Mei', avatar_url: null },
      },
    },
  }
  await stubAllExternalCalls(
    page,
    {
      listings: [LATTE_ART],
      sessions: [OPEN_SESSION],
      reviews: [],
      listing_addons: [
        {
          id: 'addon-blooms',
          listing_id: LATTE_ART.id,
          name: 'Premium blooms',
          description: 'A better bunch',
          price_cents: 1500,
          unit: 'person',
          session_limit: 4,
          photo_url: null,
          position: 0,
          is_active: true,
        },
        {
          id: 'addon-proposal',
          listing_id: LATTE_ART.id,
          name: 'Proposal help with a ring box hidden in the last cup',
          description: '',
          price_cents: 9000,
          unit: 'booking',
          session_limit: null,
          photo_url: null,
          position: 1,
          is_active: true,
        },
      ],
      'rpc/session_addon_remaining': [{ addon_id: 'addon-blooms', remaining: 4 }],
      'rpc/reviews_for_listing': [],
      bookings: [booking],
      booking_addons: [
        {
          booking_id: 'booking-addon',
          name: 'Premium blooms',
          quantity: 1,
          unit: 'person',
        },
      ],
      users: [{ id: SIGNED_IN_USER.id, display_name: 'Kai', is_host: false }],
    },
    {
      session: makeAuthSession(),
      functions: {
        'create-payment-intent': {
          clientSecret: 'cs_test_1',
          booking_id: 'booking-addon',
          total_amount: 6800,
          platform_fee: 600,
          payment_rail: 'card',
        },
      },
    },
  )

  await page.goto('/login')
  await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
  await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).toHaveURL(/\/$/)

  await page.goto('/listings/listing-latte')
  await expect(page.getByRole('heading', { name: 'Add a little extra' })).toBeVisible()
  // Read like a menu: every row has a tile. On a phone the price sits under
  // the description; with room it takes its own column beside the name.
  const extras = page.locator('.extras-menu__item')
  await expect(extras).toHaveCount(2)
  await expect(extras.nth(0)).toContainText('4 per session')
  await expect(extras.nth(1)).toContainText('once per group')
  const list = await page.locator('.extras-menu__list').boundingBox()
  if (page.viewportSize().width < 1024) {
    // Phones: the dates come before the extras, so the extras never push them down.
    const calendar = await page.locator('.detail-calendar').boundingBox()
    expect(list.y).toBeGreaterThan(calendar.y + calendar.height)
  }
  const besideName = list.width >= 520
  for (const row of [extras.nth(0), extras.nth(1)]) {
    await expect(row.locator('.extras-menu__thumb')).toBeVisible()
    const name = await row.locator('.extras-menu__name').boundingBox()
    const price = await row.locator('.extras-menu__price').boundingBox()
    if (besideName) {
      expect(Math.abs(price.y - name.y)).toBeLessThan(4)
      expect(price.x).toBeGreaterThanOrEqual(name.x + name.width)
    } else {
      expect(price.y).toBeGreaterThanOrEqual(name.y + name.height)
      expect(Math.abs(price.x - name.x)).toBeLessThan(2)
    }
    expect(price.x + price.width).toBeLessThanOrEqual(list.x + list.width)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize().width,
  )
  await page.getByRole('button', { name: 'Book' }).click()
  await expect(page.getByRole('button', { name: 'Add a note for Mei' })).toBeVisible()

  // Extras: one row on the checkout, picked in a panel.
  const extrasRow = page.getByRole('button', { name: /^Make it extra/ })
  await expect(extrasRow).toContainText('from $17')
  await extrasRow.click()
  const panel = page.getByRole('dialog', { name: 'Make it extra' })
  await expect(panel).toBeVisible()
  // The same icon as on the page for each add-on without a photo.
  const iconsIn = (scope, selector) =>
    scope.locator(selector).evaluateAll((svgs) => svgs.map((svg) => svg.innerHTML))
  expect(await iconsIn(panel, '.extras-card__thumb--empty svg')).toEqual(
    await iconsIn(page.locator('.extras-menu__list'), '.extras-menu__thumb--empty svg'),
  )
  await panel.getByRole('button', { name: 'Add Premium blooms' }).click()
  await expect(panel.getByText('For how many of you?')).toBeVisible()
  // The panel stays inside the screen and its button is reachable.
  const box = await panel.boundingBox()
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width)
  await panel.getByRole('button', { name: /^Add to booking · \+\$17$/ }).click()
  await expect(panel).toHaveCount(0)
  await expect(extrasRow).toContainText('Premium blooms × 1')
  await expect(extrasRow).toContainText('+$17')

  await page.getByRole('radio', { name: /^Card/ }).click()
  await page.getByRole('button', { name: /^Pay \$[\d.,]+ by card$/ }).click()

  await page.goto('/bookings/booking-addon')
  await expect(page.getByText('Premium blooms × 1')).toBeVisible()
})

test('sends a host note when the listing has no add-ons', async ({ page }) => {
  let intentBody = null
  await stubAllExternalCalls(
    page,
    {
      listings: [LATTE_ART],
      sessions: [{ ...OPEN_SESSION, status: 'open' }],
      reviews: [],
      listing_addons: [],
      'rpc/reviews_for_listing': [],
      users: [{ id: SIGNED_IN_USER.id, display_name: 'Kai', is_host: false }],
    },
    {
      session: makeAuthSession(),
      functions: {
        'create-payment-intent': (body) => {
          intentBody = body
          return {
            clientSecret: 'cs_test_note',
            booking_id: 'booking-note',
            total_amount: 5100,
          }
        },
      },
    },
  )

  await page.goto('/login')
  await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
  await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).toHaveURL(/\/$/)

  await page.goto('/listings/listing-latte')
  await page.getByRole('button', { name: 'Book' }).click()
  await expect(page.getByRole('heading', { name: 'Add a little extra' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Make it extra/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Add a note for Mei' }).click()
  await page.getByLabel('Note for Mei').fill('Running a little late')
  await page.getByRole('radio', { name: /^Card/ }).click()
  await page.getByRole('button', { name: /^Pay \$[\d.,]+ by card$/ }).click()
  await expect.poll(() => intentBody?.addon_note).toBe('Running a little late')
})

test('moves a booking to another date and then shows the new one', async ({ page }) => {
  const nextStarts = hoursFromNow(144)
  const nextSession = {
    id: 'session-next',
    listing_id: LATTE_ART.id,
    starts_at: nextStarts,
    duration_mins: 90,
    spots_remaining: 3,
    status: 'open',
  }
  const booking = {
    id: 'booking-move',
    guest_id: SIGNED_IN_USER.id,
    status: 'confirmed',
    session_id: OPEN_SESSION.id,
    guests_count: 1,
    total_amount: 4500,
    platform_fee: 675,
    payment_rail: 'card',
    created_at: hoursFromNow(-24),
    rescheduled_at: null,
    sessions: {
      id: OPEN_SESSION.id,
      starts_at: OPEN_SESSION.starts_at,
      duration_mins: 90,
      listings: {
        id: LATTE_ART.id,
        title: LATTE_ART.title,
        photo_urls: [],
        whats_provided: ['Materials'],
        what_to_bring: [],
        duration_mins: 90,
        host_id: 'host-1',
        area: 'Tiong Bahru',
        price_per_person: 4500,
        group_pricing: false,
        users: {
          display_name: 'Mei',
          avatar_url: null,
          bio: 'I teach latte art in a small studio.',
          is_id_verified: true,
        },
      },
    },
  }

  await stubAllExternalCalls(
    page,
    {
      listings: [LATTE_ART],
      sessions: [{ ...OPEN_SESSION, status: 'open' }, nextSession],
      reviews: [],
      bookings: [booking],
      booking_addons: [],
      users: [{ id: SIGNED_IN_USER.id, display_name: 'Kai', is_host: false }],
      'rpc/listing_address': '12 Club Street, Singapore 069410',
    },
    {
      session: makeAuthSession(),
      functions: {
        'reschedule-booking': (body) => {
          booking.session_id = body.session_id
          booking.rescheduled_at = new Date().toISOString()
          booking.rescheduled_from_session_id = OPEN_SESSION.id
          booking.sessions = {
            ...booking.sessions,
            id: nextSession.id,
            starts_at: nextStarts,
          }
          return { ok: true, session_id: nextSession.id }
        },
      },
    },
  )

  await page.goto('/login')
  await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
  await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).toHaveURL(/\/$/)

  await page.goto('/bookings/booking-move')
  await expect(page.getByRole('heading', { name: LATTE_ART.title })).toBeVisible()
  await page.getByRole('button', { name: /Manage booking/ }).click()
  await page.getByRole('button', { name: new RegExp(formatSessionDay(nextStarts)) }).click()
  await expect(page.getByText(/You can only move a booking once/)).toBeVisible()
  await page.getByRole('button', { name: 'Move booking' }).click()
  await expect(page.getByText(formatBookingWhenDay(nextStarts))).toBeVisible()
  await expect(page.getByRole('dialog', { name: "Can't make it?" })).toHaveCount(0)
})

import { expect, test } from '@playwright/test'
import { stubAllExternalCalls } from './support/network'
import { SIGNED_IN_USER, hoursFromNow, makeAuthSession, makeMyAccount } from './support/fixtures'

const LONG_LINK = `https://example.com/${'a'.repeat(120)}`

function thread() {
  return {
    me: SIGNED_IN_USER.id,
    role: 'booker',
    status: 'open',
    booking: {
      id: 'booking-1',
      status: 'confirmed',
      session_id: 'session-1',
      starts_at: hoursFromNow(48),
      duration_mins: 90,
      listing_title: 'Latte art basics',
    },
    people: [
      { id: 'host-1', role: 'host', name: 'Mei Ling' },
      { id: SIGNED_IN_USER.id, role: 'booker', name: 'Alex' },
    ],
    messages: [
      { id: 'm1', sender_id: 'host-1', body: `Hi! Directions are here ${LONG_LINK}`, created_at: hoursFromNow(-2), broadcast: false, reported: false },
    ],
  }
}

async function signIn(page, extraTables = {}, functions = {}) {
  await stubAllExternalCalls(
    page,
    {
      'rpc/my_account': [makeMyAccount()],
      'rpc/my_unread_messages': 1,
      'rpc/booking_thread': thread(),
      'rpc/my_message_threads': [
        {
          thread_kind: 'booking',
          thread_id: 'booking-1',
          role: 'booker',
          status: 'open',
          listing_title: 'Latte art basics',
          starts_at: hoursFromNow(48),
          other_name: 'Mei Ling',
          last_body: 'Hi! Directions are here',
          last_at: hoursFromNow(-2),
          last_from_me: false,
          unread: 1,
        },
      ],
      ...extraTables,
    },
    { session: makeAuthSession(), functions },
  )
  await page.goto('/login')
  await page.getByLabel('Email').fill(SIGNED_IN_USER.email)
  await page.getByLabel('Password', { exact: true }).fill(SIGNED_IN_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).toHaveURL(/\/$/)
}

test('the top bar shows unread messages and the inbox opens the conversation', async ({ page }) => {
  await signIn(page)
  const icon = page.getByRole('link', { name: 'Messages, 1 unread' })
  await expect(icon).toBeVisible()
  // Messages, profile and menu are the same circle, side by side.
  const sizes = []
  for (const control of [
    icon,
    page.locator('.ui-topnav__account'),
    page.getByRole('button', { name: 'Open menu' }),
  ]) {
    const box = await control.boundingBox()
    sizes.push([Math.round(box.width), Math.round(box.height), Math.round(box.y + box.height / 2)])
  }
  expect(sizes[1]).toEqual(sizes[0])
  expect(sizes[2]).toEqual(sizes[0])
  await icon.click()

  await expect(page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible()
  await page.getByRole('link', { name: /Mei Ling/ }).click()
  await expect(page).toHaveURL(/\/messages\/booking-1$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Mei Ling' })).toBeVisible()
  // One way back: the conversation's own "Messages" link, no global back arrow.
  await expect(page.getByRole('link', { name: 'Messages', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0)
})

test('a guest sends a message, and long links never widen the page', async ({ page }) => {
  await signIn(page, {}, {
    'booking-messages': (body) => ({
      message: {
        id: 'm2',
        sender_id: SIGNED_IN_USER.id,
        body: body.body,
        created_at: new Date().toISOString(),
        broadcast: false,
        reported: false,
      },
    }),
  })
  await page.goto('/messages/booking-1')

  await expect(page.getByText(/Directions are here/)).toBeVisible()
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  expect(width[0]).toBeLessThanOrEqual(width[1])

  await page.getByLabel('Message', { exact: true }).fill('See you there!')
  await page.getByRole('button', { name: 'Send' }).click()
  const mine = page.locator('.thread-msg--mine')
  await expect(mine).toContainText('See you there!')
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('')

  const theirs = await page.locator('.thread-msg:not(.thread-msg--mine) .thread-msg__bubble').boundingBox()
  const own = await mine.locator('.thread-msg__bubble').boundingBox()
  expect(own.x).toBeGreaterThan(theirs.x)
})

test('a guest asks a host a question from the listing page', async ({ page }) => {
  await signIn(
    page,
    {
      'rpc/inquiry_start_info': {
        listing_id: 'listing-1',
        listing_title: 'Latte art basics',
        host_name: 'Mei Ling',
        can_ask: true,
        own_listing: false,
        inquiry_id: null,
      },
      'rpc/inquiry_thread': {
        kind: 'inquiry',
        me: SIGNED_IN_USER.id,
        role: 'asker',
        status: 'open',
        inquiry: { id: 'q1', listing_id: 'listing-1', listing_title: 'Latte art basics', host_id: 'host-1' },
        people: [
          { id: 'host-1', role: 'host', name: 'Mei Ling' },
          { id: SIGNED_IN_USER.id, role: 'asker', name: 'Alex' },
        ],
        messages: [
          { id: 'm1', sender_id: SIGNED_IN_USER.id, body: 'Is this OK for complete beginners?', created_at: new Date().toISOString() },
        ],
      },
    },
    { 'booking-messages': () => ({ inquiry_id: 'q1', message: { id: 'm1' } }) },
  )
  await page.goto('/messages/ask?listing=listing-1')
  await expect(page.getByRole('heading', { name: 'Ask Mei Ling a question' })).toBeVisible()
  await page.getByLabel('Your question').fill('call me 91234567')
  await expect(page.getByRole('alert')).toContainText("once there's a booking")
  await expect(page.getByRole('button', { name: 'Send question' })).toBeDisabled()
  await page.getByRole('button', { name: 'Is this OK for complete beginners?' }).click()
  await page.getByRole('button', { name: 'Send question' }).click()
  await expect(page).toHaveURL(/\/messages\/ask\/q1$/)
  await expect(page.getByText('Latte art basics · Question before booking')).toBeVisible()
})

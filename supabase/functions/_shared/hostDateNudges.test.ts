import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { HOST_NUDGE_CAP, hostDateNudgeEmail, sendHostDateNudges, type HostDateNudgeRow } from './hostDateNudges.ts'
import { telegramDatesNudge } from './telegram.ts'

const MORNING = Date.parse('2026-12-26T09:17:00+08:00')
const NIGHT = Date.parse('2026-12-26T23:17:00+08:00')

function row(overrides: Partial<HostDateNudgeRow> = {}): HostDateNudgeRow {
  return {
    kind: 'day_1',
    host_id: 'host-1',
    recipient_email: 'pris@trykai.test',
    recipient_name: 'Pris',
    listing_id: 'listing-1',
    listing_title: 'Clay basics',
    classes_held: 3,
    unsubscribe_token: 'token-1',
    ...overrides,
  }
}

function adminReturning(data: unknown, error: { message?: string } | null = null) {
  return { rpc: vi.fn(async () => ({ data, error })) }
}

const preview = (html: string) => /mso-hide:all;">([^&]*(?:&#39;[^&]*)*)/.exec(html)?.[1]

describe('host date nudge emails', () => {
  it('counts the classes so far a day after the last date, and opens the date form', () => {
    const email = hostDateNudgeEmail(row(), 'https://trykai.sg/')!
    expect(email.to).toBe('pris@trykai.test')
    expect(email.subject).toBe("🔥 3 classes down. When's number 4?")
    expect(email.html).toContain('3 classes down')
    expect(email.html).toContain('Hi Pris,')
    expect(email.html).toContain('nobody can book Clay basics')
    expect(email.html).toContain("Got a free afternoon? That's number 4 sorted.")
    expect(email.html).toContain('href="https://trykai.sg/hosting?add=listing-1"')
    expect(email.html).toContain('href="https://trykai.sg/unsubscribe?t=token-1"')
    expect(preview(email.html)).toBe(
      'Your calendar just ran out. Pick a day for Clay basics and guests can book again.',
    )
  })

  it('says 1 class, not 1 classes', () => {
    expect(hostDateNudgeEmail(row({ classes_held: 1 }))!.subject).toBe("🔥 1 class down. When's number 2?")
    expect(hostDateNudgeEmail(row({ classes_held: 1 }))!.html).toContain('1 class down')
  })

  it('encourages a host nobody has booked yet, with no counts and no blame', () => {
    const blame = /streak|classes? down|hanging|empty|nobody|ran out/
    for (const classes_held of [0, null]) {
      const first = hostDateNudgeEmail(row({ classes_held }))!
      expect(first.subject).toBe("💛 Quiet dates happen. Let's go again")
      expect(first.html).toMatch(/We(&#39;|')re rooting for you/)
      expect(first.html).toContain('Try a different one for Clay basics')
      expect(first.html).toContain('Reply to this email')
      expect(preview(first.html)).toBe('Sometimes it&#39;s just the day. Try a different one for Clay basics.')
      const second = hostDateNudgeEmail(row({ kind: 'day_7', classes_held }))!
      expect(second.html).toContain('Clay basics deserves another shot.')
      for (const email of [first, second]) {
        expect(email.html).toContain('Try another date')
        expect(email.subject + email.html).not.toMatch(blame)
      }
    }
  })

  it('misses them after a week, and says it is the last nudge', () => {
    const email = hostDateNudgeEmail(row({ kind: 'day_7' }))!
    expect(email.subject).toBe('🥺 We miss you. Guests are missing out')
    expect(email.html).toContain('We miss you')
    expect(email.html).not.toMatch(/streak|paused/)
    expect(email.html).toContain('Guests are missing out too.')
    expect(email.html).toContain('This is our last nudge until your next date.')
    expect(email.html).toContain('https://trykai.sg/hosting?add=listing-1')
  })

  it('keeps the house rules for subjects: fits a phone, one emoji, no em dash', () => {
    for (const kind of ['day_1', 'day_7'] as const) {
      for (const classes_held of [0, 1, 12]) {
        const email = hostDateNudgeEmail(row({ kind, classes_held }))!
        expect([...email.subject].length).toBeLessThanOrEqual(37)
        expect(email.subject.match(/\p{Extended_Pictographic}/gu)).toHaveLength(1)
        expect(email.subject + email.html).not.toMatch(/—|&mdash;/)
      }
    }
  })

  it('puts the turn-off link last, under Terms and Privacy', () => {
    for (const [kind, classes_held] of [['day_1', 3], ['day_1', 0], ['day_7', 3], ['day_7', 0]] as const) {
      const { html } = hostDateNudgeEmail(row({ kind, classes_held }))!
      const link = html.indexOf('Turn off nudges and offers')
      expect(link).toBeGreaterThan(html.indexOf('>Privacy</a>'))
      expect(html.lastIndexOf('<a ')).toBe(html.indexOf('<a href="https://trykai.sg/unsubscribe?t=token-1"'))
    }
  })

  it('escapes what a host typed and drops the turn-off line without a token', () => {
    const email = hostDateNudgeEmail(row({ listing_title: '<b>Clay</b>', unsubscribe_token: null }))!
    expect(email.html).not.toContain('<b>Clay</b>')
    expect(email.html).not.toContain('/unsubscribe')
  })

  it('skips rows it cannot address', () => {
    expect(hostDateNudgeEmail(row({ recipient_email: null }))).toBeNull()
    expect(hostDateNudgeEmail(row({ listing_title: ' ' }))).toBeNull()
    expect(hostDateNudgeEmail(row({ listing_id: '' }))).toBeNull()
  })
})

describe('host date nudges on Telegram', () => {
  const base = { classesHeld: 3, listingId: 'listing-1', listingTitle: 'Clay basics', siteUrl: 'https://trykai.sg' }

  it('says the same thing in one message with an Add a date button', () => {
    expect(telegramDatesNudge({ ...base, kind: 'day_1' })).toEqual({
      text: "🔥 3 classes down. When's number 4? With no dates up, nobody can book Clay basics.",
      url: 'https://trykai.sg/hosting?add=listing-1',
      label: 'Add a date',
    })
    expect(telegramDatesNudge({ ...base, kind: 'day_1', classesHeld: 1 }).text).toContain('1 class down')
    expect(telegramDatesNudge({ ...base, kind: 'day_1', classesHeld: 0 })).toMatchObject({
      text: "💛 Quiet dates happen to great classes too. Sometimes it's just the day. Try a different one for Clay basics? We're rooting for you.",
      label: 'Try another date',
    })
    expect(telegramDatesNudge({ ...base, kind: 'day_7' }).text).toBe(
      "🥺 We miss you, and guests are missing out. It's been a week since your last date. Add one for Clay basics and you're back on.",
    )
  })
})

describe('sendHostDateNudges', () => {
  it('claims, emails, then copies to Telegram', async () => {
    const admin = adminReturning([row(), row({ kind: 'day_7', host_id: 'host-2' })])
    const send = vi.fn(async () => {})
    const onSent = vi.fn(async () => {})
    const summary = await sendHostDateNudges(admin, { apiKey: 're', cap: 200, nowMs: MORNING, send, onSent })
    expect(admin.rpc).toHaveBeenCalledWith('claim_host_date_nudges', { p_limit: HOST_NUDGE_CAP })
    expect(send).toHaveBeenCalledTimes(2)
    expect(onSent.mock.calls.map(([sent]: [HostDateNudgeRow]) => sent.host_id)).toEqual(['host-1', 'host-2'])
    expect(summary).toEqual({ host_nudges_sent: 2, host_nudges_failed: 0 })
  })

  it('claims nothing overnight or when the email cap is used up', async () => {
    const admin = adminReturning([row()])
    await sendHostDateNudges(admin, { apiKey: 're', cap: 200, nowMs: NIGHT })
    await sendHostDateNudges(admin, { apiKey: 're', cap: 0, nowMs: MORNING })
    expect(admin.rpc).not.toHaveBeenCalled()
    await sendHostDateNudges(adminReturning(null), { apiKey: 're', cap: 5, nowMs: MORNING })
  })

  it('carries on past a bad row, a failed email and a failed Telegram copy', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const send = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce('down')
    const onSent = vi.fn(async () => {}).mockRejectedValueOnce(new Error('tg')).mockRejectedValueOnce('tg')
    const rows = [row({ recipient_email: null }), row(), row(), row(), row(), row()]
    const summary = await sendHostDateNudges(adminReturning(rows), { apiKey: 're', cap: 9, nowMs: MORNING, send, onSent })
    expect(summary).toEqual({ host_nudges_sent: 3, host_nudges_failed: 3 })
    expect(onSent).toHaveBeenCalledTimes(3)
    logged.mockRestore()
  })

  it('throws on a database error so the job logs it', async () => {
    const options = { apiKey: 're', cap: 5, nowMs: MORNING }
    await expect(sendHostDateNudges(adminReturning(null, { message: 'permission denied' }), options)).rejects.toThrow(
      /permission denied/,
    )
    await expect(sendHostDateNudges(adminReturning(null, {}), options)).rejects.toThrow(/failed/)
  })
})

describe('send-reminders wiring', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../send-reminders/index.ts'), 'utf8')

  it('nudges inside its own try, before the early return for no sessions, and counts toward the cap', () => {
    const nudgeAt = source.indexOf('await sendHostDateNudges(admin')
    expect(nudgeAt).toBeGreaterThan(source.indexOf('await sendReviewReminders(admin'))
    expect(nudgeAt).toBeLessThan(source.indexOf('sessionIds.length === 0'))
    expect(source.slice(source.lastIndexOf('try {', nudgeAt), nudgeAt)).toMatch(/try \{\s*nudgeSummary =/)
    expect(source).toMatch(/notifyUserTelegram\(admin, row\.host_id, telegramDatesNudge\(/)
    expect(source).toMatch(/let emailsLeft = .*- nudgeSummary\.host_nudges_sent/)
  })
})

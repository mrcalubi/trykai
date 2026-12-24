import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  isEarliestSession,
  isMissingFunction,
  isReviewQuietTime,
  reviewReminderEmail,
  sendReviewReminders,
  type ReviewReminderRow,
} from './reviewReminders.ts'
import {
  reviewPromptGuestHtml,
  reviewPromptGuestSubject,
  reviewPromptHostHtml,
  reviewPromptHostSubject,
} from './email.ts'

const deadline = '2026-11-13T07:30:00.000Z' // Fri, 13 Nov in Singapore

function row(overrides: Partial<ReviewReminderRow> = {}): ReviewReminderRow {
  return {
    kind: 'guest_prompt',
    booking_id: 'booking-1',
    session_id: 'session-1',
    recipient_email: 'kai@trykai.test',
    recipient_name: 'Kai',
    other_name: 'Aakash',
    listing_title: 'DJ Basics',
    deadline,
    people: null,
    ...overrides,
  }
}

function adminReturning(data: unknown, error: { message?: string; code?: string } | null = null) {
  return { rpc: vi.fn(async () => ({ data, error })) }
}

describe('review reminder emails', () => {
  it('asks the guest how it went, with a link to the review and the closing day', () => {
    const email = reviewReminderEmail(row(), 'https://trykai.sg')!
    expect(email.to).toBe('kai@trykai.test')
    expect(email.subject).toBe('🎉 Hope you had a blast at DJ Basics!')
    expect(email.replyTo).toBe('hello@trykai.sg')
    for (const star of [1, 2, 3, 4, 5]) {
      expect(email.html).toContain(`https://trykai.sg/bookings/booking-1?rating=${star}#review`)
    }
    expect(email.html).toContain('We hope you had a blast at DJ Basics with Aakash.')
    expect(email.html).toContain('Reviews close Fri, 13 Nov.')
  })

  it('reminds the guest two days before reviews close', () => {
    const email = reviewReminderEmail(row({ kind: 'guest_nudge' }), 'https://trykai.sg')!
    expect(email.subject).toBe("Your words could make Aakash's day")
    expect(email.html).toContain('https://trykai.sg/bookings/booking-1#review')
    expect(email.html).toContain('Reviews close Fri, 13 Nov.')
    expect(email.html).not.toContain('?rating=')
  })

  it('lists the guests a host has not reviewed, friends included', () => {
    const email = reviewReminderEmail(
      row({
        kind: 'host_prompt',
        booking_id: null,
        recipient_email: 'aakash@trykai.test',
        recipient_name: 'Aakash',
        other_name: null,
        people: ['Kai', 'Airica'],
      }),
      'https://trykai.sg',
    )!
    expect(email.to).toBe('aakash@trykai.test')
    expect(email.subject).toBe("👏 That's a wrap on DJ Basics!")
    expect(email.replyTo).toBeUndefined()
    expect(email.html).toContain('Thank you for teaching DJ Basics.')
    expect(email.html).toContain('>Kai</td>')
    expect(email.html).toContain('>Airica</td>')
    expect(email.html).toContain('Reviews close Fri, 13 Nov.')
    expect(email.html).toContain('https://trykai.sg/hosting')
    expect(email.html).toContain('Review your guests')
  })

  it('counts one class as the first, even with two close together or at once', () => {
    const a = { id: 'a', starts_at: '2026-12-26T02:00:00+00:00' }
    const b = { id: 'b', starts_at: '2026-12-26T04:00:00+00:00' }
    const twin = { id: 'c', starts_at: '2026-12-26T02:00:00Z' }
    expect(isEarliestSession(a, null)).toBe(true)
    expect(isEarliestSession(b, a)).toBe(false)
    expect(isEarliestSession(a, twin)).toBe(true)
    expect(isEarliestSession(twin, a)).toBe(false)
  })

  it('thanks a host for their first class, and only then', () => {
    const host = row({ kind: 'host_prompt', booking_id: null, recipient_name: 'Aakash', people: ['Kai'] })
    const first = reviewReminderEmail(host, 'https://trykai.sg', true)!
    expect(first.subject).toBe('🎉 You taught your first TryKai class!')
    expect(first.html).toContain('You did it!')
    expect(first.html).toContain('How did it feel?')
    expect(first.html).toContain('Review your guest<')
    const nudge = reviewReminderEmail({ ...host, kind: 'host_nudge' }, 'https://trykai.sg', true)!
    expect(nudge.html).not.toContain('You did it!')
  })

  it('reminds the host, singular button for one guest', () => {
    const email = reviewReminderEmail(
      row({ kind: 'host_nudge', booking_id: null, recipient_name: 'Aakash', people: ['Kai'] }),
      'https://trykai.sg',
    )!
    expect(email.subject).toBe("Your words could make Kai's day")
    expect(email.html).toMatch(/Reviews close<\/span>\s*<span[^>]*>Fri, 13 Nov<\/span>/)
    expect(email.html).toContain('Review your guest<')
  })

  it('skips rows it cannot address', () => {
    expect(reviewReminderEmail(row({ recipient_email: null }))).toBeNull()
    expect(reviewReminderEmail(row({ listing_title: ' ' }))).toBeNull()
    expect(reviewReminderEmail(row({ deadline: null }))).toBeNull()
    expect(reviewReminderEmail(row({ booking_id: null }))).toBeNull()
    expect(reviewReminderEmail(row({ kind: 'host_prompt', people: [] }))).toBeNull()
    expect(reviewReminderEmail(row({ kind: 'host_prompt', people: null }))).toBeNull()
  })

  it('escapes names and titles', () => {
    const guest = reviewPromptGuestHtml({
      guestName: '<b>Kai</b>',
      hostName: '<i>A</i>',
      listingTitle: '<script>x</script>',
      deadline: 'Fri',
      bookingId: 'b"1',
      reminder: false,
    })
    expect(guest).not.toContain('<script>x</script>')
    expect(guest).not.toContain('<b>Kai</b>')
    expect(guest).not.toContain('<i>A</i>')
    const host = reviewPromptHostHtml({
      hostName: 'A',
      listingTitle: 'T & U',
      people: ['<img src=x>'],
      deadline: 'Fri',
      reminder: true,
    })
    expect(host).not.toContain('<img src=x>')
    expect(reviewPromptGuestSubject('', 'X', true)).toBe("Your words could make your host's day")
    expect(reviewPromptGuestSubject('Bits & Beads', 'X', true)).toBe("Your words could make Bits & Beads' day")
    expect(reviewPromptHostSubject('X', ['A', 'B'], true)).toBe('Your words could make their day')
  })
})

describe('sendReviewReminders', () => {
  it('claims with the cap and sends one email per row', async () => {
    const admin = adminReturning([row(), row({ kind: 'host_prompt', booking_id: null, people: ['Kai'] })])
    const send = vi.fn(async () => {})
    const summary = await sendReviewReminders(admin, { apiKey: 'k', siteUrl: 'https://trykai.sg', cap: 150, send })
    expect(admin.rpc).toHaveBeenCalledWith('claim_review_reminders', { p_limit: 150 })
    expect(send).toHaveBeenCalledTimes(2)
    expect(summary).toEqual({ review_emails_sent: 2, review_emails_failed: 0, review_reminders_skipped: false })
  })

  it('counts a failed send and carries on', async () => {
    const admin = adminReturning([row(), row({ booking_id: 'booking-2' }), row({ recipient_email: null })])
    const send = vi.fn().mockRejectedValueOnce(new Error('bounce')).mockResolvedValueOnce(undefined)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const summary = await sendReviewReminders(admin, { apiKey: 'k', cap: 10, send })
    expect(summary.review_emails_sent).toBe(1)
    expect(summary.review_emails_failed).toBe(2)
    errorSpy.mockRestore()
  })

  it('copies host prompts to Telegram after the email, never guest ones', async () => {
    const admin = adminReturning([
      row(),
      row({ kind: 'host_prompt', booking_id: null, people: ['Kai'] }),
      row({ kind: 'host_nudge', booking_id: null, people: ['Kai'] }),
    ])
    const send = vi.fn(async () => {})
    const onHostSent = vi.fn(async () => {})
    await sendReviewReminders(admin, { apiKey: 'k', cap: 10, send, onHostSent })
    expect(onHostSent.mock.calls.map((call) => (call as unknown as [ReviewReminderRow])[0].kind)).toEqual(['host_prompt', 'host_nudge'])
  })

  it('skips Telegram when the host email failed, and survives a Telegram error', async () => {
    const admin = adminReturning([
      row({ kind: 'host_prompt', booking_id: null, people: ['Kai'] }),
      row({ kind: 'host_nudge', booking_id: null, people: ['Kai'] }),
    ])
    const send = vi.fn().mockRejectedValueOnce(new Error('bounce')).mockResolvedValueOnce(undefined)
    const onHostSent = vi.fn(async () => {
      throw new Error('telegram down')
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const summary = await sendReviewReminders(admin, { apiKey: 'k', cap: 10, send, onHostSent })
    expect(onHostSent).toHaveBeenCalledTimes(1)
    expect(summary).toMatchObject({ review_emails_sent: 1, review_emails_failed: 1 })
    errorSpy.mockRestore()
  })

  it('skips quietly before 00051 is applied', async () => {
    const admin = adminReturning(null, {
      code: 'PGRST202',
      message: 'Could not find the function public.claim_review_reminders(p_limit) in the schema cache',
    })
    const send = vi.fn()
    const summary = await sendReviewReminders(admin, { apiKey: 'k', cap: 10, send })
    expect(summary.review_reminders_skipped).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('throws on any other database error so the job logs it', async () => {
    const admin = adminReturning(null, { message: 'permission denied' })
    await expect(sendReviewReminders(admin, { apiKey: 'k', cap: 10 })).rejects.toThrow(/permission denied/)
  })

  it('does nothing when the email cap is used up', async () => {
    const admin = adminReturning([row()])
    const summary = await sendReviewReminders(admin, { apiKey: 'k', cap: 0 })
    expect(admin.rpc).not.toHaveBeenCalled()
    expect(summary.review_emails_sent).toBe(0)
  })

  it('recognises a missing function', () => {
    expect(isMissingFunction(null)).toBe(false)
    expect(isMissingFunction({ code: 'PGRST202' })).toBe(true)
    expect(isMissingFunction({ message: 'function public.claim_review_reminders(integer) does not exist' })).toBe(true)
    expect(isMissingFunction({ message: 'timeout' })).toBe(false)
  })
})

describe('quiet hours', () => {
  const at = (sgt: string) => Date.parse(`2026-12-26T${sgt}:00+08:00`)

  it('runs from 9pm to 9am in Singapore', () => {
    expect(['21:00', '23:17', '00:17', '08:59'].map((time) => isReviewQuietTime(at(time)))).toEqual([true, true, true, true])
    expect(['09:00', '09:17', '14:00', '20:59'].map((time) => isReviewQuietTime(at(time)))).toEqual([false, false, false, false])
  })

  it('claims nothing overnight, so the morning run still finds it', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    await sendReviewReminders({ rpc }, { apiKey: 're', cap: 10, nowMs: at('23:17') })
    expect(rpc).not.toHaveBeenCalled()
    await sendReviewReminders({ rpc }, { apiKey: 're', cap: 10, nowMs: at('09:17') })
    expect(rpc).toHaveBeenCalledTimes(1)
  })
})

describe('send-reminders wiring', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../send-reminders/index.ts'), 'utf8')

  it('sends review reminders inside their own try, before session reminders', () => {
    const reviewAt = source.indexOf('await sendReviewReminders(admin')
    const sessionsAt = source.indexOf(".from('sessions')")
    expect(reviewAt).toBeGreaterThan(-1)
    expect(reviewAt).toBeLessThan(sessionsAt)
    expect(source.slice(source.lastIndexOf('try {', reviewAt), reviewAt)).toMatch(/try \{\s*reviewSummary =/)
    expect(source).toMatch(/cap: REMINDER_EMAIL_CAP,\s*nowMs,/)
    expect(source).toMatch(/let emailsLeft = REMINDER_EMAIL_CAP - reviewSummary\.review_emails_sent/)
  })

  it('copies host session reminders and review prompts to Telegram (00052)', () => {
    expect(source).toMatch(/onHostSent: async \(row\) =>/)
    expect(source).toMatch(/notifyUserTelegram\(admin, hostId, telegramReviewPrompt\(/)
    const hostSent = source.indexOf('summary.hosts_sent += 1')
    expect(source.indexOf('telegramSessionReminder({', hostSent)).toBeGreaterThan(hostSent)
    expect((source.match(/listings!inner \(\s*host_id,/g) ?? []).length).toBe(2)
  })
})

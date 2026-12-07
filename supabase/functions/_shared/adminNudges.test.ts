import { describe, expect, it } from 'vitest'
import { ago, formatNudgeDigest, groupOpenNudges, isNewNudge, nudgeAlertMessage } from './adminNudges.ts'

const NOW = Date.parse('2026-12-08T02:00:00.000Z')

function interest(listingId: string, updatedAt: string, guest: string, extra: Record<string, unknown> = {}) {
  return {
    listing_id: listingId,
    updated_at: updatedAt,
    group_size: 1,
    guest: { display_name: guest },
    listings: {
      id: listingId,
      title: listingId === 'clay' ? 'Clay basics' : 'Crochet keychains',
      is_active: true,
      host: listingId === 'clay'
        ? { display_name: 'Pris', phone: '91234567', email: 'pris@example.com' }
        : { display_name: 'Evelyn', phone: null, email: 'evelyn@example.com' },
    },
    ...extra,
  }
}

describe('groupOpenNudges', () => {
  it('groups by listing, counts people, and puts the longest waiting first', () => {
    const groups = groupOpenNudges(
      [
        interest('crochet', '2026-12-06T02:00:00.000Z', 'Jun'),
        interest('clay', '2026-12-03T02:00:00.000Z', 'Mei', { group_size: 2 }),
        interest('clay', '2026-12-07T02:00:00.000Z', 'Ana'),
      ],
      [{ listing_id: 'clay', notified_at: '2026-12-03T03:00:00.000Z' }],
    )
    expect(groups.map((g) => g.listingId)).toEqual(['clay', 'crochet'])
    expect(groups[0]).toMatchObject({
      keenCount: 2,
      people: 3,
      guestNames: ['Mei', 'Ana'],
      firstNudgeAt: '2026-12-03T02:00:00.000Z',
      lastNudgeAt: '2026-12-07T02:00:00.000Z',
      hostEmailedAt: '2026-12-03T03:00:00.000Z',
      hostPhone: '91234567',
    })
    expect(groups[1].hostEmailedAt).toBeNull()
  })

  it('leaves out listings that were taken down', () => {
    const groups = groupOpenNudges(
      [interest('clay', '2026-12-03T02:00:00.000Z', 'Mei', { listings: { id: 'clay', title: 'Clay', is_active: false } })],
      [],
    )
    expect(groups).toEqual([])
  })
})

describe('formatNudgeDigest', () => {
  it('lists each listing with keen guests, how long, and how to reach the host', () => {
    const groups = groupOpenNudges(
      [
        interest('clay', '2026-12-03T02:00:00.000Z', 'Mei', { group_size: 2 }),
        interest('crochet', '2026-12-08T01:00:00.000Z', 'Jun'),
      ],
      [{ listing_id: 'clay', notified_at: '2026-12-03T03:00:00.000Z' }],
    )
    const text = formatNudgeDigest(groups, NOW, 'https://trykai.sg/')
    expect(text).toContain('Open nudges: 2 listings, 2 guests waiting for dates. Longest waiting first.')
    expect(text).toContain('1. Clay basics · Pris\n1 keen, 2 people (Mei) · first nudge 5 days ago · host emailed 3 Dec')
    expect(text).toContain('Bump: 91234567 · pris@example.com\nhttps://trykai.sg/listings/clay')
    expect(text).toContain('2. Crochet keychains · Evelyn\n1 keen (Jun) · first nudge today · host not emailed yet')
    expect(text).toContain('Bump: evelyn@example.com')
  })

  it('says so when nobody is waiting', () => {
    expect(formatNudgeDigest([], NOW)).toMatch(/^No open nudges/)
  })

  it('stays under Telegram\'s message limit', () => {
    const many = groupOpenNudges(
      Array.from({ length: 40 }, (_, i) =>
        interest(`l${i}`, '2026-12-01T00:00:00.000Z', 'Guest'.repeat(20), {
          listings: { id: `l${i}`, title: 'A long listing title '.repeat(5), is_active: true, host: { display_name: 'Host' } },
        }),
      ),
      [],
    )
    const text = formatNudgeDigest(many, NOW)
    expect(text.length).toBeLessThan(4096)
    expect(text).toMatch(/\+\d+ more\. Oldest are shown first\.$/)
  })
})

describe('nudge alert', () => {
  it('names guest, listing and host, and links the listing', () => {
    const message = nudgeAlertMessage({
      guestName: 'Mei',
      listingId: 'clay',
      listingTitle: 'Clay basics',
      hostName: 'Pris',
      keenCount: 3,
      siteUrl: 'https://trykai.sg',
    })
    expect(message.text).toBe(
      'Nudge: Mei is keen on Clay basics (Pris), which has no dates. 3 guests waiting. Send /nudges for every listing to bump.',
    )
    expect(message.url).toBe('https://trykai.sg/listings/clay')
  })

  it('fires for a new or reopened nudge, not for edits to an open one', () => {
    expect(isNewNudge(null, NOW)).toBe(true)
    expect(isNewNudge({ notified_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-11-30T00:00:00.000Z' }, NOW)).toBe(true)
    expect(isNewNudge({ notified_at: null, updated_at: '2026-10-01T00:00:00.000Z' }, NOW)).toBe(true)
    expect(isNewNudge({ notified_at: null, updated_at: '2026-12-07T00:00:00.000Z' }, NOW)).toBe(false)
  })

  it('says how long ago in days', () => {
    expect(ago('2026-12-08T00:00:00.000Z', NOW)).toBe('today')
    expect(ago('2026-12-07T01:00:00.000Z', NOW)).toBe('1 day ago')
    expect(ago(null, NOW)).toBe('unknown')
  })
})

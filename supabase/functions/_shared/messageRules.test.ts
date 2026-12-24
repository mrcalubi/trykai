import { describe, expect, it } from 'vitest'
import { sharesContact } from './messageRules.ts'

describe('sharesContact', () => {
  it('spots numbers, links, emails and other channels', () => {
    for (const text of ['call me at 9123 4567', '+65 81234567', 'see www.mysite.com', 'ben@mail.com', 'dm me on whatsapp', 'just paynow me', 'https://x.io', '91 23 45 67', 'nine: 9 1 2 3 4 5 6 7', '8-1-2-3-4-5-6-7', '+65 91 234 567']) {
      expect(sharesContact(text)).toBe(true)
    }
    for (const text of ['See you at 2pm, room 12', 'S$80 for two', 'Is 6.30 or 8.30 better on 12 Dec?', 'Can 8 of us come on 9 January 2027?', 'order 91234567890', '', undefined, null]) {
      expect(sharesContact(text)).toBe(false)
    }
  })
})

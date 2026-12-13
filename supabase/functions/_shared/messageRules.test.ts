import { describe, expect, it } from 'vitest'
import { sharesContact } from './messageRules.ts'

describe('sharesContact', () => {
  it('spots numbers, links, emails and other channels', () => {
    for (const text of ['call me at 9123 4567', '+65 81234567', 'see www.mysite.com', 'ben@mail.com', 'dm me on whatsapp', 'just paynow me', 'https://x.io']) {
      expect(sharesContact(text)).toBe(true)
    }
    for (const text of ['See you at 2pm, room 12', 'S$80 for two', '', undefined, null]) {
      expect(sharesContact(text)).toBe(false)
    }
  })
})

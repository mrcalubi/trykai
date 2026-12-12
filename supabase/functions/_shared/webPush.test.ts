import { describe, expect, it, vi } from 'vitest'
import { pushPayload, sendPushToUser } from './webPush.ts'

function fakeAdmin(rows: unknown) {
  const deletes: string[] = []
  const updates: unknown[] = []
  const admin = {
    deletes,
    updates,
    from: vi.fn(() => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        delete: () => ({ eq: async (_col: string, value: string) => deletes.push(value) }),
        update: (payload: unknown) => {
          updates.push(payload)
          return { eq: async () => ({}) }
        },
        eq: async () => ({ data: rows, error: null }),
      }
      return chain
    }),
  }
  return admin
}

const message = { title: 'Hana · Pottery', body: 'See you soon', url: '/messages/b1' }

describe('web push', () => {
  it('builds a short payload', () => {
    expect(JSON.parse(pushPayload({ ...message, title: 'x'.repeat(100), body: 'y'.repeat(200) }))).toEqual({
      title: 'x'.repeat(80),
      body: 'y'.repeat(160),
      url: '/messages/b1',
      tag: '/messages/b1',
    })
  })

  it('sends to every browser, forgets gone ones and marks use', async () => {
    const admin = fakeAdmin([
      { endpoint: 'https://a', p256dh: 'p', auth: 'a' },
      { endpoint: 'https://gone', p256dh: 'p', auth: 'a' },
      { endpoint: 'https://broken', p256dh: 'p', auth: 'a' },
      { endpoint: 'https://expired', p256dh: 'p', auth: 'a' },
    ])
    const sender = vi.fn(async (row: { endpoint: string }) => {
      if (row.endpoint === 'https://gone') return 410
      if (row.endpoint === 'https://broken') throw new Error('network')
      if (row.endpoint === 'https://expired') throw Object.assign(new Error('x'), { statusCode: 404 })
      return 201
    })
    expect(await sendPushToUser({ admin, userId: 'u1', message, sender })).toBe(1)
    expect(admin.deletes).toEqual(['https://gone', 'https://expired'])
    expect(admin.updates).toHaveLength(1)
    expect(JSON.parse(sender.mock.calls[0][1] as string).url).toBe('/messages/b1')
  })

  it('does nothing without browsers, and never throws', async () => {
    const sender = vi.fn()
    expect(await sendPushToUser({ admin: fakeAdmin(null), userId: 'u1', message, sender })).toBe(0)
    expect(sender).not.toHaveBeenCalled()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = { from: () => { throw new Error('down') } }
    expect(await sendPushToUser({ admin: broken, userId: 'u1', message, sender })).toBe(0)
  })
})

import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminPromoCodes from './AdminPromoCodes'
import { supabase } from '../lib/supabase'
import { renderWithRouter } from '../test/render'
import { makeAuthSession } from '../test/fixtures'

vi.mock('../lib/supabase')

function makeCode(overrides = {}) {
  return {
    id: 'code-1',
    code: 'XMAS',
    kind: 'fixed',
    percent_off: null,
    amount_off_cents: 150,
    max_off_cents: null,
    min_spend_cents: null,
    starts_at: null,
    ends_at: '2026-12-26T15:59:00.000Z',
    max_uses: null,
    once_per_account: true,
    active: true,
    note: 'IG story',
    paid: 3,
    pending: 1,
    discountGiven: 450,
    ...overrides,
  }
}

function givenAdmin(handlers) {
  supabase.functions.invoke.mockImplementation(async (name, options) => {
    const handler = handlers[options?.body?.action]
    return handler ? handler(options.body) : { data: null, error: null }
  })
}

function renderPage() {
  return renderWithRouter(<AdminPromoCodes />, { route: '/admin/promo-codes', path: '/admin/promo-codes' })
}

beforeEach(() => {
  // The codes below end on 26 December 2026. Later than that they read Ended.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-24T04:00:00Z'))
  supabase.__reset()
  supabase.auth.getSession.mockResolvedValue({
    data: { session: makeAuthSession({ user: { id: 'admin-1' } }) },
    error: null,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AdminPromoCodes', () => {
  it('lists codes with their terms, uses and cost', async () => {
    givenAdmin({
      list: () => ({
        data: {
          codes: [
            makeCode(),
            makeCode({
              id: 'code-2',
              code: 'TEN',
              kind: 'percent',
              percent_off: 10,
              amount_off_cents: null,
              max_off_cents: 300,
              min_spend_cents: 3000,
              starts_at: '2026-12-20T00:00:00.000Z',
              max_uses: 20,
              once_per_account: false,
              active: false,
              note: null,
              paid: 1,
              pending: 0,
              discountGiven: 120,
            }),
          ],
        },
        error: null,
      }),
    })
    renderPage()

    const xmas = (await screen.findByText(/XMAS · S\$1\.50 off/)).closest('article')
    expect(within(xmas).getByText(/3/).closest('p')).toHaveTextContent('3 paid bookings, 1 in checkout · S$4.50 given away')
    expect(within(xmas).getByText(/once per account/)).toBeInTheDocument()
    const ten = screen.getByText(/TEN · 10% off, up to S\$3 · Paused/).closest('article')
    expect(within(ten).getByText(/min spend S\$30/)).toHaveTextContent('20 uses max · reusable')
    expect(within(ten).getByText(/given away/)).toHaveTextContent('1 paid booking · S$1.20 given away')
    expect(within(ten).getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('shows the real saving before creating, then creates the code', async () => {
    const create = vi.fn(() => ({ data: { code: makeCode() }, error: null }))
    givenAdmin({ list: () => ({ data: { codes: [] }, error: null }), create })
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('No promo codes yet.')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Code'), 'xmas')
    await user.click(screen.getByRole('radio', { name: '% off' }))
    await user.type(screen.getByLabelText('Percent off'), '50')
    await user.type(screen.getByLabelText('Max off (S$, optional)'), '5')
    expect(screen.getByText(/What a guest really saves/)).toBeInTheDocument()
    expect(screen.getByText(/\$20 class/)).toHaveTextContent("S$20 class (S$23 all in): S$1.77 off")

    await user.click(screen.getByRole('radio', { name: 'S$ off' }))
    await user.type(screen.getByLabelText('Amount off (S$)'), '1.5')
    await user.type(screen.getByLabelText('Minimum spend (S$, optional)'), '20')
    await user.type(screen.getByLabelText('Total uses (optional)'), '50')
    await user.click(screen.getByLabelText('Once per account'))
    await user.click(screen.getByRole('button', { name: 'Create code' }))

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'create',
        code: 'xmas',
        kind: 'fixed',
        amount_off_cents: 150,
        min_spend_cents: 2000,
        max_uses: 50,
        once_per_account: false,
        starts_at: null,
      }),
    )
  })

  it('shows a refused create and pauses a code', async () => {
    const setActive = vi.fn(() => ({ data: { ok: true }, error: null }))
    givenAdmin({
      list: () => ({ data: { codes: [makeCode()] }, error: null }),
      create: () => ({ data: { error: 'That code already exists.' }, error: { message: 'non-2xx' } }),
      set_active: setActive,
    })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Pause' }))
    expect(setActive).toHaveBeenCalledWith({ action: 'set_active', id: 'code-1', active: false })

    await user.type(screen.getByLabelText('Code'), 'XMAS')
    await user.type(screen.getByLabelText('Amount off (S$)'), '1')
    await user.type(screen.getByLabelText('Ends (Singapore time)'), '2026-12-26T23:59')
    await user.click(screen.getByRole('button', { name: 'Create code' }))
    expect(await screen.findByText('That code already exists.')).toBeInTheDocument()
  })

  it('shows load and pause errors', async () => {
    givenAdmin({ list: () => ({ data: { error: 'Not authorised' }, error: { message: 'non-2xx' } }) })
    renderPage()
    expect(await screen.findByText('Not authorised')).toBeInTheDocument()
  })

  it('shows a pause error', async () => {
    givenAdmin({
      list: () => ({ data: { codes: [makeCode({ active: false })] }, error: null }),
      set_active: () => ({ data: { error: 'Could not update' }, error: { message: 'non-2xx' } }),
    })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Resume' }))
    expect(await screen.findByText('Could not update')).toBeInTheDocument()
  })

  it('edits a code in Singapore time, keeping its name and type', async () => {
    const update = vi.fn(() => ({ data: { code: makeCode() }, error: null }))
    givenAdmin({ list: () => ({ data: { codes: [makeCode()] }, error: null }), update })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(screen.getByText('Edit XMAS')).toBeInTheDocument()
    expect(screen.queryByLabelText('Code')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Ends (Singapore time)')).toHaveValue('2026-12-26T23:59')

    await user.clear(screen.getByLabelText('Amount off (S$)'))
    await user.type(screen.getByLabelText('Amount off (S$)'), '2')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'code-1', amount_off_cents: 200, ends_at: '2026-12-26T15:59:00.000Z' }),
    )
    expect(await screen.findByText('New code')).toBeInTheDocument()
  })

  it('leaves editing without saving', async () => {
    givenAdmin({ list: () => ({ data: { codes: [makeCode()] }, error: null }) })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Amount off (S$)')).toHaveValue(null)
  })

  it('asks before deleting, and can bring a deleted code back', async () => {
    const remove = vi.fn(() => ({ data: { ok: true, kept: true }, error: null }))
    const restore = vi.fn(() => ({ data: { ok: true }, error: null }))
    let deleted = false
    givenAdmin({
      list: () => ({
        data: { codes: [makeCode(deleted ? { active: false, deleted_at: '2026-12-24T00:00:00.000Z' } : {})] },
        error: null,
      }),
      delete: (body) => {
        deleted = true
        return remove(body)
      },
      restore,
    })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await user.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(remove).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await user.click(screen.getByRole('button', { name: 'Yes, delete' }))
    expect(remove).toHaveBeenCalledWith({ action: 'delete', id: 'code-1' })

    await user.click(await screen.findByRole('button', { name: 'Show deleted codes (1)' }))
    expect(screen.getByText(/XMAS · S\$1\.50 off · Deleted/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Restore' }))
    expect(restore).toHaveBeenCalledWith({ action: 'restore', id: 'code-1' })
  })

  it('warns when a new code has no end date or total', async () => {
    givenAdmin({ list: () => ({ data: { codes: [] }, error: null }) })
    const user = userEvent.setup()
    renderPage()
    await user.type(await screen.findByLabelText('Amount off (S$)'), '2')
    expect(screen.getByText(/runs until you pause it/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Total uses (optional)'), '20')
    expect(screen.queryByText(/runs until you pause it/)).not.toBeInTheDocument()
  })
})

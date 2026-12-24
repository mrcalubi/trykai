import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { edgeFunctionErrorMessage } from '../lib/edgeFunctionError'
import { formatCents } from '../lib/cancellationPolicy'
import { calculateBookingCharge } from '../lib/pricing'
import { normalisePromoCode, promoDiscountCents, promoState } from '../lib/promo'
import Input from '../components/ui/Input'
import Button from '../components/ui/Button'
import PageLoader from '../components/PageLoader'

/** Class prices to show what a code really takes off, after the fee cap. */
const EXAMPLE_LESSON_CENTS = [2000, 4000, 8000]

const EMPTY_FORM = {
  code: '',
  kind: 'fixed',
  percent: '',
  amount: '',
  maxOff: '',
  minSpend: '',
  startsAt: '',
  endsAt: '',
  maxUses: '',
  oncePerAccount: true,
  note: '',
}

const dollarsToCents = (value) => (value === '' ? null : Math.round(Number(value) * 100))
const centsToDollars = (cents) => (cents == null ? '' : String(cents / 100))

// Dates are Singapore time, whatever the laptop is set to.
const SGT_MS = 8 * 60 * 60 * 1000
const localToIso = (value) => (value ? new Date(`${value.slice(0, 16)}:00+08:00`).toISOString() : null)
const isoToLocal = (iso) => (iso ? new Date(Date.parse(iso) + SGT_MS).toISOString().slice(0, 16) : '')

const STATES = {
  live: 'Live',
  scheduled: 'Not started',
  paused: 'Paused',
  ended: 'Ended',
  used_up: 'Fully claimed',
  deleted: 'Deleted',
}

function formFromCode(code) {
  return {
    code: code.code,
    kind: code.kind,
    percent: code.percent_off == null ? '' : String(code.percent_off),
    amount: centsToDollars(code.amount_off_cents),
    maxOff: centsToDollars(code.max_off_cents),
    minSpend: centsToDollars(code.min_spend_cents),
    startsAt: isoToLocal(code.starts_at),
    endsAt: isoToLocal(code.ends_at),
    maxUses: code.max_uses == null ? '' : String(code.max_uses),
    oncePerAccount: code.once_per_account,
    note: code.note ?? '',
  }
}

function formTerms(form) {
  return {
    code: normalisePromoCode(form.code) ?? '',
    kind: form.kind,
    percent_off: form.kind === 'percent' && form.percent !== '' ? Number(form.percent) : null,
    amount_off_cents: form.kind === 'fixed' ? dollarsToCents(form.amount) : null,
    max_off_cents: form.kind === 'percent' ? dollarsToCents(form.maxOff) : null,
    min_spend_cents: dollarsToCents(form.minSpend),
  }
}

/** What a guest booking one seat, paying by card, actually saves at each example price. */
function exampleSavings(terms) {
  return EXAMPLE_LESSON_CENTS.map((lessonCents) => {
    const charge = calculateBookingCharge({ lessonCents, rail: 'card' })
    return {
      lessonCents,
      totalCents: charge.totalAmount,
      offCents: promoDiscountCents({
        promo: terms,
        totalAmount: charge.totalAmount,
        platformFee: charge.platformFee,
        rail: 'card',
      }),
    }
  })
}

function formatWhen(iso) {
  if (!iso) return null
  return new Intl.DateTimeFormat('en-SG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Singapore',
  }).format(new Date(iso))
}

function describeOffer(code) {
  if (code.kind === 'percent') {
    const cap = code.max_off_cents ? `, up to S${formatCents(code.max_off_cents)}` : ''
    return `${code.percent_off}% off${cap}`
  }
  return `S${formatCents(code.amount_off_cents)} off`
}

function describeLimits(code) {
  const parts = []
  if (code.min_spend_cents) parts.push(`min spend S${formatCents(code.min_spend_cents)}`)
  if (code.starts_at) parts.push(`from ${formatWhen(code.starts_at)}`)
  if (code.ends_at) parts.push(`until ${formatWhen(code.ends_at)}`)
  if (code.max_uses) parts.push(`${code.max_uses} uses max`)
  parts.push(code.once_per_account ? 'once per account' : 'reusable')
  return parts.join(' · ')
}

async function callAdmin(body) {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  const { data, error } = await supabase.functions.invoke('admin-promo-codes', {
    body,
    headers: { Authorization: `Bearer ${session?.access_token}` },
  })
  if (error || data?.error) return { error: await edgeFunctionErrorMessage(error, data) }
  return { data }
}

function PromoCard({ code, nowMs, busy, onEdit, onAct }) {
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const state = promoState(code, code.paid + code.pending, nowMs)
  const usable = state === 'live' || state === 'scheduled'

  return (
    <article className={`dashboard-card${usable ? '' : ' admin-promo--off'}`}>
      <p className="dashboard-card__title">
        {code.code} · {describeOffer(code)} · {STATES[state]}
      </p>
      <p className="dashboard-card__meta">{describeLimits(code)}</p>
      <p className="admin-booking__guest">
        <strong>{code.paid}</strong> paid {code.paid === 1 ? 'booking' : 'bookings'}
        {code.pending ? `, ${code.pending} in checkout` : ''} · S{formatCents(code.discountGiven)} given away
      </p>
      {code.note ? <p className="dashboard-card__meta">{code.note}</p> : null}

      <div className="admin-promo__actions">
        {confirmingDelete ? (
          <>
            <span className="admin-promo__question">
              Delete {code.code}? It stops working. Past bookings don&apos;t change.
            </span>
            <button type="button" className="chip chip--active" disabled={busy} onClick={() => onAct({ action: 'delete' })}>
              Yes, delete
            </button>
            <button type="button" className="chip" onClick={() => setConfirmingDelete(false)}>
              Keep it
            </button>
          </>
        ) : code.deleted_at ? (
          <button type="button" className="chip" disabled={busy} onClick={() => onAct({ action: 'restore' })}>
            Restore
          </button>
        ) : (
          <>
            <button type="button" className="chip" onClick={onEdit}>
              Edit
            </button>
            <button
              type="button"
              className="chip"
              disabled={busy}
              onClick={() => onAct({ action: 'set_active', active: !code.active })}
            >
              {code.active ? 'Pause' : 'Resume'}
            </button>
            <button type="button" className="chip" onClick={() => setConfirmingDelete(true)}>
              Delete
            </button>
          </>
        )}
      </div>
    </article>
  )
}

/**
 * Promo codes for campaigns. A code only ever comes out of TryKai's booking
 * fee and stops where that fee would no longer cover Stripe, so the examples
 * show what guests really save.
 */
export default function AdminPromoCodes() {
  const [codes, setCodes] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [editing, setEditing] = useState(null)
  const [showDeleted, setShowDeleted] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const { data, error: loadError } = await callAdmin({ action: 'list' })
    if (loadError) setError(loadError)
    else setCodes(data?.codes ?? [])
    setNowMs(Date.now())
    setLoading(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    void Promise.resolve().then(() => {
      if (!cancelled) void load()
    })
    return () => {
      cancelled = true
    }
  }, [load])

  const set = (key) => (event) =>
    setForm((prev) => ({
      ...prev,
      [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value,
    }))

  function startEditing(code) {
    setEditing(code)
    setForm(formFromCode(code))
    setFormError('')
    document.getElementById('promo-form')?.scrollIntoView?.({ block: 'start' })
  }

  function stopEditing() {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError('')
  }

  async function saveCode(event) {
    event.preventDefault()
    setSaving(true)
    setFormError('')
    const terms = formTerms(form)
    const { error: createError } = await callAdmin({
      ...(editing ? { action: 'update', id: editing.id } : { action: 'create' }),
      code: form.code,
      kind: form.kind,
      percent_off: terms.percent_off,
      amount_off_cents: terms.amount_off_cents,
      max_off_cents: terms.max_off_cents,
      min_spend_cents: terms.min_spend_cents,
      starts_at: localToIso(form.startsAt),
      ends_at: localToIso(form.endsAt),
      max_uses: form.maxUses === '' ? null : Number(form.maxUses),
      once_per_account: form.oncePerAccount,
      note: form.note,
    })
    setSaving(false)
    if (createError) {
      setFormError(createError)
      return
    }
    stopEditing()
    void load()
  }

  async function act(code, body) {
    setBusyId(code.id)
    const { error: actError } = await callAdmin({ ...body, id: code.id })
    setBusyId(null)
    if (actError) {
      setError(actError)
      return
    }
    if (editing?.id === code.id) stopEditing()
    void load()
  }

  const terms = formTerms(form)
  const hasAmount = form.kind === 'percent' ? terms.percent_off > 0 : terms.amount_off_cents > 0
  const examples = hasAmount ? exampleSavings(terms) : []
  const deletedCount = codes.filter((code) => code.deleted_at).length
  const shownCodes = codes.filter((code) => showDeleted || !code.deleted_at)

  return (
    <div className="page page--narrow">
      <h1 className="dashboard-heading">Promo codes</h1>
      <p className="form-card__subtitle">
        A code only comes out of TryKai&apos;s booking fee, and stops where that fee would no longer
        cover Stripe. Hosts are paid the same either way.
      </p>

      <form id="promo-form" className="dashboard-card admin-promo-form" onSubmit={saveCode}>
        <p className="dashboard-card__title">{editing ? `Edit ${editing.code}` : 'New code'}</p>
        {editing ? (
          <p className="dashboard-card__meta">
            Past bookings keep the discount they got. To change the code&apos;s name or type, make a new one.
          </p>
        ) : (
          <>
            <Input id="promo-code" label="Code" value={form.code} onChange={set('code')} placeholder="XMAS5" required />
            <div className="filter-pills" role="radiogroup" aria-label="Discount type">
              {[
                { key: 'fixed', label: 'S$ off' },
                { key: 'percent', label: '% off' },
              ].map((option) => (
                <button
                  key={option.key}
                  type="button"
                  role="radio"
                  aria-checked={form.kind === option.key}
                  className={`chip${form.kind === option.key ? ' chip--active' : ''}`}
                  onClick={() => setForm((prev) => ({ ...prev, kind: option.key }))}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </>
        )}
        {form.kind === 'percent' ? (
          <>
            <Input id="promo-percent" label="Percent off" type="number" min="1" max="100" value={form.percent} onChange={set('percent')} required />
            <Input id="promo-max-off" label="Max off (S$, optional)" type="number" min="0.01" step="0.01" value={form.maxOff} onChange={set('maxOff')} />
          </>
        ) : (
          <Input id="promo-amount" label="Amount off (S$)" type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} required />
        )}
        <Input id="promo-min-spend" label="Minimum spend (S$, optional)" type="number" min="0.01" step="0.01" value={form.minSpend} onChange={set('minSpend')} />
        <Input id="promo-starts" label="Starts (Singapore time, optional)" type="datetime-local" value={form.startsAt} onChange={set('startsAt')} />
        <Input id="promo-ends" label="Ends (Singapore time)" type="datetime-local" value={form.endsAt} onChange={set('endsAt')} />
        <Input id="promo-max-uses" label="Total uses (optional)" type="number" min="1" step="1" value={form.maxUses} onChange={set('maxUses')} />
        <label className="checkbox-label">
          <input type="checkbox" checked={form.oncePerAccount} onChange={set('oncePerAccount')} />
          Once per account
        </label>
        <Input id="promo-note" label="Note (only the team sees this)" value={form.note} onChange={set('note')} placeholder="Christmas 2026 IG story" />

        {hasAmount && !form.endsAt && !form.maxUses ? (
          <p className="dashboard-card__meta">No end date or total uses, so this runs until you pause it.</p>
        ) : null}

        {examples.length > 0 ? (
          <div className="admin-promo-examples" aria-live="polite">
            <p className="dashboard-card__meta">What a guest really saves, one seat by card:</p>
            <ul>
              {examples.map((row) => (
                <li key={row.lessonCents}>
                  S{formatCents(row.lessonCents)} class (S{formatCents(row.totalCents)} all in): S
                  {formatCents(row.offCents)} off
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {formError && <p className="error-message">{formError}</p>}
        <Button type="submit" loading={saving} loadingLabel={editing ? 'Saving' : 'Creating code'}>
          {editing ? 'Save changes' : 'Create code'}
        </Button>
        {editing ? (
          <Button type="button" variant="secondary" onClick={stopEditing}>
            Cancel
          </Button>
        ) : null}
      </form>

      {error && <p className="error-message">{error}</p>}

      {loading ? (
        <PageLoader />
      ) : shownCodes.length === 0 ? (
        <p className="empty-state">No promo codes yet.</p>
      ) : (
        <div className="admin-bookings">
          {shownCodes.map((code) => (
            <PromoCard
              key={code.id}
              code={code}
              nowMs={nowMs}
              busy={busyId !== null}
              onEdit={() => startEditing(code)}
              onAct={(body) => act(code, body)}
            />
          ))}
        </div>
      )}

      {deletedCount > 0 ? (
        <button
          type="button"
          className="chip admin-promo__show-deleted"
          onClick={() => setShowDeleted((shown) => !shown)}
        >
          {showDeleted ? 'Hide deleted codes' : `Show deleted codes (${deletedCount})`}
        </button>
      ) : null}
    </div>
  )
}

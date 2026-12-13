import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { edgeFunctionErrorMessage } from '../lib/edgeFunctionError'
import { formatCents } from '../lib/cancellationPolicy'
import { calculateBookingCharge } from '../lib/pricing'
import { normalisePromoCode, promoDiscountCents } from '../lib/promo'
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
const localToIso = (value) => (value ? new Date(value).toISOString() : null)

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

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const { data, error: loadError } = await callAdmin({ action: 'list' })
    if (loadError) setError(loadError)
    else setCodes(data?.codes ?? [])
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

  async function createCode(event) {
    event.preventDefault()
    setSaving(true)
    setFormError('')
    const terms = formTerms(form)
    const { error: createError } = await callAdmin({
      action: 'create',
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
    setForm(EMPTY_FORM)
    void load()
  }

  async function toggle(code) {
    const { error: toggleError } = await callAdmin({ action: 'set_active', id: code.id, active: !code.active })
    if (toggleError) setError(toggleError)
    else void load()
  }

  const terms = formTerms(form)
  const hasAmount = form.kind === 'percent' ? terms.percent_off > 0 : terms.amount_off_cents > 0
  const examples = hasAmount ? exampleSavings(terms) : []

  return (
    <div className="page page--narrow">
      <h1 className="dashboard-heading">Promo codes</h1>
      <p className="form-card__subtitle">
        A code only comes out of TryKai&apos;s booking fee, and stops where that fee would no longer
        cover Stripe. Hosts are paid the same either way.
      </p>

      <form className="dashboard-card admin-promo-form" onSubmit={createCode}>
        <p className="dashboard-card__title">New code</p>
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
        {form.kind === 'percent' ? (
          <>
            <Input id="promo-percent" label="Percent off" type="number" min="1" max="100" value={form.percent} onChange={set('percent')} required />
            <Input id="promo-max-off" label="Max off (S$, optional)" type="number" min="0.01" step="0.01" value={form.maxOff} onChange={set('maxOff')} />
          </>
        ) : (
          <Input id="promo-amount" label="Amount off (S$)" type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} required />
        )}
        <Input id="promo-min-spend" label="Minimum spend (S$, optional)" type="number" min="0.01" step="0.01" value={form.minSpend} onChange={set('minSpend')} />
        <Input id="promo-starts" label="Starts (optional)" type="datetime-local" value={form.startsAt} onChange={set('startsAt')} />
        <Input id="promo-ends" label="Ends" type="datetime-local" value={form.endsAt} onChange={set('endsAt')} />
        <Input id="promo-max-uses" label="Total uses (optional)" type="number" min="1" step="1" value={form.maxUses} onChange={set('maxUses')} />
        <label className="checkbox-label">
          <input type="checkbox" checked={form.oncePerAccount} onChange={set('oncePerAccount')} />
          Once per account
        </label>
        <Input id="promo-note" label="Note (only the team sees this)" value={form.note} onChange={set('note')} placeholder="Christmas 2026 IG story" />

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
        <Button type="submit" loading={saving} loadingLabel="Creating code">
          Create code
        </Button>
      </form>

      {error && <p className="error-message">{error}</p>}

      {loading ? (
        <PageLoader />
      ) : codes.length === 0 ? (
        <p className="empty-state">No promo codes yet.</p>
      ) : (
        <div className="admin-bookings">
          {codes.map((code) => (
            <article
              key={code.id}
              className={`dashboard-card admin-promo${code.active ? '' : ' admin-booking--cancelled'}`}
            >
              <p className="dashboard-card__title">
                {code.code} · {describeOffer(code)}
                {code.active ? '' : ' · Paused'}
              </p>
              <p className="dashboard-card__meta">{describeLimits(code)}</p>
              <p className="admin-booking__guest">
                <strong>{code.paid}</strong> paid {code.paid === 1 ? 'booking' : 'bookings'}
                {code.pending ? `, ${code.pending} in checkout` : ''} · S{formatCents(code.discountGiven)} given
                away
              </p>
              {code.note ? <p className="dashboard-card__meta">{code.note}</p> : null}
              <button type="button" className="chip" onClick={() => toggle(code)}>
                {code.active ? 'Pause' : 'Resume'}
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}

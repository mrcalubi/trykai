import FormattedPrice from './FormattedPrice'
import InfoTip from './ui/InfoTip'
import { GROUP_DISCOUNT_TIERS } from '../lib/pricing'
import { formatCents } from '../lib/cancellationPolicy'

export default function ListingPricePanel({ breakdown, groupSize }) {
  if (!breakdown) return null

  const spots = groupSize || breakdown.groupSize || 1
  const showYouGet = breakdown.youReceiveCents != null
  const footnote =
    breakdown.isFoundingHost === true
      ? 'Founding host: no host fee, ever.'
      : breakdown.isFoundingHost === false
        ? '10% host fee from your 4th booking.'
        : null

  return (
    <div className="price-panel" aria-live="polite">
      <div className={`price-panel__figures${showYouGet ? '' : ' price-panel__figures--solo'}`}>
        <p className="price-panel__figure">
          <span className="price-panel__figure-label">Guests pay</span>
          <span className="price-panel__figure-amount">
            <FormattedPrice cents={breakdown.guestsPayCents} />
          </span>
          <span className="price-panel__figure-unit">per person</span>
        </p>
        {showYouGet ? (
          <p className="price-panel__figure">
            <span className="price-panel__figure-label">You get</span>
            <span className="price-panel__figure-amount">
              <FormattedPrice cents={breakdown.youReceiveCents} />
            </span>
            <span className="price-panel__figure-unit">per person</span>
          </p>
        ) : null}
      </div>

      {breakdown.fullSessionHighCents != null ? (
        <div className="price-panel__session">
          <p className="price-panel__session-line">
            Full session of {spots}:{' '}
            <span className="price-panel__amount">
              <FormattedPrice cents={breakdown.fullSessionCents ?? breakdown.fullSessionHighCents} />
            </span>
          </p>
          <InfoTip label="How these numbers work">
            {breakdown.groupPricing ? (
              <>
                <span className="info-tip__line">If guests book together:</span>
                {GROUP_DISCOUNT_TIERS.map((tier) => (
                  <span key={String(tier.guests)} className="info-tip__line info-tip__line--item">
                    {tier.guests} guests: {tier.percent}% off the lesson
                  </span>
                ))}
                <span className="info-tip__line">
                  One group of {spots}: {formatCents(breakdown.togetherCents)} before any host fee.
                </span>
              </>
            ) : (
              <span className="info-tip__line">
                Group discounts are off. Guests pay the same per person at every group size.
              </span>
            )}
            {breakdown.afterFeeCents != null ? (
              <span className="info-tip__line">
                After the 10% host fee (from your 4th booking):{' '}
                {formatCents(breakdown.afterFeeCents)} per person.
              </span>
            ) : null}
          </InfoTip>
        </div>
      ) : null}

      {footnote ? <p className="price-panel__note">{footnote}</p> : null}
    </div>
  )
}

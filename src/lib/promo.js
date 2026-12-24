/**
 * Promo code helpers for checkout and /admin/promo-codes. The maths lives in
 * _shared/promo.ts so the discount shown here is the one create-payment-intent
 * charges.
 */
export {
  normalisePromoCode,
  promoDiscountCents,
  promoFeeRoomCents,
  promoRequestedCents,
  promoState,
  withPromo,
} from '../../supabase/functions/_shared/promo.ts'

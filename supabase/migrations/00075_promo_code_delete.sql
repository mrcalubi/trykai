-- Promo codes can be deleted (DECISIONS.md, 24 December 2026).
--
-- A code nobody used is removed for good. One with bookings behind it cannot
-- be (bookings and promo_redemptions point at it), so it is hidden instead:
-- deleted_at is set and it is paused, and every existing check already refuses
-- a paused code. Only the service role reads or writes promo_codes.
--
-- Additive. Safe to run more than once.

alter table public.promo_codes
  add column if not exists deleted_at timestamptz;

comment on column public.promo_codes.deleted_at is
  'Deleted by an admin but kept for the bookings that used it. Always paused (active = false).';

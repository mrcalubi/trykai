-- Promo codes: a checkout someone left no longer holds a use for good
-- (DECISIONS.md, 14 December 2026).
--
-- Closing the tab leaves the booking pending, so its promo redemption stayed
-- pending and counted against the code's total uses forever. Now someone
-- else's unpaid checkout counts for 60 minutes from when it started
-- (PROMO_CHECKOUT_HOLD_MINUTES in _shared/promo.ts). The guest's own unpaid
-- checkouts still count here: check-promo-code and create-payment-intent
-- cancel the ones they left before claiming (_shared/promoCheckout.ts), so any
-- left are really in progress or being paid.
--
-- A checkout older than that which is paid after all still confirms, so a
-- limited code can very rarely go one or two over its total.
--
-- Replaces claim_promo_redemption from 00063; nothing else changes. Safe to
-- run more than once.

create or replace function public.claim_promo_redemption(
  p_promo_id uuid,
  p_booking_id uuid,
  p_user_id uuid,
  p_discount_cents integer
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  promo public.promo_codes%rowtype;
  uses_so_far integer;
  uses_by_user integer;
begin
  select * into promo from public.promo_codes where id = p_promo_id for update;
  if not found then return 'not_found'; end if;
  if not promo.active then return 'paused'; end if;
  if promo.starts_at is not null and promo.starts_at > now() then return 'not_started'; end if;
  if promo.ends_at is not null and promo.ends_at <= now() then return 'ended'; end if;

  select count(*) into uses_so_far
    from public.promo_redemptions
    where promo_code_id = p_promo_id
      and status <> 'cancelled'
      and (
        status <> 'pending'
        or user_id = p_user_id
        or created_at > now() - interval '60 minutes'
      );
  if promo.max_uses is not null and uses_so_far >= promo.max_uses then return 'used_up'; end if;

  if promo.once_per_account then
    select count(*) into uses_by_user
      from public.promo_redemptions
      where promo_code_id = p_promo_id and user_id = p_user_id and status <> 'cancelled';
    if uses_by_user > 0 then return 'already_used'; end if;
  end if;

  insert into public.promo_redemptions (promo_code_id, booking_id, user_id, discount_cents)
    values (p_promo_id, p_booking_id, p_user_id, p_discount_cents);
  return null;
end;
$$;

revoke all on function public.claim_promo_redemption(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_promo_redemption(uuid, uuid, uuid, integer) to service_role;

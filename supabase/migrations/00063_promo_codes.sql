-- Promo codes for campaigns such as the Christmas promotion (DECISIONS.md,
-- 10 December 2026).
--
-- promo_codes      one row per code, made and paused from /admin/promo-codes.
-- promo_redemptions one row per booking that used a code. Its status follows the
--                  booking's (trigger below), so an abandoned or cancelled
--                  checkout frees the use again.
-- bookings         promo_code_id and promo_discount_cents record what was taken
--                  off. total_amount and platform_fee are already net of it, so
--                  refund and payout maths are unchanged.
--
-- The discount itself is worked out in _shared/promo.ts and is capped so that
-- TryKai's booking fee always still covers Stripe's fee. The host is paid the
-- same as without a code.
--
-- No client access: only the service role (edge functions) reads or writes
-- these tables. Safe to run more than once.

create table if not exists public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9]{3,20}$'),
  kind text not null check (kind in ('percent', 'fixed')),
  percent_off integer check (percent_off between 1 and 100),
  amount_off_cents integer check (amount_off_cents > 0),
  max_off_cents integer check (max_off_cents > 0),
  min_spend_cents integer check (min_spend_cents > 0),
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses integer check (max_uses > 0),
  once_per_account boolean not null default true,
  active boolean not null default true,
  note text,
  created_by uuid references public.users (id),
  created_at timestamptz not null default now(),
  constraint promo_codes_amount_matches_kind check (
    (kind = 'percent' and percent_off is not null and amount_off_cents is null)
    or (kind = 'fixed' and amount_off_cents is not null and percent_off is null and max_off_cents is null)
  ),
  constraint promo_codes_dates_check check (ends_at is null or starts_at is null or ends_at > starts_at)
);

create table if not exists public.promo_redemptions (
  id uuid primary key default gen_random_uuid(),
  promo_code_id uuid not null references public.promo_codes (id) on delete restrict,
  booking_id uuid not null unique references public.bookings (id) on delete cascade,
  user_id uuid not null references public.users (id),
  discount_cents integer not null check (discount_cents > 0),
  status text not null default 'pending',
  created_at timestamptz not null default now()
);

create index if not exists promo_redemptions_code_idx
  on public.promo_redemptions (promo_code_id, status);
create index if not exists promo_redemptions_user_idx
  on public.promo_redemptions (promo_code_id, user_id);

alter table public.promo_codes enable row level security;
alter table public.promo_redemptions enable row level security;
revoke all on public.promo_codes from anon, authenticated;
revoke all on public.promo_redemptions from anon, authenticated;

alter table public.bookings
  add column if not exists promo_code_id uuid references public.promo_codes (id),
  add column if not exists promo_discount_cents integer not null default 0
    check (promo_discount_cents >= 0);

comment on column public.bookings.promo_discount_cents is
  'Taken off TryKai''s booking fee by a promo code. total_amount and platform_fee are already net of it.';

-- Claims one use of a code for a pending booking, with the code row locked so
-- two guests can't both take the last use. Returns null on success, otherwise
-- the reason (matches PromoUnavailable in _shared/promo.ts).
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
    where promo_code_id = p_promo_id and status <> 'cancelled';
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

create or replace function public.sync_promo_redemption_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.promo_redemptions
    set status = new.status
    where booking_id = new.id and status is distinct from new.status;
  return new;
end;
$$;

drop trigger if exists bookings_sync_promo_redemption on public.bookings;
create trigger bookings_sync_promo_redemption
  after update of status on public.bookings
  for each row
  when (new.promo_code_id is not null and old.status is distinct from new.status)
  execute function public.sync_promo_redemption_status();

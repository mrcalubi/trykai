-- The exact address and directions stop once the session is over
-- (DECISIONS.md, 16 December 2026).
--
-- A guest or companion with a confirmed booking could read the host's address
-- and How to find me for good: listing_address, listing_arrival_instructions
-- (one location, since 00002 / 00046) and listing_location_details (several
-- locations, 00059) checked only that a confirmed booking existed, past or
-- not. The listing page showed the address of a class they took weeks ago.
-- The booking page and the Bookings list already hid it after the session,
-- but only on screen.
--
-- Now a guest or companion gets them only for a confirmed session that hasn't
-- ended (start plus its length), the same window as the host's day-of number
-- (00050). That covers the whole wait from booking, the trip there and the
-- class itself. The host still always sees their own.
--
-- Same signatures, grants and callers. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. One location, or the booked one: listing_address
-- ---------------------------------------------------------------------------

create or replace function public.listing_address(listing_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_address text;
  v_host_id uuid;
begin
  if auth.uid() is null then
    return null;
  end if;

  select l.full_address, l.host_id
  into v_address, v_host_id
  from public.listings l
  where l.id = listing_address.listing_id;

  if not found then
    return null;
  end if;

  if auth.uid() = v_host_id then
    return v_address;
  end if;

  -- The place of their next confirmed session that hasn't ended yet.
  select loc.full_address
  into v_address
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  join public.listing_locations loc on loc.id = s.location_id
  where b.status = 'confirmed'
    and s.listing_id = listing_address.listing_id
    and (b.guest_id = auth.uid() or public.is_booking_companion(b.id, auth.uid()))
    and now() <= s.starts_at
      + make_interval(mins => coalesce(nullif(s.duration_mins, 0), nullif(l.duration_mins, 0), 120))
  order by s.starts_at
  limit 1;

  if found then
    return v_address;
  end if;

  return null;
end;
$$;

revoke all on function public.listing_address(uuid) from public, anon;
grant execute on function public.listing_address(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. How to find me: listing_arrival_instructions
-- ---------------------------------------------------------------------------

create or replace function public.listing_arrival_instructions(listing_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_instructions text;
  v_host_id uuid;
begin
  if auth.uid() is null then
    return null;
  end if;

  select l.arrival_instructions, l.host_id
  into v_instructions, v_host_id
  from public.listings l
  where l.id = listing_arrival_instructions.listing_id;

  if not found then
    return null;
  end if;

  if auth.uid() = v_host_id then
    return v_instructions;
  end if;

  select loc.arrival_instructions
  into v_instructions
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  join public.listing_locations loc on loc.id = s.location_id
  where b.status = 'confirmed'
    and s.listing_id = listing_arrival_instructions.listing_id
    and (b.guest_id = auth.uid() or public.is_booking_companion(b.id, auth.uid()))
    and now() <= s.starts_at
      + make_interval(mins => coalesce(nullif(s.duration_mins, 0), nullif(l.duration_mins, 0), 120))
  order by s.starts_at
  limit 1;

  if found then
    return v_instructions;
  end if;

  return null;
end;
$$;

revoke all on function public.listing_arrival_instructions(uuid) from public, anon;
grant execute on function public.listing_arrival_instructions(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Several locations: listing_location_details
-- ---------------------------------------------------------------------------

-- Every active location of a listing, plus any removed one the caller still
-- has a session at. full_address and arrival_instructions are filled only for
-- the host, or for a guest or companion with a confirmed session at that
-- location that hasn't ended; null otherwise.
create or replace function public.listing_location_details(p_listing_id uuid)
returns table (
  id uuid,
  label text,
  area text,
  "position" smallint,
  is_active boolean,
  full_address text,
  arrival_instructions text
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_host uuid;
  v_listing_mins integer;
begin
  select l.host_id, l.duration_mins
  into v_host, v_listing_mins
  from public.listings l
  where l.id = p_listing_id;

  if not found then
    return;
  end if;

  return query
  select
    loc.id,
    loc.label,
    loc.area,
    loc.position,
    loc.is_active,
    case when a.allowed then loc.full_address end,
    case when a.allowed then loc.arrival_instructions end
  from public.listing_locations loc
  cross join lateral (
    select v_uid is not null and (
      v_uid = v_host
      or exists (
        select 1
        from public.bookings b
        join public.sessions s on s.id = b.session_id
        where s.location_id = loc.id
          and b.status = 'confirmed'
          and (b.guest_id = v_uid or public.is_booking_companion(b.id, v_uid))
          and now() <= s.starts_at
            + make_interval(mins => coalesce(nullif(s.duration_mins, 0), nullif(v_listing_mins, 0), 120))
      )
    ) as allowed
  ) a
  where loc.listing_id = p_listing_id
    and (loc.is_active or a.allowed)
  order by loc.position, loc.created_at, loc.id;
end;
$$;

revoke all on function public.listing_location_details(uuid) from public;
grant execute on function public.listing_location_details(uuid) to anon, authenticated;

-- Date requests (DECISIONS.md, 16 December 2026). Replaces "I'm keen" (00032).
--
-- A signed-in guest suggests 1 to 3 start times for a listing, with a group
-- size and, when the listing has several, the class and the place. The host
-- accepts one of the times or declines. Accepting creates a real session
-- through add_listing_session, open to everyone like any other date, and the
-- guest is told it is open to book. Any other pending request on the same
-- listing that asked for that time (same class and place) is answered by it
-- too. There is no counter-offer: a declined guest can suggest other times.
--
-- One pending request per guest per listing. Sending again replaces it.
-- A pending request expires on its own once every time it asked for is inside
-- the listing's booking cutoff (00046): nothing writes 'expired', the read
-- functions below work it out, so there is no job to run.
--
-- Writes:
--   * The `date-requests` Edge Function inserts and updates the guest's row
--     with the service role, because it also notifies the host, and calls
--     accept_date_request / decline_date_request as the host.
--   * cancel_my_date_request lets a guest withdraw their own pending request.
-- Clients have no table grants. Unlike "I'm keen", the host sees who is
-- asking (display name and group size), the same as a booking.
--
-- listing_keen_counts now counts open date requests as well as old open
-- "I'm keen" rows, so browse keeps its "4 keen" pill. The old table and
-- notify-interested stay until the last keen rows age out (30 days).
--
-- Additive. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------

create table if not exists public.date_requests (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  guest_id uuid not null references public.users (id) on delete cascade,
  options timestamptz[] not null check (cardinality(options) between 1 and 3),
  group_size integer not null default 1 check (group_size between 1 and 10),
  type_id uuid references public.listing_session_types (id) on delete set null,
  location_id uuid references public.listing_locations (id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  accepted_starts_at timestamptz,
  session_id uuid references public.sessions (id) on delete set null,
  responded_at timestamptz,
  host_notified_at timestamptz,
  guest_notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists date_requests_one_pending_key
  on public.date_requests (listing_id, guest_id)
  where status = 'pending';

create index if not exists date_requests_listing_status_idx
  on public.date_requests (listing_id, status);

create index if not exists date_requests_guest_idx
  on public.date_requests (guest_id, updated_at desc);

comment on table public.date_requests is
  'Guest suggests up to 3 start times; the host accepts one (creating a session) or declines (00070).';

alter table public.date_requests enable row level security;
revoke all on table public.date_requests from public, anon, authenticated;
grant all on table public.date_requests to service_role;

-- ---------------------------------------------------------------------------
-- 2. Which of a request's times can still be accepted
-- ---------------------------------------------------------------------------

-- The asked-for times still outside the listing's booking cutoff, soonest
-- first. Empty means the request has expired.
create or replace function public.date_request_open_options(
  p_options timestamptz[],
  p_cutoff_hours integer
)
returns timestamptz[]
language sql
stable
set search_path = public
as $$
  select coalesce(array_agg(o order by o), '{}'::timestamptz[])
  from unnest(p_options) as o
  where o > now() + make_interval(hours => coalesce(p_cutoff_hours, 3));
$$;

revoke all on function public.date_request_open_options(timestamptz[], integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Guest
-- ---------------------------------------------------------------------------

-- The caller's latest request on one listing from the last 30 days, so the
-- listing page can show "Request sent", "Mei said yes" or "Mei can't make
-- those times". A cancelled request is not shown; an answered one only while
-- the date it opened is still to come and not yet booked by them (accepted)
-- or for 14 days (declined).
create or replace function public.my_date_request(p_listing_id uuid)
returns table (
  id uuid,
  options timestamptz[],
  group_size integer,
  type_id uuid,
  location_id uuid,
  status text,
  accepted_starts_at timestamptz,
  session_id uuid,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.id,
    r.options,
    r.group_size,
    r.type_id,
    r.location_id,
    case
      when r.status = 'pending'
        and cardinality(public.date_request_open_options(r.options, l.booking_cutoff_hours)) = 0
        then 'expired'
      else r.status
    end,
    r.accepted_starts_at,
    r.session_id,
    r.updated_at
  from public.date_requests r
  join public.listings l on l.id = r.listing_id
  where r.listing_id = p_listing_id
    and r.guest_id = auth.uid()
    and r.status <> 'cancelled'
    and r.updated_at > now() - interval '30 days'
    and (
      r.status <> 'accepted'
      or (
        r.accepted_starts_at > now()
        -- Once they have booked it, the booking speaks for itself.
        and not exists (
          select 1
          from public.bookings b
          where b.session_id = r.session_id
            and b.guest_id = auth.uid()
            and b.status = 'confirmed'
        )
      )
    )
    and (r.status <> 'declined' or r.responded_at > now() - interval '14 days')
  order by r.updated_at desc
  limit 1;
$$;

revoke all on function public.my_date_request(uuid) from public, anon;
grant execute on function public.my_date_request(uuid) to authenticated;

create or replace function public.cancel_my_date_request(p_listing_id uuid)
returns void
language sql
volatile
security definer
set search_path = public
as $$
  update public.date_requests
  set status = 'cancelled',
      updated_at = now()
  where listing_id = p_listing_id
    and guest_id = auth.uid()
    and status = 'pending';
$$;

revoke all on function public.cancel_my_date_request(uuid) from public, anon;
grant execute on function public.cancel_my_date_request(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Host
-- ---------------------------------------------------------------------------

-- Open requests on the caller's own active listings, oldest first. Only the
-- times that can still be accepted.
create or replace function public.host_date_requests()
returns table (
  id uuid,
  listing_id uuid,
  guest_name text,
  group_size integer,
  type_id uuid,
  location_id uuid,
  options timestamptz[],
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.id,
    r.listing_id,
    coalesce(
      nullif(btrim(u.display_name), ''),
      nullif(split_part(btrim(coalesce(u.full_name, '')), ' ', 1), ''),
      'A guest'
    ),
    r.group_size,
    r.type_id,
    r.location_id,
    public.date_request_open_options(r.options, l.booking_cutoff_hours),
    r.created_at,
    r.updated_at
  from public.date_requests r
  join public.listings l on l.id = r.listing_id
  left join public.users u on u.id = r.guest_id
  where l.host_id = auth.uid()
    and l.is_active
    and r.status = 'pending'
    and cardinality(public.date_request_open_options(r.options, l.booking_cutoff_hours)) > 0
  order by r.created_at;
$$;

revoke all on function public.host_date_requests() from public, anon;
grant execute on function public.host_date_requests() to authenticated;

-- The host says yes to one of the asked-for times. Opens a session there
-- (or points at the one already on at that exact time, class and place) and
-- marks this request, and every other pending request on the listing that
-- asked for the same time, class and place, as accepted. Returns
-- { session_id, starts_at, request_ids } for the Edge Function to notify.
create or replace function public.accept_date_request(
  p_request_id uuid,
  p_starts_at timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_request public.date_requests;
  v_listing public.listings;
  v_location uuid;
  v_session uuid;
  v_created jsonb;
  v_ids uuid[];
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  select * into v_request
  from public.date_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Request not found.';
  end if;

  select * into v_listing
  from public.listings
  where id = v_request.listing_id;

  if not found or v_listing.host_id is distinct from auth.uid() then
    raise exception 'Request not found.';
  end if;

  if not v_listing.is_active then
    raise exception 'This listing is no longer active.';
  end if;

  if v_request.status <> 'pending' then
    raise exception 'This request has already been answered.';
  end if;

  if p_starts_at is null or not (p_starts_at = any (v_request.options)) then
    raise exception 'Pick one of the times they asked for.';
  end if;

  if not (p_starts_at = any (public.date_request_open_options(v_request.options, v_listing.booking_cutoff_hours))) then
    raise exception 'That time is too close to open now.';
  end if;

  -- Guests cannot see or book dates until payouts are on (DECISIONS.md, 28 October).
  if not coalesce((select u.stripe_payouts_enabled from public.users u where u.id = auth.uid()), false) then
    raise exception 'Set up payouts first, so guests can book.';
  end if;

  v_location := coalesce(v_request.location_id, public.listing_primary_location(v_listing.id));

  select s.id into v_session
  from public.sessions s
  where s.listing_id = v_listing.id
    and s.starts_at = p_starts_at
    and s.location_id is not distinct from v_location
    and s.type_id is not distinct from v_request.type_id
    and s.status in ('open', 'full')
  order by s.created_at
  limit 1;

  if v_session is null then
    v_created := public.add_listing_session(
      v_listing.id,
      p_starts_at,
      greatest(coalesce(v_listing.max_guests, 1), 1),
      v_request.type_id,
      v_request.location_id
    );
    v_session := (v_created ->> 'session_id')::uuid;
  end if;

  with answered as (
    update public.date_requests r
    set status = 'accepted',
        accepted_starts_at = p_starts_at,
        session_id = v_session,
        responded_at = now(),
        updated_at = now()
    where r.listing_id = v_listing.id
      and r.status = 'pending'
      and p_starts_at = any (r.options)
      and (
        r.id = v_request.id
        or (
          r.type_id is not distinct from v_request.type_id
          and coalesce(r.location_id, v_location) is not distinct from v_location
        )
      )
    returning r.id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_ids from answered;

  return jsonb_build_object(
    'session_id', v_session,
    'starts_at', p_starts_at,
    'request_ids', to_jsonb(v_ids)
  );
end;
$$;

revoke all on function public.accept_date_request(uuid, timestamptz) from public, anon;
grant execute on function public.accept_date_request(uuid, timestamptz) to authenticated;

create or replace function public.decline_date_request(p_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  update public.date_requests r
  set status = 'declined',
      responded_at = now(),
      updated_at = now()
  from public.listings l
  where r.id = p_request_id
    and l.id = r.listing_id
    and l.host_id = auth.uid()
    and r.status = 'pending'
  returning r.id into v_id;

  if v_id is null then
    raise exception 'This request has already been answered.';
  end if;

  return jsonb_build_object('request_ids', to_jsonb(array[v_id]));
end;
$$;

revoke all on function public.decline_date_request(uuid) from public, anon;
grant execute on function public.decline_date_request(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Browse "4 keen": open date requests plus old open "I'm keen" rows,
--    each guest once. Same rules as 00036 otherwise.
-- ---------------------------------------------------------------------------

create or replace function public.listing_keen_counts(p_listing_ids uuid[])
returns table (listing_id uuid, keen_count integer)
language sql
stable
security definer
set search_path = public
as $$
  select x.listing_id, count(distinct x.guest_id)::integer
  from (
    select i.listing_id, i.guest_id
    from public.listing_interests i
    where i.listing_id = any (p_listing_ids[1:200])
      and i.notified_at is null
      and i.updated_at > now() - interval '30 days'
    union
    select r.listing_id, r.guest_id
    from public.date_requests r
    join public.listings rl on rl.id = r.listing_id
    where r.listing_id = any (p_listing_ids[1:200])
      and r.status = 'pending'
      and cardinality(public.date_request_open_options(r.options, rl.booking_cutoff_hours)) > 0
  ) x
  join public.listings l on l.id = x.listing_id
  where l.is_active
    and l.review_status = 'approved'
    and public.listing_host_in_good_standing(l.id)
  group by x.listing_id;
$$;

revoke all on function public.listing_keen_counts(uuid[]) from public;
grant execute on function public.listing_keen_counts(uuid[]) to anon, authenticated;

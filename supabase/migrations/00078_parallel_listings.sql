-- Some hosts are businesses with a team, so two of their listings can run at
-- the same time (DECISIONS.md, 31 December 2026). First: Bits & Beads and
-- Charms & Links, one account, two brands.
--
-- Shared availability (00033) assumes a host can't be in two places: the first
-- booking hides every overlapping date on their other listings. A host in
-- host_parallel_listings is left out of that rule across listings. Everything
-- else stays: one listing still can't overlap itself (00018), and its places
-- still follow 00059.
--
-- Only the team turns it on, from /admin/listings. A host can see whether it
-- is on for them, and can't change it.
--
-- Replaces the six-argument host_booked_overlap from 00059, the one place the
-- rule lives: confirm_paid_booking, reschedule_booking and the sessions
-- trigger all ask it. Off for everyone until switched on. Additive. Safe to
-- run more than once.

create table if not exists public.host_parallel_listings (
  host_id uuid primary key references public.users (id) on delete cascade,
  enabled_at timestamptz not null default now()
);

comment on table public.host_parallel_listings is
  'Hosts whose listings can run at the same time. Written by set_host_parallel_listings(); a host can read their own row.';

alter table public.host_parallel_listings enable row level security;
revoke all on table public.host_parallel_listings from public, anon, authenticated;
grant select on table public.host_parallel_listings to authenticated;
grant select on table public.host_parallel_listings to service_role;

drop policy if exists "Hosts see their own parallel listings switch" on public.host_parallel_listings;
create policy "Hosts see their own parallel listings switch"
  on public.host_parallel_listings for select to authenticated
  using (host_id = auth.uid());

-- As 00059, plus the last "and not": another listing of a parallel host is
-- never a clash.
create or replace function public.host_booked_overlap(
  p_host_id uuid,
  p_session_id uuid,
  p_starts_at timestamptz,
  p_duration_mins integer,
  p_listing_id uuid,
  p_location_id uuid
)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select s.id
  from public.sessions s
  join public.listings l on l.id = s.listing_id
  where l.host_id = p_host_id
    and s.id is distinct from p_session_id
    and s.status is distinct from 'cancelled'
    and s.starts_at < p_starts_at + make_interval(mins => p_duration_mins)
    and s.starts_at + make_interval(mins => s.duration_mins) > p_starts_at
    and not (
      l.multi_location
      and s.listing_id = p_listing_id
      and s.location_id is distinct from p_location_id
    )
    and not (
      s.listing_id <> p_listing_id
      and exists (select 1 from public.host_parallel_listings h where h.host_id = p_host_id)
    )
    and exists (
      select 1 from public.bookings b
      where b.session_id = s.id and b.status = 'confirmed'
    )
  order by s.starts_at
  limit 1;
$$;

revoke all on function public.host_booked_overlap(uuid, uuid, timestamptz, integer, uuid, uuid)
  from public, anon, authenticated;

-- Turns the switch on or off and puts the host's coming dates right at once.
-- On: dates hidden by a booking on another listing come back. Off: unbooked
-- dates that clash with a booking are hidden again; booked ones stay booked.
-- Returns how many dates changed.
create or replace function public.set_host_parallel_listings(p_host_id uuid, p_on boolean)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before uuid[];
  v_after uuid[];
begin
  if p_on is null then
    raise exception 'on or off?';
  end if;
  if not exists (select 1 from public.users where id = p_host_id) then
    raise exception 'host not found';
  end if;

  -- The same lock confirm_paid_booking takes, so a payment lands wholly before
  -- or wholly after the change.
  perform pg_advisory_xact_lock(hashtextextended('trykai_host:' || p_host_id::text, 0));

  select coalesce(array_agg(s.id), '{}') into v_before
  from public.sessions s join public.listings l on l.id = s.listing_id
  where l.host_id = p_host_id and s.status = 'held' and s.starts_at > now();

  if p_on then
    insert into public.host_parallel_listings (host_id) values (p_host_id) on conflict do nothing;
  else
    delete from public.host_parallel_listings where host_id = p_host_id;
  end if;

  -- Writing status runs the sessions trigger, which decides open or held.
  update public.sessions s
  set status = 'open'
  from public.listings l
  where l.id = s.listing_id
    and l.host_id = p_host_id
    and s.starts_at > now()
    and s.status = case when p_on then 'held' else 'open' end;

  select coalesce(array_agg(s.id), '{}') into v_after
  from public.sessions s join public.listings l on l.id = s.listing_id
  where l.host_id = p_host_id and s.status = 'held' and s.starts_at > now();

  return abs(cardinality(v_before) - cardinality(v_after));
end;
$$;

revoke all on function public.set_host_parallel_listings(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_host_parallel_listings(uuid, boolean) to service_role;

-- Dates that add themselves, for hosts who run the same times every day
-- (DECISIONS.md, 31 December 2026). First: Bits & Beads and Charms & Links.
--
-- The team sets days, start times and closed days for a host at
-- /admin/listings. Each night fill_auto_dates() adds the newest days, so there
-- are always 80 days open (the furthest a guest can book by PayNow).
--
-- It only ever moves forward. filled_through is the last day looked at for a
-- listing, and that day and everything before it is never looked at again:
--   * turning it on starts after the listing's last date, so dates the host
--     added, and the days they left out, stay exactly as they are
--   * a date the host removes stays removed
-- A new date that would clash with one already there is skipped, never moved.
--
-- Only hosts in host_parallel_listings (00078), and only listings with one
-- place and no classes: a date there would need a place or class picked.
--
-- Additive. Safe to run more than once.

create table if not exists public.listing_auto_dates (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  is_on boolean not null default true,
  weekdays smallint[] not null,               -- 1 Monday to 7 Sunday
  start_times time[] not null,                -- Singapore time
  closed_dates date[] not null default '{}',
  filled_through date not null,               -- Singapore date
  updated_at timestamptz not null default now(),
  check (cardinality(weekdays) between 1 and 7 and weekdays <@ '{1,2,3,4,5,6,7}'::smallint[]),
  check (cardinality(start_times) between 1 and 8),
  check (cardinality(closed_dates) <= 100)
);

comment on table public.listing_auto_dates is
  'Days and times a listing''s dates add themselves. Written by set_host_auto_dates() and fill_auto_dates(); a host can read their own.';

alter table public.listing_auto_dates enable row level security;
revoke all on table public.listing_auto_dates from public, anon, authenticated;
grant select on table public.listing_auto_dates to authenticated;
grant select on table public.listing_auto_dates to service_role;

drop policy if exists "Hosts see their own automatic dates" on public.listing_auto_dates;
create policy "Hosts see their own automatic dates"
  on public.listing_auto_dates for select to authenticated
  using (exists (select 1 from public.listings l where l.id = listing_id and l.host_id = auth.uid()));

-- The last Singapore day a listing has a date on, or null. Cancelled ones count,
-- so a day the host called off is never opened again.
create or replace function public.listing_last_date(p_listing_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select max((starts_at at time zone 'Asia/Singapore')::date)
  from public.sessions
  where listing_id = p_listing_id;
$$;

revoke all on function public.listing_last_date(uuid) from public, anon, authenticated;

-- Adds the days that have come into view. All listings, or one. Returns how
-- many dates it added. One listing failing never stops the others.
create or replace function public.fill_auto_dates(p_listing_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Singapore')::date;
  v_last date := v_today + 80;
  v_row record;
  v_day date;
  v_time time;
  v_added integer := 0;
  v_here integer;
begin
  for v_row in
    select a.*, l.duration_mins, l.max_guests
    from public.listing_auto_dates a
    join public.listings l on l.id = a.listing_id
    join public.users u on u.id = l.host_id
    where a.is_on
      and (p_listing_id is null or a.listing_id = p_listing_id)
      and a.filled_through < v_last
      and l.is_active
      and l.review_status = 'approved'
      and l.duration_mins >= 1
      and l.max_guests >= 1
      and not coalesce(u.is_suspended, false)
      and exists (select 1 from public.host_parallel_listings h where h.host_id = l.host_id)
    order by a.listing_id
    for update of a
  loop
    v_here := 0;
    begin
      v_day := greatest(v_row.filled_through + 1, v_today + 1);
      while v_day <= v_last loop
        if extract(isodow from v_day)::smallint = any (v_row.weekdays)
          and not (v_day = any (v_row.closed_dates)) then
          foreach v_time in array v_row.start_times loop
            -- Anything already on at that time, or overlapping it, stays as it is.
            if not exists (
              select 1 from public.sessions s
              where s.listing_id = v_row.listing_id
                and s.status is distinct from 'cancelled'
                and s.starts_at < ((v_day + v_time) at time zone 'Asia/Singapore')
                  + make_interval(mins => v_row.duration_mins)
                and s.starts_at + make_interval(mins => coalesce(s.duration_mins, v_row.duration_mins))
                  > ((v_day + v_time) at time zone 'Asia/Singapore')
            ) then
              insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
              values (
                v_row.listing_id,
                (v_day + v_time) at time zone 'Asia/Singapore',
                v_row.duration_mins, v_row.max_guests, v_row.max_guests, 'open'
              );
              v_here := v_here + 1;
            end if;
          end loop;
        end if;
        v_day := v_day + 1;
      end loop;
      update public.listing_auto_dates set filled_through = v_last where listing_id = v_row.listing_id;
      v_added := v_added + v_here;
    exception when others then
      -- Nothing for this listing is kept, so the next night tries it again.
      raise warning 'auto dates failed for listing %: %', v_row.listing_id, sqlerrm;
    end;
  end loop;
  return v_added;
end;
$$;

revoke all on function public.fill_auto_dates(uuid) from public, anon, authenticated;
grant execute on function public.fill_auto_dates(uuid) to service_role;

-- Sets the same days and times on every live listing of a host, and adds the
-- dates at once. Off keeps the dates already there. Returns how many it added.
create or replace function public.set_host_auto_dates(
  p_host_id uuid,
  p_on boolean,
  p_weekdays smallint[],
  p_start_times time[],
  p_closed_dates date[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Singapore')::date;
  v_weekdays smallint[];
  v_times time[];
  v_closed date[];
  v_listing record;
  v_gap integer;
  v_added integer := 0;
  v_listings integer := 0;
begin
  if not p_on then
    update public.listing_auto_dates a
    set is_on = false, updated_at = now()
    from public.listings l
    where l.id = a.listing_id and l.host_id = p_host_id;
    return 0;
  end if;

  if not exists (select 1 from public.host_parallel_listings where host_id = p_host_id) then
    raise exception 'Turn on "Listings at the same time" for this host first.';
  end if;

  select array_agg(distinct d order by d) into v_weekdays from unnest(p_weekdays) d where d between 1 and 7;
  select array_agg(distinct t order by t) into v_times from unnest(p_start_times) t where t is not null;
  select coalesce(array_agg(distinct d order by d), '{}') into v_closed
  from unnest(p_closed_dates) d where d > v_today;
  if v_weekdays is null then raise exception 'Pick at least one day.'; end if;
  if v_times is null then raise exception 'Add at least one start time.'; end if;

  -- The smallest gap between two starts, in minutes. Null with one start.
  select min(extract(epoch from (t - prev)) / 60)::integer into v_gap
  from (select t, lag(t) over (order by t) as prev from unnest(v_times) t) gaps
  where prev is not null;

  for v_listing in
    select l.id, l.title, l.duration_mins
    from public.listings l
    where l.host_id = p_host_id and l.is_active and l.review_status = 'approved'
    order by l.created_at
    for update
  loop
    if v_listing.duration_mins is null or v_listing.duration_mins < 1 then
      raise exception '% needs a length first.', v_listing.title;
    end if;
    if v_gap < v_listing.duration_mins then
      raise exception 'Those times overlap: % runs % minutes.', v_listing.title, v_listing.duration_mins;
    end if;
    if extract(epoch from v_times[cardinality(v_times)]) / 60 + v_listing.duration_mins > 1440 then
      raise exception '% would run past midnight.', v_listing.title;
    end if;
    if (select count(*) from public.listing_locations loc where loc.listing_id = v_listing.id and loc.is_active) > 1 then
      raise exception '% has several places. Automatic dates only work with one.', v_listing.title;
    end if;
    if exists (select 1 from public.listing_session_types st where st.listing_id = v_listing.id and st.is_active) then
      raise exception '% has classes. Automatic dates don''t work with those yet.', v_listing.title;
    end if;

    -- Never earlier than the last date already there, or than last time.
    insert into public.listing_auto_dates as a
      (listing_id, is_on, weekdays, start_times, closed_dates, filled_through)
    values (
      v_listing.id, true, v_weekdays, v_times, v_closed,
      greatest(v_today, public.listing_last_date(v_listing.id))
    )
    on conflict (listing_id) do update
      set is_on = true,
          weekdays = excluded.weekdays,
          start_times = excluded.start_times,
          closed_dates = excluded.closed_dates,
          filled_through = greatest(a.filled_through, excluded.filled_through),
          updated_at = now();
    v_listings := v_listings + 1;
    v_added := v_added + public.fill_auto_dates(v_listing.id);
    -- fill_auto_dates() only warns when a listing fails, so check it got there.
    if (select a.filled_through from public.listing_auto_dates a where a.listing_id = v_listing.id) < v_today + 80 then
      raise exception 'Couldn''t add dates to %. Nothing was changed.', v_listing.title;
    end if;
  end loop;

  if v_listings = 0 then raise exception 'This host has no live listing.'; end if;
  return v_added;
end;
$$;

revoke all on function public.set_host_auto_dates(uuid, boolean, smallint[], time[], date[]) from public, anon, authenticated;
grant execute on function public.set_host_auto_dates(uuid, boolean, smallint[], time[], date[]) to service_role;

-- What /admin/listings shows: each live listing of a switched-on host, its
-- last date, its settings if it has any, and the times it runs now (to start
-- the form from).
create or replace function public.admin_auto_dates()
returns table (
  host_id uuid,
  listing_id uuid,
  title text,
  last_date date,
  is_on boolean,
  weekdays smallint[],
  start_times text[],
  closed_dates date[],
  filled_through date,
  current_times text[]
)
language sql
stable
security definer
set search_path = public
as $$
  select l.host_id, l.id, l.title, public.listing_last_date(l.id),
    coalesce(a.is_on, false), a.weekdays,
    (select array_agg(to_char(t, 'HH24:MI') order by t) from unnest(a.start_times) t),
    a.closed_dates, a.filled_through,
    (select array_agg(distinct to_char(s.starts_at at time zone 'Asia/Singapore', 'HH24:MI'))
     from public.sessions s
     where s.listing_id = l.id and s.starts_at > now() and s.status is distinct from 'cancelled')
  from public.listings l
  join public.host_parallel_listings h on h.host_id = l.host_id
  left join public.listing_auto_dates a on a.listing_id = l.id
  where l.is_active and l.review_status = 'approved'
  order by l.host_id, l.created_at;
$$;

revoke all on function public.admin_auto_dates() from public, anon, authenticated;
grant execute on function public.admin_auto_dates() to service_role;

-- 12:05am in Singapore, every night. Plain SQL, no Edge Function or secret.
do $$
begin
  perform cron.unschedule('fill-auto-dates-nightly');
exception
  when others then
    null;
end $$;

do $$
begin
  perform cron.schedule('fill-auto-dates-nightly', '5 16 * * *', $job$select public.fill_auto_dates()$job$);
exception
  when others then
    raise notice 'pg_cron not available; fill-auto-dates-nightly not scheduled: %', sqlerrm;
end $$;

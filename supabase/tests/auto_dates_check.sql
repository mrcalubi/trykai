-- Dates that add themselves (00079). Run in the SQL Editor of a throwaway or
-- staging database after 00079, never production.
--
-- begin … rollback so nothing is kept. "ROLLBACK" with no error means every
-- check passed; a failed check raises an exception naming it.

begin;

do $$
declare
  v_host uuid := gen_random_uuid();
  v_today date := (now() at time zone 'Asia/Singapore')::date;
  v_a uuid;
  v_b uuid;
  v_before jsonb;
  v_after jsonb;
  v_n integer;
  v_days integer;
  v_date date;
begin
  insert into public.users (id, email, full_name, display_name) values (v_host, 'team@example.test', 'Team', 'Team');
  insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active, review_status)
  values (v_host, 'Beads', 1800, 8, 120, true, 'approved') returning id into v_a;
  insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active, review_status)
  values (v_host, 'Charms', 3600, 8, 120, true, 'approved') returning id into v_b;
  -- The trigger may send a new listing to review; these are live.
  update public.listings set review_status = 'approved' where id in (v_a, v_b);

  -- By hand: Beads on days 1 to 10, leaving out days 3 and 7. Charms on day 2.
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  select v_a, (v_today + d + t) at time zone 'Asia/Singapore', 120, 8, 8
  from generate_series(1, 10) d, unnest('{13:30,15:30,17:30}'::time[]) t where d not in (3, 7);
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_b, (v_today + 2 + time '13:30') at time zone 'Asia/Singapore', 120, 8, 8);
  select jsonb_agg(to_jsonb(s) order by s.id) into v_before from public.sessions s where s.listing_id in (v_a, v_b);

  -- 1. Only for hosts the team has switched on.
  begin
    perform public.set_host_auto_dates(v_host, true, '{1,2,3,4,5,6,7}', '{13:30,15:30,17:30}', '{}');
    raise exception '1 worked without the switch';
  exception when raise_exception then
    if sqlerrm not like 'Turn on%' then raise; end if;
  end;
  perform public.set_host_parallel_listings(v_host, true);

  -- 2. Times that overlap are refused.
  begin
    perform public.set_host_auto_dates(v_host, true, '{1}', '{13:30,14:30}', '{}');
    raise exception '2 overlapping times';
  exception when raise_exception then
    if sqlerrm not like 'Those times overlap%' then raise; end if;
  end;

  -- 3. On, every day, one closed day: Beads from day 11, Charms from day 3, to day 80.
  v_date := v_today + 30;
  v_n := public.set_host_auto_dates(v_host, true, '{7,1,2,3,4,5,6}', '{17:30,13:30,15:30}', array[v_date]);
  if v_n <> (70 - 1) * 3 + (78 - 1) * 3 then raise exception '3 added %', v_n; end if;

  -- 4. Nothing by hand was touched, and the days left out are still empty.
  select jsonb_agg(to_jsonb(s) order by s.id) into v_after from public.sessions s
  where s.listing_id in (v_a, v_b) and s.id::text in (select x ->> 'id' from jsonb_array_elements(v_before) x);
  if v_after is distinct from v_before then raise exception '4 a hand-added date changed'; end if;
  select count(*) into v_n from public.sessions s
  where s.listing_id = v_a and (s.starts_at at time zone 'Asia/Singapore')::date in (v_today + 3, v_today + 7, v_date);
  if v_n <> 0 then raise exception '4 a left-out or closed day was filled: %', v_n; end if;

  -- 5. Right times, length and spots, and never past day 80.
  select count(*) into v_n from public.sessions s
  where s.listing_id = v_a and (s.starts_at at time zone 'Asia/Singapore')::date = v_today + 11
    and to_char(s.starts_at at time zone 'Asia/Singapore', 'HH24:MI') in ('13:30', '15:30', '17:30')
    and s.duration_mins = 120 and s.spots_total = 8 and s.spots_remaining = 8 and s.status = 'open';
  if v_n <> 3 then raise exception '5 day 11 has %', v_n; end if;
  if public.listing_last_date(v_a) <> v_today + 80 then raise exception '5 last date %', public.listing_last_date(v_a); end if;

  -- 6. Running again adds nothing, and a removed date stays removed.
  delete from public.sessions s where s.listing_id = v_a and (s.starts_at at time zone 'Asia/Singapore')::date = v_today + 20;
  if public.fill_auto_dates() <> 0 then raise exception '6 added again'; end if;
  v_n := public.set_host_auto_dates(v_host, true, '{1,2,3,4,5,6,7}', '{13:30,15:30,17:30}', '{}');
  if v_n <> 0 then raise exception '6 saving again added %', v_n; end if;
  select count(*) into v_n from public.sessions s
  where s.listing_id = v_a and (s.starts_at at time zone 'Asia/Singapore')::date = v_today + 20;
  if v_n <> 0 then raise exception '6 removed date came back'; end if;

  -- 7. A new day comes into view: one day, three dates each. Stand in for
  --    tomorrow by winding the marker back a day and clearing that day.
  delete from public.sessions s where s.listing_id in (v_a, v_b) and (s.starts_at at time zone 'Asia/Singapore')::date = v_today + 80;
  update public.listing_auto_dates set filled_through = v_today + 79 where listing_id in (v_a, v_b);
  -- The host already added one of them by hand, half an hour off.
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_a, (v_today + 80 + time '14:00') at time zone 'Asia/Singapore', 120, 8, 8);
  -- 14:00 to 16:00 overlaps both 13:30 and 15:30, so Beads gets only 17:30.
  v_n := public.fill_auto_dates();
  if v_n <> 1 + 3 then raise exception '7 next day added %', v_n; end if;

  -- 8. Only some weekdays.
  delete from public.sessions s where s.listing_id = v_b;
  delete from public.listing_auto_dates where listing_id = v_b;
  update public.listings set is_active = false where id = v_a;
  perform public.set_host_auto_dates(v_host, true, '{1,2,3,4,5,6}', '{13:30}', '{}');
  select count(*), count(*) filter (where extract(isodow from s.starts_at at time zone 'Asia/Singapore') = 7)
  into v_days, v_n from public.sessions s where s.listing_id = v_b;
  if v_n <> 0 or v_days not between 68 and 69 then raise exception '8 Mon to Sat: % dates, % Sundays', v_days, v_n; end if;

  -- 9. Off stops new dates and keeps the ones there.
  perform public.set_host_auto_dates(v_host, false, null, null, null);
  update public.listing_auto_dates set filled_through = v_today + 70 where listing_id = v_b;
  if public.fill_auto_dates() <> 0 then raise exception '9 added while off'; end if;
  select count(*) into v_n from public.sessions s where s.listing_id = v_b;
  if v_n <> v_days then raise exception '9 dates changed'; end if;

  -- 9b. One listing failing (a second place added since) leaves the other alone,
  --     and is tried again the next night.
  update public.listings set is_active = true where id = v_a;
  delete from public.sessions s where s.listing_id in (v_a, v_b);
  update public.listing_auto_dates set is_on = true, filled_through = v_today + 79, weekdays = '{1,2,3,4,5,6,7}'
  where listing_id in (v_a, v_b);
  update public.listings set multi_location = true where id = v_a;
  insert into public.listing_locations (listing_id, label, position)
  values (v_a, 'One', 1), (v_a, 'Two', 2);
  v_n := public.fill_auto_dates();
  if v_n <> 1 then raise exception '9b the other listing got %', v_n; end if;
  select filled_through into v_date from public.listing_auto_dates where listing_id = v_a;
  if v_date <> v_today + 79 then raise exception '9b the failed one moved on to %', v_date; end if;

  -- 10. A host reads their own settings and can't change them or fill.
  perform set_config('request.jwt.claims', json_build_object('sub', v_host, 'role', 'authenticated')::text, true),
          set_config('request.jwt.claim.sub', v_host::text, true);
  set local role authenticated;
  select count(*) into v_n from public.listing_auto_dates;
  if v_n <> 2 then raise exception '10 host reads own: %', v_n; end if;
  begin
    update public.listing_auto_dates set is_on = true;
    raise exception '10 host changed it';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.fill_auto_dates();
    raise exception '10 host filled';
  exception when insufficient_privilege then null;
  end;
  reset role;
end;
$$;

rollback;

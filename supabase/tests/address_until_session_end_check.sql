-- Address until the session ends check. Run in the SQL Editor after 00069.
--
-- begin … rollback so nothing is kept. "ROLLBACK" with no error means every
-- check passed.

begin;

create function pg_temp.act_as(p_sub uuid, p_role text) returns void language sql as $$
  select set_config('request.jwt.claims',
           coalesce(json_build_object('sub', p_sub, 'role', p_role)::text, ''), true),
         set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true),
         set_config('request.jwt.claim.role', coalesce(p_role, ''), true);
$$;

do $$
declare
  v_host uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid();
  v_friend uuid := gen_random_uuid();
  v_late uuid := gen_random_uuid();
  v_one uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  l_jurong uuid;
  l_tampines uuid;
  s_past uuid;
  s_live uuid;
  s_next uuid;
  s_team_past uuid;
  s_team_next uuid;
  b_past uuid;
begin
  insert into public.users (id, full_name, email, display_name, is_host) values
    (v_host, 'Host A', 'au-host-' || v_host || '@trykai.test', 'Host A', true),
    (v_guest, 'Guest A', 'au-guest-' || v_guest || '@trykai.test', 'Guest A', false),
    (v_friend, 'Friend A', 'au-friend-' || v_friend || '@trykai.test', 'Friend A', false),
    (v_late, 'Late A', 'au-late-' || v_late || '@trykai.test', 'Late A', false);

  -- ---- One location. ----
  insert into public.listings (
    id, host_id, title, description, category, price_per_person, max_guests, duration_mins,
    area, full_address, arrival_instructions, review_status, is_active
  ) values (
    v_one, v_host, 'One place check', 'Used only inside this rollback.', 'Arts', 2500, 4, 60,
    'Bishan', 'Blk 1 Bishan Street', 'Lift B', 'approved', true
  );

  -- Ended two hours ago; started 30 minutes ago and still on; five days away.
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
  values (v_one, date_trunc('minute', now()) - interval '3 hours', 60, 4, 4, 'open')
  returning id into s_past;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
  values (v_one, date_trunc('minute', now()) - interval '30 minutes', 60, 4, 4, 'open')
  returning id into s_live;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
  values (v_one, date_trunc('hour', now()) + interval '5 days', 60, 4, 4, 'open')
  returning id into s_next;

  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s_past, v_guest, 2, 5600, 600, 'confirmed')
  returning id into b_past;
  insert into public.booking_guests (booking_id, user_id) values (b_past, v_friend);

  -- A guest whose only session is over sees neither address nor directions.
  perform pg_temp.act_as(v_guest, 'authenticated');
  if public.listing_address(v_one) is not null then
    raise exception 'a guest whose session has ended should not get the address';
  end if;
  if public.listing_arrival_instructions(v_one) is not null then
    raise exception 'a guest whose session has ended should not get the directions';
  end if;
  if exists (select 1 from public.listing_location_details(v_one) d where d.full_address is not null) then
    raise exception 'listing_location_details should hide the address once the session has ended';
  end if;

  -- Nor does a friend who joined that booking.
  perform pg_temp.act_as(v_friend, 'authenticated');
  if public.listing_address(v_one) is not null then
    raise exception 'a friend whose session has ended should not get the address';
  end if;

  -- The host always sees their own.
  perform pg_temp.act_as(v_host, 'authenticated');
  if public.listing_address(v_one) is distinct from 'Blk 1 Bishan Street' then
    raise exception 'the host should always see the address';
  end if;

  -- A session under way still shows it.
  perform pg_temp.act_as(null, null);
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s_live, v_late, 1, 2800, 300, 'confirmed');
  perform pg_temp.act_as(v_late, 'authenticated');
  if public.listing_address(v_one) is distinct from 'Blk 1 Bishan Street' then
    raise exception 'a guest should see the address while their session is on';
  end if;
  if public.listing_arrival_instructions(v_one) is distinct from 'Lift B' then
    raise exception 'a guest should see the directions while their session is on';
  end if;

  -- Booking again brings it back.
  perform pg_temp.act_as(null, null);
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s_next, v_guest, 1, 2800, 300, 'confirmed');
  perform pg_temp.act_as(v_guest, 'authenticated');
  if public.listing_address(v_one) is distinct from 'Blk 1 Bishan Street' then
    raise exception 'a guest with a session to come should see the address';
  end if;

  -- ---- Several locations: only the place with a session still to come. ----
  perform pg_temp.act_as(null, null);
  insert into public.listings (
    id, host_id, title, description, category, price_per_person, max_guests, duration_mins,
    area, full_address, review_status, is_active, multi_location
  ) values (
    v_team, v_host, 'Team check', 'Used only inside this rollback.', 'Arts', 2500, 4, 60,
    'Tampines', 'Blk 2 Tampines Street', 'approved', true, true
  );
  select loc.id into l_tampines from public.listing_locations loc where loc.listing_id = v_team;
  insert into public.listing_locations (listing_id, label, area, full_address, position)
  values (v_team, 'Jurong studio', 'Jurong East', 'Blk 3 Jurong Street', 1)
  returning id into l_jurong;

  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status, location_id)
  values (v_team, date_trunc('minute', now()) - interval '1 day', 60, 4, 4, 'open', l_jurong)
  returning id into s_team_past;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status, location_id)
  values (v_team, date_trunc('hour', now()) + interval '6 days', 60, 4, 4, 'open', l_tampines)
  returning id into s_team_next;
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s_team_past, v_guest, 1, 2800, 300, 'confirmed');

  perform pg_temp.act_as(v_guest, 'authenticated');
  if exists (select 1 from public.listing_location_details(v_team) d where d.full_address is not null) then
    raise exception 'no location address once every session there has ended';
  end if;
  if public.listing_address(v_team) is not null then
    raise exception 'listing_address should be null once every session has ended';
  end if;

  perform pg_temp.act_as(null, null);
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s_team_next, v_guest, 1, 2800, 300, 'confirmed');
  perform pg_temp.act_as(v_guest, 'authenticated');
  if (select d.full_address from public.listing_location_details(v_team) d where d.id = l_tampines)
     is distinct from 'Blk 2 Tampines Street' then
    raise exception 'the place with a session to come should show its address';
  end if;
  if (select d.full_address from public.listing_location_details(v_team) d where d.id = l_jurong) is not null then
    raise exception 'the place whose session has ended should not show its address';
  end if;
  if public.listing_address(v_team) is distinct from 'Blk 2 Tampines Street' then
    raise exception 'listing_address should give the place still to come';
  end if;

  perform pg_temp.act_as(v_host, 'authenticated');
  if (select count(*) from public.listing_location_details(v_team) d where d.full_address is not null) <> 2 then
    raise exception 'the host should see every location address';
  end if;

  raise notice 'address until session end check passed';
end $$;

rollback;

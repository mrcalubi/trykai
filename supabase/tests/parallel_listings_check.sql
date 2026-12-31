-- Listings that can run at the same time (00078). Run in the SQL Editor of a
-- throwaway or staging database after 00078, never production.
--
-- begin … rollback so nothing is kept. "ROLLBACK" with no error means every
-- check passed; a failed check raises an exception naming it.

begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true),
       set_config('request.jwt.claim.role', 'service_role', true);

create function pg_temp.st(p uuid) returns text language sql as $$ select status from public.sessions where id = p $$;

do $$
declare
  v_team uuid := gen_random_uuid();
  v_solo uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid();
  v_t timestamptz := date_trunc('hour', now()) + interval '5 days';
  l uuid[] := '{}';
  s uuid[] := '{}';
  v_id uuid;
  v_b1 uuid;
  v_b2 uuid;
  v_b3 uuid;
  v_n integer;
begin
  insert into public.users (id, email, full_name, display_name) values
    (v_team, 'team@example.test', 'Team', 'Team'), (v_solo, 'solo@example.test', 'Solo', 'Solo'),
    (v_guest, 'guest@example.test', 'Guest', 'Guest');
  -- Listings and sessions 1 and 2 are the team's, 3 and 4 the solo host's, all at the same time.
  for i in 1..4 loop
    insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active)
    values (case when i < 3 then v_team else v_solo end, 'L' || i, 4500, 6, 90, true) returning id into v_id;
    l := l || v_id;
    insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
    values (v_id, v_t, 90, 6, 6) returning id into v_id;
    s := s || v_id;
  end loop;

  -- 1. Off: the first booking hides the other listing's date.
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s[1], v_guest, 1, 4500, 450, 'pending') returning id into v_b1;
  perform public.confirm_paid_booking(v_b1, 'ch_1', 450, 4050);
  if pg_temp.st(s[2]) <> 'held' then raise exception '1 off: hidden, got %', pg_temp.st(s[2]); end if;

  -- 2. On: it comes back, and can be booked at the same time.
  v_n := public.set_host_parallel_listings(v_team, true);
  if v_n <> 1 or pg_temp.st(s[2]) <> 'open' then raise exception '2 comes back: % %', v_n, pg_temp.st(s[2]); end if;
  if public.set_host_parallel_listings(v_team, true) <> 0 then raise exception '2 again changes nothing'; end if;
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s[2], v_guest, 1, 4500, 450, 'pending') returning id into v_b2;
  perform public.confirm_paid_booking(v_b2, 'ch_2', 450, 4050);
  if pg_temp.st(s[1]) <> 'open' or pg_temp.st(s[2]) <> 'open' then raise exception '2 both stay open'; end if;

  -- 3. On: a new date over a booked one opens; the same listing still can't overlap itself.
  insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active)
  values (v_team, 'L5', 4500, 6, 60, true) returning id into v_id;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_id, v_t + interval '30 min', 60, 6, 6) returning id into v_id;
  if pg_temp.st(v_id) <> 'open' then raise exception '3 new date open, got %', pg_temp.st(v_id); end if;
  begin
    insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
    values (l[1], v_t + interval '30 min', 90, 6, 6);
    raise exception '3 same listing overlapped';
  exception when raise_exception then
    if sqlerrm not like 'That time overlaps%' then raise; end if;
  end;

  -- 4. Everyone else is unchanged.
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (s[3], v_guest, 1, 4500, 450, 'pending') returning id into v_b3;
  perform public.confirm_paid_booking(v_b3, 'ch_3', 450, 4050);
  if pg_temp.st(s[4]) <> 'held' then raise exception '4 solo host still held'; end if;

  -- 5. Off again: the unbooked date hides, both booked ones stay.
  v_n := public.set_host_parallel_listings(v_team, false);
  if v_n <> 1 or pg_temp.st(v_id) <> 'held' then raise exception '5 hides again: % %', v_n, pg_temp.st(v_id); end if;
  if pg_temp.st(s[1]) = 'held' or pg_temp.st(s[2]) = 'held' then raise exception '5 booked dates stay'; end if;
  select count(*) into v_n from public.bookings where id in (v_b1, v_b2) and status = 'confirmed';
  if v_n <> 2 then raise exception '5 bookings stay'; end if;

  -- 6. A host sees only their own switch, and can't change it.
  perform public.set_host_parallel_listings(v_team, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_solo, 'role', 'authenticated')::text, true),
          set_config('request.jwt.claim.sub', v_solo::text, true);
  set local role authenticated;
  select count(*) into v_n from public.host_parallel_listings;
  if v_n <> 0 then raise exception '6 sees another host'; end if;
  begin
    insert into public.host_parallel_listings (host_id) values (v_solo);
    raise exception '6 host switched it on';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.set_host_parallel_listings(v_solo, true);
    raise exception '6 host called the switch';
  exception when insufficient_privilege then null;
  end;
  reset role;
end;
$$;

rollback;

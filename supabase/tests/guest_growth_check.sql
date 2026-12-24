-- Check 00074 (guest tags and growth labels). Paste into the SQL Editor on
-- STAGING; it undoes itself. "ROLLBACK" with no error means every check passed.
begin;

do $$
declare
  v_host uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid();
  v_pal uuid := gen_random_uuid();
  v_listing uuid := gen_random_uuid();
  v_session uuid := gen_random_uuid();
  v_booking uuid := gen_random_uuid();
  v_label text;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_host, v_host || '@check.test', '{"full_name":"Host"}'),
    (v_guest, v_guest || '@check.test', '{"full_name":"Guest"}'),
    (v_pal, v_pal || '@check.test', '{"full_name":"Pal"}');
  insert into public.users (id, email, full_name, display_name) values
    (v_host, v_host || '@check.test', 'Host', 'Host'), (v_guest, v_guest || '@check.test', 'Guest', 'Guest'),
    (v_pal, v_pal || '@check.test', 'Pal', 'Pal')
  on conflict (id) do nothing;
  insert into public.listings (id, host_id, title, description, category, price_per_person, duration_mins, max_guests)
    values (v_listing, v_host, 'Check', 'Check', 'Arts', 2000, 60, 4);
  insert into public.sessions (id, listing_id, starts_at, duration_mins, spots_total, spots_remaining)
    values (v_session, v_listing, now() + interval '5 days', 60, 4, 4);
  insert into public.bookings (id, session_id, guest_id, status, guests_count, total_amount, platform_fee, utm_source, utm_medium)
    values (v_booking, v_session, v_guest, 'confirmed', 2, 4500, 500, 'ig', 'social');
  insert into public.booking_guests (booking_id, user_id) values (v_booking, v_pal);

  -- Arrived from Instagram, nobody has tagged them.
  select label into v_label from public.booking_growth_labels where booking_id = v_booking and role = 'booker';
  assert v_label = 'likely_organic', 'Instagram link: ' || coalesce(v_label, 'null');

  -- An admin does not know them: organic, and so is the friend they brought.
  insert into public.guest_growth (user_id, relation) values (v_guest, 'stranger');
  select label into v_label from public.booking_growth_labels where booking_id = v_booking and role = 'booker';
  assert v_label = 'organic', 'stranger: ' || coalesce(v_label, 'null');
  select label into v_label from public.booking_growth_labels where booking_id = v_booking and role = 'friend';
  assert v_label = 'organic_friend', 'friend: ' || coalesce(v_label, 'null');

  -- The question, asked as the guest. The answer beats the link.
  perform set_config('request.jwt.claims', json_build_object('sub', v_guest, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_guest::text, true);
  assert public.should_ask_heard_about(), 'should ask before answering';
  perform public.answer_heard_about(v_booking, 'friend');
  assert not public.should_ask_heard_about(), 'should not ask again';
  perform public.answer_heard_about(v_booking, 'tiktok');
  assert (select heard_from from public.guest_growth where user_id = v_guest) = 'friend', 'first answer stands';
  select label into v_label from public.booking_growth_labels where booking_id = v_booking and role = 'booker';
  assert v_label = 'word_of_mouth', 'answer beats link: ' || coalesce(v_label, 'null');

  -- Only the booker may answer, with a listed answer.
  begin
    perform public.answer_heard_about(v_booking, 'a poster');
    raise exception 'accepted a made-up answer';
  exception when others then
    assert sqlerrm = 'invalid_answer', sqlerrm;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pal, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_pal::text, true);
  assert not public.should_ask_heard_about(), 'a friend on the booking is not asked';
  begin
    perform public.answer_heard_about(v_booking, 'friend');
    raise exception 'let a friend answer';
  exception when others then
    assert sqlerrm = 'not_allowed', sqlerrm;
  end;

  -- Someone who was a host when they booked is known; becoming one later changes nothing.
  delete from public.guest_growth where user_id = v_guest;
  insert into public.listings (host_id, title, description, category, price_per_person, duration_mins, max_guests, created_at)
    values (v_guest, 'Later', 'Later', 'Arts', 2000, 60, 4, now() + interval '1 day');
  select label into v_label from public.booking_growth_labels where booking_id = v_booking and role = 'booker';
  assert v_label = 'likely_organic', 'host later: ' || coalesce(v_label, 'null');
  update public.listings set created_at = now() - interval '1 day' where host_id = v_guest;
  select label into v_label from public.booking_growth_labels where booking_id = v_booking and role = 'booker';
  assert v_label = 'known', 'host already: ' || coalesce(v_label, 'null');

  -- Clients see none of it.
  assert not has_table_privilege('authenticated', 'public.guest_growth', 'select'), 'guest_growth readable';
  assert not has_table_privilege('authenticated', 'public.booking_growth_labels', 'select'), 'labels readable';
  assert not has_table_privilege('anon', 'public.booking_growth_labels', 'select'), 'labels readable by anon';
end
$$;

rollback;

-- Questions join the booking conversation, and close after 30 quiet days
-- (00073). Run in the SQL Editor of a throwaway or staging database after
-- 00073, never production.
--
-- begin … rollback so nothing is kept. "ROLLBACK" with no error means every
-- check passed; a failed check raises an exception naming it.

begin;

do $$
declare
  v_host uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid();
  v_friend uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_admin uuid := gen_random_uuid();
  v_busy uuid := gen_random_uuid();
  v_listing uuid;
  v_listing2 uuid;
  v_s1 uuid;
  v_s2 uuid;
  v_b1 uuid;
  v_b2 uuid;
  v_q uuid;
  v_qf uuid;
  v_q2 uuid;
  v_opened timestamptz;
  v_res jsonb;
  v_n integer;
  v_text text;
  i integer;
  v_extra uuid;
begin
  -- Signed-in people are set with request.jwt.claims below, for auth.uid().
  -- People, a listing with two sessions, and a second listing.
  insert into public.users (id, email, full_name, display_name) values
    (v_host, 'host@example.test', 'Mei Host', 'Mei'),
    (v_guest, 'guest@example.test', 'Ben Guest', 'Ben'),
    (v_friend, 'friend@example.test', 'Fay Friend', 'Fay'),
    (v_other, 'other@example.test', 'Oli Other', 'Oli'),
    (v_admin, 'admin@example.test', 'Ada Admin', 'Ada'),
    (v_busy, 'busy@example.test', 'Bo Busy', 'Bo');
  update public.users set is_admin = true where id = v_admin;

  insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active)
  values (v_host, 'Latte art', 4500, 6, 90, true) returning id into v_listing;
  insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active)
  values (v_host, 'Pour-over', 3000, 6, 60, true) returning id into v_listing2;
  update public.listings set review_status = 'approved' where id in (v_listing, v_listing2);

  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_listing, now() + interval '3 days', 90, 6, 6) returning id into v_s1;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_listing, now() + interval '10 days', 90, 6, 6) returning id into v_s2;

  -- 1. Before booking: the guest and their friend each ask; the host answers the guest.
  v_res := public.send_inquiry_message(null, v_listing, v_guest, 'Is it OK for beginners?');
  if not (v_res->>'ok')::boolean then raise exception '1 guest question: %', v_res; end if;
  v_q := (v_res->>'inquiry_id')::uuid;
  v_res := public.send_inquiry_message(v_q, null, v_host, 'Yes, totally!');
  if not (v_res->>'ok')::boolean then raise exception '1 host reply: %', v_res; end if;
  v_res := public.send_inquiry_message(null, v_listing, v_friend, 'Can I bring my own cup?');
  v_qf := (v_res->>'inquiry_id')::uuid;
  v_res := public.send_inquiry_message(null, v_listing, v_other, 'Do you run it on weekends?');
  if public.inquiry_booking(v_q) is not null then raise exception '1 no booking yet'; end if;
  -- now() is fixed inside a transaction: space the messages out by hand.
  update public.booking_messages set created_at = now() - interval '10 minutes'
    where inquiry_id in (v_q, v_qf) and sender_id <> v_host;
  update public.booking_messages set created_at = now() - interval '5 minutes'
    where inquiry_id = v_q and sender_id = v_host;
  update public.listing_inquiry_reads set last_read_at = now() - interval '10 minutes'
    where inquiry_id = v_q and user_id = v_guest;

  -- 2. The guest books with the friend on the booking.
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (v_s1, v_guest, 2, 9000, 900, 'confirmed') returning id into v_b1;
  insert into public.booking_guests (booking_id, user_id) values (v_b1, v_friend);

  if public.inquiry_booking(v_q) is distinct from v_b1 then raise exception '2 guest question joins B1'; end if;
  if public.inquiry_booking(v_qf) is distinct from v_b1 then raise exception '2 friend question joins B1'; end if;
  if public.question_booking_for(v_q, null, v_host) is distinct from v_b1 then raise exception '2 host reply goes to B1'; end if;
  if public.question_booking_for(v_q, null, v_other) is not null then raise exception '2 outsider gets no booking'; end if;
  if public.question_booking_for(null, v_listing, v_guest) is distinct from v_b1 then raise exception '2 ask from listing goes to B1'; end if;
  if public.question_booking_for(null, v_listing, v_other) is not null then raise exception '2 other asker has no booking'; end if;

  v_res := public.send_inquiry_message(v_q, null, v_guest, 'Still there?');
  if v_res->>'error' <> 'booked' or (v_res->>'booking_id')::uuid <> v_b1 then raise exception '2 reply refused as booked: %', v_res; end if;
  v_res := public.send_inquiry_message(null, v_listing, v_guest, 'New question');
  if v_res->>'error' <> 'booked' then raise exception '2 ask from listing refused as booked: %', v_res; end if;

  -- 3. Who sees what in the booking conversation.
  perform set_config('request.jwt.claims', json_build_object('sub', v_guest, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_guest::text, true);
  -- Unread before opening: the host's answer.
  select unread into v_n from public.my_message_threads() where thread_id = v_b1;
  if v_n is distinct from 1 then raise exception '3 guest inbox counts the host answer as unread: %', v_n; end if;
  select count(*) into v_n from public.my_message_threads();
  if v_n <> 1 then raise exception '3 guest inbox has one conversation, got %', v_n; end if;
  select last_body into v_text from public.my_message_threads();
  if v_text <> 'Yes, totally!' then raise exception '3 guest inbox last message: %', v_text; end if;
  v_res := public.booking_thread(v_b1);
  if jsonb_array_length(v_res->'earlier') <> 2 then raise exception '3 guest sees own 2 earlier: %', v_res->'earlier'; end if;
  if public.my_unread_messages() <> 0 then raise exception '3 opening the booking marks the questions read'; end if;
  v_res := public.inquiry_thread(v_q);
  if (v_res->>'booking_id')::uuid is distinct from v_b1 then raise exception '3 question names its booking'; end if;
  v_res := public.inquiry_start_info(v_listing);
  if (v_res->>'booking_id')::uuid is distinct from v_b1 then raise exception '3 ask page names the booking'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_friend, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_friend::text, true);
  v_res := public.booking_thread(v_b1);
  if jsonb_array_length(v_res->'earlier') <> 1
     or v_res->'earlier'->0->>'body' <> 'Can I bring my own cup?' then
    raise exception '3 friend sees only their own question: %', v_res->'earlier';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_host, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_host::text, true);
  v_res := public.booking_thread(v_b1);
  if jsonb_array_length(v_res->'earlier') <> 3 then raise exception '3 host sees both guests questions: %', v_res->'earlier'; end if;
  select count(*) into v_n from public.my_message_threads() where thread_kind = 'inquiry';
  if v_n <> 1 then raise exception '3 host inbox keeps only the outsider question, got %', v_n; end if;
  select count(*) into v_n from public.my_message_threads() where thread_kind = 'booking' and thread_id = v_b1;
  if v_n <> 1 then raise exception '3 host inbox shows the booking once'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  v_res := public.booking_thread(v_b1);
  if jsonb_array_length(v_res->'earlier') <> 3 then raise exception '3 admin sees every earlier question'; end if;

  -- 4. Cancelled: the question conversation is back on its own, and new
  --    questions stay out of the old booking.
  update public.bookings set status = 'cancelled', cancelled_at = now() - interval '1 minute' where id = v_b1;
  if public.inquiry_booking(v_q) is not null then raise exception '4 question leaves a cancelled booking'; end if;
  update public.booking_messages set created_at = now() - interval '2 minutes' where inquiry_id in (v_q, v_qf);
  v_res := public.send_inquiry_message(v_q, null, v_guest, 'Can I come on a later date instead?');
  if not (v_res->>'ok')::boolean then raise exception '4 can ask again after cancelling: %', v_res; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_guest, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_guest::text, true);
  v_res := public.booking_thread(v_b1);
  if jsonb_array_length(v_res->'earlier') <> 2 then raise exception '4 old booking keeps only questions before it closed: %', v_res->'earlier'; end if;
  select count(*) into v_n from public.my_message_threads() where thread_kind = 'inquiry' and thread_id = v_q;
  if v_n <> 1 then raise exception '4 question shows in the inbox again'; end if;

  -- 5. A second booking takes over the whole history.
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (v_s2, v_guest, 1, 4500, 450, 'confirmed') returning id into v_b2;
  if public.inquiry_booking(v_q) is distinct from v_b2 then raise exception '5 question joins the new booking'; end if;
  v_res := public.booking_thread(v_b2);
  if jsonb_array_length(v_res->'earlier') <> 3 then raise exception '5 new booking shows all 3 earlier: %', v_res->'earlier'; end if;
  select count(*) into v_n from public.my_message_threads() where thread_kind = 'inquiry';
  if v_n <> 0 then raise exception '5 question hidden again while booked'; end if;

  -- 6. Thirty quiet days close a question; asking from the listing reopens it.
  v_res := public.send_inquiry_message(null, v_listing2, v_guest, 'How long is it?');
  v_q2 := (v_res->>'inquiry_id')::uuid;
  update public.listing_inquiries
    set last_message_at = now() - interval '31 days', opened_at = now() - interval '40 days'
    where id = v_q2;
  v_res := public.inquiry_thread(v_q2);
  if v_res->>'status' <> 'closed' then raise exception '6 quiet question is closed: %', v_res->>'status'; end if;
  select status into v_text from public.my_message_threads() where thread_id = v_q2;
  if v_text <> 'closed' then raise exception '6 inbox shows it closed: %', v_text; end if;
  v_res := public.inquiry_start_info(v_listing2);
  if (v_res->>'inquiry_open')::boolean then raise exception '6 ask page offers to ask again'; end if;
  v_res := public.send_inquiry_message(v_q2, null, v_guest, 'Hello?');
  if v_res->>'error' <> 'closed' then raise exception '6 reply in a closed question refused: %', v_res; end if;
  v_res := public.send_inquiry_message(null, v_listing2, v_guest, 'Asking again');
  if not (v_res->>'ok')::boolean or (v_res->>'inquiry_id')::uuid <> v_q2 then
    raise exception '6 asking again reopens the same conversation: %', v_res;
  end if;
  select opened_at into v_opened from public.listing_inquiries where id = v_q2;
  if v_opened < now() - interval '1 minute' then raise exception '6 reopening counts as a new one today'; end if;
  if public.inquiry_thread(v_q2)->>'status' <> 'open' then raise exception '6 reopened question is open'; end if;

  -- 7. Reopening counts toward the 5 a day.
  for i in 1..5 loop
    insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active)
    values (v_host, 'Extra ' || i, 3000, 6, 60, true) returning id into v_extra;
    update public.listings set review_status = 'approved' where id = v_extra;
    v_res := public.send_inquiry_message(null, v_extra, v_busy, 'Hi ' || i);
    if not (v_res->>'ok')::boolean then raise exception '7 question % allowed: %', i, v_res; end if;
  end loop;
  v_res := public.send_inquiry_message(null, v_listing2, v_busy, 'Sixth');
  if v_res->>'error' <> 'too_many_new' then raise exception '7 sixth new question refused: %', v_res; end if;
  update public.listing_inquiries set opened_at = now() - interval '2 days' where guest_id = v_busy;
  v_res := public.send_inquiry_message(null, v_listing2, v_busy, 'Sixth, next day');
  if not (v_res->>'ok')::boolean then raise exception '7 allowed again a day later: %', v_res; end if;

  -- 8. Clients cannot call the helpers.
  if has_function_privilege('authenticated', 'public.open_booking_for(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.question_booking_for(uuid, uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.booking_earlier_inquiries(uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.inquiry_booking(uuid)', 'execute') then
    raise exception '8 helpers are service role only';
  end if;
  if not has_function_privilege('authenticated', 'public.booking_thread(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.my_message_threads()', 'execute') then
    raise exception '8 signed-in people can still read conversations';
  end if;

  raise notice 'questions_join_booking_check: all checks passed';
end;
$$;

rollback;

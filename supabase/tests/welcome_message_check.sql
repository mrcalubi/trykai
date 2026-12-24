-- Automatic welcome message (00076). Run in the SQL Editor of a throwaway or
-- staging database after 00076, never production.
--
-- begin … rollback so nothing is kept. "ROLLBACK" with no error means every
-- check passed; a failed check raises an exception naming it.

begin;

create function pg_temp.act_as(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', p_user::text, true);
$$;

do $$
declare
  v_host uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_listing uuid;
  v_session uuid;
  v_past uuid;
  v_b1 uuid;
  v_b2 uuid;
  v_b3 uuid;
  v_res jsonb;
  v_n integer;
  v_text text;
begin
  insert into public.users (id, email, full_name, display_name) values
    (v_host, 'host@example.test', 'Mei Host', 'Mei'),
    (v_guest, 'guest@example.test', 'Ben Guest', 'Ben'),
    (v_other, 'other@example.test', 'Oli Other', 'Oli');
  insert into public.listings (host_id, title, price_per_person, max_guests, duration_mins, is_active)
  values (v_host, 'Latte art', 4500, 6, 90, true) returning id into v_listing;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_listing, now() + interval '3 days', 90, 6, 6) returning id into v_session;
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining)
  values (v_listing, now() - interval '9 days', 90, 6, 6) returning id into v_past;
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (v_session, v_guest, 1, 4500, 450, 'confirmed') returning id into v_b1;

  -- 1. Posted once, in TryKai's words.
  if not public.post_welcome_message(v_b1) then raise exception '1 posts a welcome'; end if;
  if public.post_welcome_message(v_b1) then raise exception '1 a repeat adds nothing'; end if;
  select count(*), max(body) into v_n, v_text from public.booking_messages where booking_id = v_b1;
  if v_n <> 1 then raise exception '1 one message, got %', v_n; end if;
  if v_text <> 'Hi Ben! Thanks for booking Latte art. Got a question before the day, or something to share? Just reply here.' then
    raise exception '1 words: %', v_text;
  end if;

  -- 2. The guest sees it as unread; the host sees nothing.
  perform pg_temp.act_as(v_guest);
  select count(*), max(unread) into v_n, v_n from public.my_message_threads();
  if v_n is distinct from 1 then raise exception '2 guest has 1 unread: %', v_n; end if;
  perform pg_temp.act_as(v_host);
  select count(*) into v_n from public.my_message_threads();
  if v_n <> 0 then raise exception '2 host inbox stays empty: %', v_n; end if;
  if public.my_unread_messages() <> 0 then raise exception '2 host has nothing unread'; end if;

  -- 3. The guest replies: now the host sees the conversation, welcome included.
  v_res := public.send_booking_message(v_b1, v_guest, 'Can I bring a friend?');
  if not (v_res->>'ok')::boolean then raise exception '3 guest replies: %', v_res; end if;
  -- now() is fixed inside a transaction: space the messages out by hand.
  update public.booking_messages set created_at = now() - interval '5 minutes' where booking_id = v_b1 and welcome is not null;
  update public.booking_messages set created_at = now() - interval '1 minute' where booking_id = v_b1 and welcome is null;
  select count(*), max(last_body) into v_n, v_text from public.my_message_threads();
  if v_n <> 1 or v_text <> 'Can I bring a friend?' then raise exception '3 host sees the reply: % %', v_n, v_text; end if;
  if public.my_unread_messages() <> 1 then raise exception '3 host has 1 unread'; end if;
  v_res := public.booking_thread(v_b1);
  if v_res->'messages'->0->>'welcome' <> 'auto' or v_res->'messages'->1->>'welcome' is not null then
    raise exception '3 welcome is labelled: %', v_res->'messages';
  end if;

  -- 4. The host's own words.
  insert into public.listing_welcome_messages (listing_id, body) values (v_listing, '  Which cup would you like?  ');
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (v_session, v_other, 1, 4500, 450, 'confirmed') returning id into v_b2;
  if not public.post_welcome_message(v_b2) then raise exception '4 posts'; end if;
  select body || '/' || welcome into v_text from public.booking_messages where booking_id = v_b2;
  if v_text <> 'Which cup would you like?/host' then raise exception '4 own words: %', v_text; end if;

  -- 5. Doesn't use up the host's messages for the hour.
  select count(*) into v_n from public.booking_messages where sender_id = v_host and welcome is null;
  if v_n <> 0 then raise exception '5 setup'; end if;
  insert into public.booking_messages (booking_id, sender_id, body)
    select v_b1, v_host, 'm' || i from generate_series(1, 29) i;
  if not public.message_send_allowed(v_host) then raise exception '5 welcomes are not counted'; end if;

  -- 6. Cancelled with only a welcome: gone from the guest's inbox.
  update public.bookings set status = 'cancelled', cancelled_at = now() where id = v_b2;
  if public.booking_thread_status(v_b2) <> 'none' then raise exception '6 no conversation'; end if;
  perform pg_temp.act_as(v_other);
  select count(*) into v_n from public.my_message_threads();
  if v_n <> 0 then raise exception '6 guest inbox empty: %', v_n; end if;

  -- 7. Nothing for a pending booking, or one long over.
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (v_session, v_other, 1, 4500, 450, 'pending') returning id into v_b3;
  if public.post_welcome_message(v_b3) then raise exception '7 pending gets none'; end if;
  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  values (v_past, v_other, 1, 4500, 450, 'confirmed') returning id into v_b3;
  if public.post_welcome_message(v_b3) then raise exception '7 past gets none'; end if;

  -- 8. Only the host can read or change their words.
  perform pg_temp.act_as(v_guest);
  set local role authenticated;
  select count(*) into v_n from public.listing_welcome_messages;
  if v_n <> 0 then raise exception '8 a guest cannot read them'; end if;
  begin
    insert into public.listing_welcome_messages (listing_id, body) values (v_listing, 'Pay me direct');
    raise exception '8 a guest cannot write them';
  exception when insufficient_privilege or unique_violation then null;
  end;
  begin
    perform public.post_welcome_message(v_b1);
    raise exception '8 clients cannot post welcomes';
  exception when insufficient_privilege then null;
  end;
  reset role;
  perform pg_temp.act_as(v_host);
  set local role authenticated;
  update public.listing_welcome_messages set body = 'New words' where listing_id = v_listing;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception '8 the host can edit theirs'; end if;
  reset role;
end;
$$;

rollback;

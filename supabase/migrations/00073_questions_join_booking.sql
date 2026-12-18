-- Questions before booking join the booking conversation, and close after 30
-- quiet days (DECISIONS.md, 18 December 2026).
--
-- 1. Once a guest has an open booking on a listing (as the booker or a friend
--    on it), their question conversation with that host carries on as the
--    booking conversation. Nothing is copied or moved:
--    - booking_thread returns the earlier questions as "earlier", to the host,
--      admins and the guest who asked them, never to the other guests on the
--      booking, and only questions sent before that booking conversation closed.
--    - inquiry_thread and inquiry_start_info name that booking (booking_id) and
--      the browser opens it instead.
--    - The inbox shows one conversation: the question thread is hidden while
--      the booking conversation is open, and the booking row carries its last
--      message and unread count. Opening the booking marks the questions read.
--    - send_inquiry_message refuses with "booked"; the booking-messages
--      function and email replies look up question_booking_for first and send
--      to the booking instead.
-- 2. A question conversation with no messages for 30 days closes. Asking again
--    from the listing reopens it with its history and counts as one of the 5
--    new hosts a day (opened_at).
--
-- Replaces functions from 00065. Additive. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- When a question conversation was last (re)opened, for the 5-a-day limit.
-- ---------------------------------------------------------------------------

alter table public.listing_inquiries add column if not exists opened_at timestamptz;
update public.listing_inquiries set opened_at = created_at where opened_at is null;
alter table public.listing_inquiries alter column opened_at set default now();
alter table public.listing_inquiries alter column opened_at set not null;

create index if not exists listing_inquiries_guest_opened_idx
  on public.listing_inquiries (guest_id, opened_at);

-- ---------------------------------------------------------------------------
-- Helpers (service role and these functions only).
-- ---------------------------------------------------------------------------

-- 'open' | 'closed': closed after 30 days with no messages.
create or replace function public.inquiry_status(p_last_message_at timestamptz)
returns text
language sql
stable
set search_path = public
as $$
  select case when p_last_message_at < now() - interval '30 days' then 'closed' else 'open' end;
$$;

-- When a booking conversation stopped taking messages, or null while it is
-- open. Questions sent after this belong to a later booking, not this one.
create or replace function public.booking_thread_closed_at(p_booking_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select case
    when b.status = 'confirmed' then
      case
        when public.booking_thread_status(b.id) = 'open' then null
        else s.starts_at + coalesce(s.duration_mins, l.duration_mins, 120) * interval '1 minute' + interval '3 days'
      end
    else coalesce(b.cancelled_at, b.created_at)
  end
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  where b.id = p_booking_id;
$$;

-- The guest's open booking conversation on a listing, as the booker or a friend
-- on the booking, soonest session first. Null when there is none.
create or replace function public.open_booking_for(p_listing_id uuid, p_guest_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select b.id
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  where s.listing_id = p_listing_id
    and b.status = 'confirmed'
    and (
      b.guest_id = p_guest_id
      or exists (select 1 from public.booking_guests bg where bg.booking_id = b.id and bg.user_id = p_guest_id)
    )
    and public.booking_thread_status(b.id) = 'open'
  order by s.starts_at, b.id
  limit 1;
$$;

-- The booking a question conversation has joined, or null.
create or replace function public.inquiry_booking(p_inquiry_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select public.open_booking_for(q.listing_id, q.guest_id)
  from public.listing_inquiries q
  where q.id = p_inquiry_id;
$$;

-- For the booking-messages function and email replies: the booking a message
-- meant for a question conversation should go to instead. Pass the
-- conversation (the sender must be its guest or host), or the listing alone
-- for a first question from that listing's page.
create or replace function public.question_booking_for(p_inquiry_id uuid, p_listing_id uuid, p_user_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_inquiry_id is not null then
      case
        when public.inquiry_role(p_inquiry_id, p_user_id) in ('host', 'asker')
          then public.inquiry_booking(p_inquiry_id)
      end
    when p_listing_id is not null then public.open_booking_for(p_listing_id, p_user_id)
  end;
$$;

-- Question conversations that show in a booking conversation for this viewer:
-- on the booking's listing, asked by someone on the booking. The host and
-- admins get all of them; a guest only their own.
create or replace function public.booking_earlier_inquiries(p_booking_id uuid, p_viewer uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with b as (
    select s.listing_id, public.booking_thread_role(bk.id, p_viewer) as viewer_role
    from public.bookings bk
    join public.sessions s on s.id = bk.session_id
    where bk.id = p_booking_id
  )
  select q.id
  from b
  join public.listing_inquiries q on q.listing_id = b.listing_id
  where b.viewer_role is not null
    and q.guest_id in (
      select p.user_id from public.booking_thread_people(p_booking_id) p where p.role in ('booker', 'companion')
    )
    and (b.viewer_role in ('host', 'admin') or q.guest_id = p_viewer);
$$;

revoke all on function public.inquiry_status(timestamptz) from public, anon, authenticated;
revoke all on function public.booking_thread_closed_at(uuid) from public, anon, authenticated;
revoke all on function public.open_booking_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.inquiry_booking(uuid) from public, anon, authenticated;
revoke all on function public.question_booking_for(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.booking_earlier_inquiries(uuid, uuid) from public, anon, authenticated;
grant execute on function public.inquiry_status(timestamptz) to service_role;
grant execute on function public.booking_thread_closed_at(uuid) to service_role;
grant execute on function public.open_booking_for(uuid, uuid) to service_role;
grant execute on function public.inquiry_booking(uuid) to service_role;
grant execute on function public.question_booking_for(uuid, uuid, uuid) to service_role;
grant execute on function public.booking_earlier_inquiries(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- A booking conversation, with the questions asked before it.
-- ---------------------------------------------------------------------------

create or replace function public.booking_thread(p_booking_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'not_signed_in');
  end if;
  v_role := public.booking_thread_role(p_booking_id, v_uid);
  if v_role is null then
    return jsonb_build_object('error', 'not_found');
  end if;

  if v_role <> 'admin' then
    insert into public.booking_message_reads (booking_id, user_id, last_read_at, last_seen_at)
    values (p_booking_id, v_uid, now(), now())
    on conflict (booking_id, user_id) do update
      set last_read_at = excluded.last_read_at, last_seen_at = excluded.last_seen_at
      -- An open conversation refreshes every few seconds; write at most every 30,
      -- or straight away when there is something new to mark read.
      where booking_message_reads.last_seen_at is null
         or booking_message_reads.last_seen_at < now() - interval '30 seconds'
         or exists (
           select 1 from public.booking_messages m
           where m.booking_id = p_booking_id
             and m.created_at > coalesce(booking_message_reads.last_read_at, '-infinity'::timestamptz)
         );

    -- The questions this booking took over are read too.
    insert into public.listing_inquiry_reads (inquiry_id, user_id, last_read_at, last_seen_at)
    select q, v_uid, now(), now()
    from public.booking_earlier_inquiries(p_booking_id, v_uid) q
    where public.inquiry_booking(q) = p_booking_id
    on conflict (inquiry_id, user_id) do update
      set last_read_at = excluded.last_read_at, last_seen_at = excluded.last_seen_at
      where listing_inquiry_reads.last_seen_at is null
         or listing_inquiry_reads.last_seen_at < now() - interval '30 seconds'
         or exists (
           select 1 from public.booking_messages m
           where m.inquiry_id = listing_inquiry_reads.inquiry_id
             and m.created_at > coalesce(listing_inquiry_reads.last_read_at, '-infinity'::timestamptz)
         );
  end if;

  return jsonb_build_object(
    'kind', 'booking',
    'me', v_uid,
    'role', v_role,
    'status', public.booking_thread_status(p_booking_id),
    'booking', (
      select jsonb_build_object(
        'id', b.id,
        'status', b.status,
        'guests_count', b.guests_count,
        'session_id', s.id,
        'starts_at', s.starts_at,
        'duration_mins', coalesce(s.duration_mins, l.duration_mins, 120),
        'listing_id', l.id,
        'listing_title', l.title,
        'host_id', l.host_id
      )
      from public.bookings b
      join public.sessions s on s.id = b.session_id
      join public.listings l on l.id = s.listing_id
      where b.id = p_booking_id
    ),
    'people', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.user_id,
          'role', p.role,
          'name', coalesce(nullif(btrim(u.display_name), ''), case when p.role = 'host' then 'Host' else 'Guest' end),
          'avatar_url', u.avatar_url
        )
        order by case p.role when 'host' then 1 when 'booker' then 2 else 3 end
      )
      from public.booking_thread_people(p_booking_id) p
      left join public.users u on u.id = p.user_id
    ), '[]'::jsonb),
    'earlier', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', m.id,
          'sender_id', m.sender_id,
          'body', m.body,
          'created_at', m.created_at,
          'broadcast', false,
          'image_path', m.image_path,
          'reported', m.reported_at is not null and (v_role = 'admin' or m.reported_by = v_uid)
        )
        order by m.created_at, m.id
      )
      from (
        select * from public.booking_messages
        where inquiry_id in (select public.booking_earlier_inquiries(p_booking_id, v_uid))
          and created_at < coalesce(public.booking_thread_closed_at(p_booking_id), 'infinity'::timestamptz)
        order by created_at desc, id desc
        limit 200
      ) m
    ), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', m.id,
          'sender_id', m.sender_id,
          'body', m.body,
          'created_at', m.created_at,
          'broadcast', m.broadcast_id is not null,
          'image_path', m.image_path,
          'reported', m.reported_at is not null and (v_role = 'admin' or m.reported_by = v_uid)
        )
        order by m.created_at, m.id
      )
      from (
        select * from public.booking_messages
        where booking_id = p_booking_id
        order by created_at desc, id desc
        limit 500
      ) m
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- A question conversation: names the booking it joined, and closes after 30
-- quiet days.
-- ---------------------------------------------------------------------------

create or replace function public.inquiry_thread(p_inquiry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'not_signed_in');
  end if;
  v_role := public.inquiry_role(p_inquiry_id, v_uid);
  if v_role is null then
    return jsonb_build_object('error', 'not_found');
  end if;

  if v_role <> 'admin' then
    insert into public.listing_inquiry_reads (inquiry_id, user_id, last_read_at, last_seen_at)
    values (p_inquiry_id, v_uid, now(), now())
    on conflict (inquiry_id, user_id) do update
      set last_read_at = excluded.last_read_at, last_seen_at = excluded.last_seen_at
      where listing_inquiry_reads.last_seen_at is null
         or listing_inquiry_reads.last_seen_at < now() - interval '30 seconds'
         or exists (
           select 1 from public.booking_messages m
           where m.inquiry_id = p_inquiry_id
             and m.created_at > coalesce(listing_inquiry_reads.last_read_at, '-infinity'::timestamptz)
         );
  end if;

  return jsonb_build_object(
    'kind', 'inquiry',
    'me', v_uid,
    'role', v_role,
    'status', (select public.inquiry_status(q.last_message_at) from public.listing_inquiries q where q.id = p_inquiry_id),
    'booking_id', public.inquiry_booking(p_inquiry_id),
    'inquiry', (
      select jsonb_build_object(
        'id', q.id,
        'listing_id', l.id,
        'listing_title', l.title,
        'host_id', l.host_id
      )
      from public.listing_inquiries q
      join public.listings l on l.id = q.listing_id
      where q.id = p_inquiry_id
    ),
    'people', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.user_id,
          'role', p.role,
          'name', coalesce(nullif(btrim(u.display_name), ''), case when p.role = 'host' then 'Host' else 'Guest' end),
          'avatar_url', u.avatar_url
        )
        order by case p.role when 'host' then 1 else 2 end
      )
      from public.inquiry_people(p_inquiry_id) p
      left join public.users u on u.id = p.user_id
    ), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', m.id,
          'sender_id', m.sender_id,
          'body', m.body,
          'image_path', m.image_path,
          'created_at', m.created_at,
          'broadcast', false,
          'reported', m.reported_at is not null and (v_role = 'admin' or m.reported_by = v_uid)
        )
        order by m.created_at, m.id
      )
      from (
        select * from public.booking_messages
        where inquiry_id = p_inquiry_id
        order by created_at desc, id desc
        limit 500
      ) m
    ), '[]'::jsonb)
  );
end;
$$;

-- For the "Ask a question" page. booking_id: the caller's open booking on this
-- listing, which the page opens instead. inquiry_open: false once their
-- earlier question conversation has closed, so the page offers to ask again.
create or replace function public.inquiry_start_info(p_listing_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when auth.uid() is null then jsonb_build_object('error', 'not_signed_in')
    when l.id is null then jsonb_build_object('error', 'not_found')
    else jsonb_build_object(
      'listing_id', l.id,
      'listing_title', l.title,
      'host_name', coalesce(nullif(btrim(h.display_name), ''), 'the host'),
      'own_listing', l.host_id = auth.uid(),
      'can_ask', l.host_id <> auth.uid() and l.is_active and l.review_status = 'approved',
      'booking_id', case when l.host_id <> auth.uid() then public.open_booking_for(l.id, auth.uid()) end,
      'inquiry_id', q.id,
      'inquiry_open', q.id is not null and public.inquiry_status(q.last_message_at) = 'open'
    )
  end
  from (select 1) one
  left join public.listings l on l.id = p_listing_id
  left join public.users h on h.id = l.host_id
  left join public.listing_inquiries q on q.listing_id = l.id and q.guest_id = auth.uid();
$$;

-- Pass p_inquiry_id to reply in a conversation, or p_listing_id alone to ask
-- a host a first question (reuses the person's conversation for that listing,
-- reopening it if it had closed). Returns {"ok": true, "inquiry_id": ...,
-- "message": {...}} or {"error": code}: not_allowed, not_found, own_listing,
-- not_bookable, empty, too_long, bad_photo, too_many_new, rate_limited,
-- closed, or booked (with "booking_id": send there instead).
create or replace function public.send_inquiry_message(
  p_inquiry_id uuid,
  p_listing_id uuid,
  p_sender_id uuid,
  p_body text,
  p_image_path text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inquiry uuid := p_inquiry_id;
  v_listing public.listings%rowtype;
  v_existing public.listing_inquiries%rowtype;
  v_reopen boolean := false;
  v_booking uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_row public.booking_messages%rowtype;
  v_new integer;
begin
  if char_length(v_body) = 0 and p_image_path is null then
    return jsonb_build_object('error', 'empty');
  end if;
  if char_length(v_body) > 1000 then
    return jsonb_build_object('error', 'too_long');
  end if;
  if not public.message_photo_ok(p_image_path, p_sender_id) then
    return jsonb_build_object('error', 'bad_photo');
  end if;

  if v_inquiry is null then
    select * into v_listing from public.listings where id = p_listing_id;
    if not found then
      return jsonb_build_object('error', 'not_found');
    end if;
    if v_listing.host_id = p_sender_id then
      return jsonb_build_object('error', 'own_listing');
    end if;
    v_booking := public.open_booking_for(p_listing_id, p_sender_id);
    if v_booking is not null then
      return jsonb_build_object('error', 'booked', 'booking_id', v_booking);
    end if;
    select * into v_existing from public.listing_inquiries q
      where q.listing_id = p_listing_id and q.guest_id = p_sender_id;
    if found then
      v_inquiry := v_existing.id;
      v_reopen := public.inquiry_status(v_existing.last_message_at) = 'closed';
    end if;
    if v_inquiry is null or v_reopen then
      if not (v_listing.is_active and v_listing.review_status = 'approved') then
        return jsonb_build_object('error', 'not_bookable');
      end if;
      -- At most 5 new (or reopened) conversations a day, against spam.
      select count(*) into v_new from public.listing_inquiries
        where guest_id = p_sender_id and opened_at > now() - interval '1 day';
      if v_new >= 5 then
        return jsonb_build_object('error', 'too_many_new');
      end if;
    end if;
  else
    if public.inquiry_role(v_inquiry, p_sender_id) is null
       or public.inquiry_role(v_inquiry, p_sender_id) = 'admin' then
      return jsonb_build_object('error', 'not_allowed');
    end if;
    v_booking := public.inquiry_booking(v_inquiry);
    if v_booking is not null then
      return jsonb_build_object('error', 'booked', 'booking_id', v_booking);
    end if;
    if exists (
      select 1 from public.listing_inquiries q
      where q.id = v_inquiry and public.inquiry_status(q.last_message_at) = 'closed'
    ) then
      return jsonb_build_object('error', 'closed');
    end if;
  end if;

  if not public.message_send_allowed(p_sender_id, null) then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  if v_inquiry is null then
    insert into public.listing_inquiries (listing_id, guest_id)
    values (p_listing_id, p_sender_id)
    on conflict (listing_id, guest_id) do update set last_message_at = now()
    returning id into v_inquiry;
  elsif v_reopen then
    update public.listing_inquiries set opened_at = now() where id = v_inquiry;
  end if;

  insert into public.booking_messages (inquiry_id, sender_id, body, image_path)
  values (v_inquiry, p_sender_id, v_body, p_image_path)
  returning * into v_row;

  update public.listing_inquiries set last_message_at = v_row.created_at where id = v_inquiry;

  insert into public.listing_inquiry_reads (inquiry_id, user_id, last_read_at)
  values (v_inquiry, p_sender_id, v_row.created_at)
  on conflict (inquiry_id, user_id) do update set last_read_at = excluded.last_read_at;

  return jsonb_build_object(
    'ok', true,
    'inquiry_id', v_inquiry,
    'message', jsonb_build_object(
      'id', v_row.id,
      'sender_id', v_row.sender_id,
      'body', v_row.body,
      'image_path', v_row.image_path,
      'created_at', v_row.created_at,
      'broadcast', false,
      'reported', false
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- The inbox: one row per conversation. A question conversation that joined a
-- booking shows as that booking's row.
-- ---------------------------------------------------------------------------

create or replace function public.my_message_threads()
returns table (
  thread_kind text,
  thread_id uuid,
  role text,
  status text,
  listing_title text,
  starts_at timestamptz,
  other_name text,
  other_avatar_url text,
  last_body text,
  last_has_photo boolean,
  last_at timestamptz,
  last_from_me boolean,
  unread integer
)
language sql
stable
security definer
set search_path = public
as $$
  with my_inquiries as (
    select q.id, q.guest_id, q.last_message_at, l.host_id, l.title,
      public.inquiry_booking(q.id) as booking_id,
      r.last_read_at
    from public.listing_inquiries q
    join public.listings l on l.id = q.listing_id
    left join public.listing_inquiry_reads r on r.inquiry_id = q.id and r.user_id = auth.uid()
    where auth.uid() is not null
      and (q.guest_id = auth.uid() or l.host_id = auth.uid())
      and exists (select 1 from public.booking_messages m where m.inquiry_id = q.id)
  ),
  joined as (
    select id as inquiry_id, booking_id, last_read_at from my_inquiries where booking_id is not null
  ),
  booking_threads as (
    select 'booking'::text as kind, b.id,
      case when l.host_id = auth.uid() then 'host'
           when b.guest_id = auth.uid() then 'booker'
           else 'companion' end as role,
      public.booking_thread_status(b.id) as status,
      l.title, s.starts_at,
      case when l.host_id = auth.uid() then b.guest_id else l.host_id end as other_id,
      r.last_read_at
    from public.bookings b
    join public.sessions s on s.id = b.session_id
    join public.listings l on l.id = s.listing_id
    left join public.booking_message_reads r on r.booking_id = b.id and r.user_id = auth.uid()
    where auth.uid() is not null
      and (
        exists (select 1 from public.booking_messages m where m.booking_id = b.id)
        or exists (select 1 from joined j where j.booking_id = b.id)
      )
      and (
        l.host_id = auth.uid()
        or b.guest_id = auth.uid()
        or exists (select 1 from public.booking_guests bg where bg.booking_id = b.id and bg.user_id = auth.uid())
      )
  ),
  inquiry_threads as (
    select 'inquiry'::text, q.id,
      case when q.host_id = auth.uid() then 'host' else 'asker' end,
      public.inquiry_status(q.last_message_at),
      q.title, null::timestamptz,
      case when q.host_id = auth.uid() then q.guest_id else q.host_id end,
      q.last_read_at
    from my_inquiries q
    where q.booking_id is null
  ),
  threads as (
    select * from booking_threads
    union all
    select * from inquiry_threads
  )
  select
    t.kind,
    t.id,
    t.role,
    t.status,
    t.title,
    t.starts_at,
    coalesce(nullif(btrim(other.display_name), ''), case when t.role = 'host' then 'Guest' else 'Host' end),
    other.avatar_url,
    last_msg.body,
    last_msg.image_path is not null,
    last_msg.created_at,
    last_msg.sender_id = auth.uid(),
    (
      select count(*)::integer
      from public.booking_messages m
      where (case when t.kind = 'booking' then m.booking_id else m.inquiry_id end) = t.id
        and m.sender_id <> auth.uid()
        and m.created_at > coalesce(t.last_read_at, '-infinity'::timestamptz)
    ) + (
      select count(*)::integer
      from joined j
      join public.booking_messages m on m.inquiry_id = j.inquiry_id
      where t.kind = 'booking'
        and j.booking_id = t.id
        and m.sender_id <> auth.uid()
        and m.created_at > coalesce(j.last_read_at, '-infinity'::timestamptz)
    )
  from threads t
  left join public.users other on other.id = t.other_id
  cross join lateral (
    select m.body, m.image_path, m.created_at, m.sender_id
    from public.booking_messages m
    where (t.kind = 'inquiry' and m.inquiry_id = t.id)
       or (t.kind = 'booking' and m.booking_id = t.id)
       or (t.kind = 'booking' and m.inquiry_id in (select j.inquiry_id from joined j where j.booking_id = t.id))
    order by m.created_at desc, m.id desc
    limit 1
  ) last_msg
  order by last_msg.created_at desc;
$$;

revoke all on function public.my_message_threads() from public, anon;
grant execute on function public.my_message_threads() to authenticated;

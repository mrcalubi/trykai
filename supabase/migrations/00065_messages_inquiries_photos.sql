-- Booking messages, part 2 (DECISIONS.md, 12 December 2026).
--
-- 1. Fixes to 00064
--    - An open conversation refreshes every few seconds and each refresh
--      counted as "read", which reset the 15-minute email limit: two people
--      chatting live got an email per message. Now nobody is notified while
--      they have the conversation open (seen in the last 90 seconds), and an
--      open page writes at most every 30 seconds unless something new arrived.
-- 2. Questions before booking: listing_inquiries, one conversation per person
--    per listing with the host. Messages share booking_messages (inquiry_id
--    instead of booking_id). Contact details are blocked in these by the
--    booking-messages function until there is a booking.
-- 3. Photos: one photo per message, private bucket message-photos, readable
--    only by the people in that conversation (and admins).
--
-- Additive. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.listing_inquiries (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  guest_id uuid not null references public.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  unique (listing_id, guest_id)
);

create index if not exists listing_inquiries_guest_idx on public.listing_inquiries (guest_id);

create table if not exists public.listing_inquiry_reads (
  inquiry_id uuid not null references public.listing_inquiries (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  last_read_at timestamptz,
  last_notified_at timestamptz,
  primary key (inquiry_id, user_id)
);

alter table public.booking_messages alter column booking_id drop not null;
alter table public.booking_messages
  add column if not exists inquiry_id uuid references public.listing_inquiries (id) on delete cascade,
  add column if not exists image_path text;

alter table public.booking_messages drop constraint if exists booking_messages_body_check;
alter table public.booking_messages drop constraint if exists booking_messages_content_check;
alter table public.booking_messages add constraint booking_messages_content_check
  check (char_length(body) <= 1000 and (char_length(body) >= 1 or image_path is not null));
alter table public.booking_messages drop constraint if exists booking_messages_one_thread;
alter table public.booking_messages add constraint booking_messages_one_thread
  check (num_nonnulls(booking_id, inquiry_id) = 1);

-- last_seen_at: when they last had the conversation open (page refreshes).
-- Sending doesn't count, so someone who sends and leaves still hears back.
alter table public.booking_message_reads add column if not exists last_seen_at timestamptz;
alter table public.listing_inquiry_reads add column if not exists last_seen_at timestamptz;

create index if not exists booking_messages_inquiry_idx
  on public.booking_messages (inquiry_id, created_at);

alter table public.listing_inquiries enable row level security;
alter table public.listing_inquiry_reads enable row level security;
revoke all on table public.listing_inquiries from public, anon, authenticated;
revoke all on table public.listing_inquiry_reads from public, anon, authenticated;
grant select, insert, update on table public.listing_inquiries to service_role;
grant select, insert, update on table public.listing_inquiry_reads to service_role;

-- ---------------------------------------------------------------------------
-- Photos
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('message-photos', 'message-photos', false, 3145728, array['image/jpeg', 'image/webp']::text[])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- A photo on a message must be the sender's own upload in message-photos.
create or replace function public.message_photo_ok(p_path text, p_sender_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_path is null or (
    p_path like p_sender_id::text || '/%'
    and exists (
      select 1 from storage.objects o
      where o.bucket_id = 'message-photos' and o.name = p_path
    )
  );
$$;

revoke all on function public.message_photo_ok(text, uuid) from public, anon, authenticated;
grant execute on function public.message_photo_ok(text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Questions before booking: who is in one, and what they may do.
-- ---------------------------------------------------------------------------

create or replace function public.inquiry_people(p_inquiry_id uuid)
returns table (user_id uuid, role text)
language sql
stable
security definer
set search_path = public
as $$
  select l.host_id, 'host'::text
  from public.listing_inquiries q join public.listings l on l.id = q.listing_id
  where q.id = p_inquiry_id and l.host_id is not null
  union all
  select q.guest_id, 'asker'
  from public.listing_inquiries q
  where q.id = p_inquiry_id;
$$;

-- 'host' | 'asker' | 'admin' | null.
create or replace function public.inquiry_role(p_inquiry_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select p.role from public.inquiry_people(p_inquiry_id) p where p.user_id = p_user_id limit 1),
    (
      select 'admin'
      from public.users u
      where u.id = p_user_id and u.is_admin
        and exists (select 1 from public.listing_inquiries where id = p_inquiry_id)
    )
  )
  where p_user_id is not null;
$$;

revoke all on function public.inquiry_people(uuid) from public, anon, authenticated;
revoke all on function public.inquiry_role(uuid, uuid) from public, anon, authenticated;
grant execute on function public.inquiry_people(uuid) to service_role;
grant execute on function public.inquiry_role(uuid, uuid) to service_role;

-- Photos are readable by anyone in the conversation, and admins.
create or replace function public.can_view_message_photo(p_path text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.booking_messages m
    where m.image_path = p_path
      and (
        (m.booking_id is not null and public.booking_thread_role(m.booking_id, auth.uid()) is not null)
        or (m.inquiry_id is not null and public.inquiry_role(m.inquiry_id, auth.uid()) is not null)
      )
  );
$$;

revoke all on function public.can_view_message_photo(text) from public, anon;
grant execute on function public.can_view_message_photo(text) to authenticated;

drop policy if exists message_photos_insert_own_folder on storage.objects;
drop policy if exists message_photos_read_in_conversation on storage.objects;
drop policy if exists message_photos_read_own on storage.objects;

create policy message_photos_insert_own_folder on storage.objects
  for insert to authenticated
  with check (bucket_id = 'message-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy message_photos_read_own on storage.objects
  for select to authenticated
  using (bucket_id = 'message-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy message_photos_read_in_conversation on storage.objects
  for select to authenticated
  using (bucket_id = 'message-photos' and public.can_view_message_photo(name));

-- ---------------------------------------------------------------------------
-- Booking conversations: reading (throttled read marks) and writing (photos).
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

drop function if exists public.send_booking_message(uuid, uuid, text, uuid);

-- Hourly limit shared by both kinds of conversation: 30 sends an hour; a
-- message to a whole session counts once.
create or replace function public.message_send_allowed(p_sender_id uuid, p_broadcast_id uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    (p_broadcast_id is not null and exists (select 1 from public.booking_messages where broadcast_id = p_broadcast_id))
    or (
      select count(distinct coalesce(broadcast_id, id))
      from public.booking_messages
      where sender_id = p_sender_id and created_at > now() - interval '1 hour'
    ) < 30;
$$;

revoke all on function public.message_send_allowed(uuid, uuid) from public, anon, authenticated;
grant execute on function public.message_send_allowed(uuid, uuid) to service_role;

-- Returns {"ok": true, "message": {...}} or {"error": code}. Codes:
-- not_allowed, not_open, closed, empty, too_long, bad_photo, rate_limited.
create or replace function public.send_booking_message(
  p_booking_id uuid,
  p_sender_id uuid,
  p_body text,
  p_broadcast_id uuid default null,
  p_image_path text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := public.booking_thread_role(p_booking_id, p_sender_id);
  v_status text;
  v_body text := btrim(coalesce(p_body, ''));
  v_row public.booking_messages%rowtype;
begin
  if v_role is null or v_role = 'admin' then
    return jsonb_build_object('error', 'not_allowed');
  end if;
  v_status := public.booking_thread_status(p_booking_id);
  if v_status = 'none' then
    return jsonb_build_object('error', 'not_open');
  end if;
  if v_status <> 'open' then
    return jsonb_build_object('error', 'closed');
  end if;
  if char_length(v_body) = 0 and p_image_path is null then
    return jsonb_build_object('error', 'empty');
  end if;
  if char_length(v_body) > 1000 then
    return jsonb_build_object('error', 'too_long');
  end if;
  if not public.message_photo_ok(p_image_path, p_sender_id) then
    return jsonb_build_object('error', 'bad_photo');
  end if;
  if not public.message_send_allowed(p_sender_id, p_broadcast_id) then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  insert into public.booking_messages (booking_id, sender_id, body, broadcast_id, image_path)
  values (p_booking_id, p_sender_id, v_body, p_broadcast_id, p_image_path)
  returning * into v_row;

  insert into public.booking_message_reads (booking_id, user_id, last_read_at)
  values (p_booking_id, p_sender_id, v_row.created_at)
  on conflict (booking_id, user_id) do update set last_read_at = excluded.last_read_at;

  return jsonb_build_object(
    'ok', true,
    'message', jsonb_build_object(
      'id', v_row.id,
      'sender_id', v_row.sender_id,
      'body', v_row.body,
      'image_path', v_row.image_path,
      'created_at', v_row.created_at,
      'broadcast', v_row.broadcast_id is not null,
      'reported', false
    )
  );
end;
$$;

-- Skips anyone who has the conversation open (read in the last 90 seconds),
-- and anyone notified in the last 15 minutes who hasn't opened it since.
create or replace function public.claim_message_recipients(p_booking_id uuid, p_sender_id uuid)
returns table (user_id uuid, role text, email text, display_name text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select p.user_id, p.role
    from public.booking_thread_people(p_booking_id) p
    left join public.booking_message_reads r
      on r.booking_id = p_booking_id and r.user_id = p.user_id
    where p.user_id <> p_sender_id
      and (r.last_seen_at is null or r.last_seen_at < now() - interval '90 seconds')
      and (
        r.last_notified_at is null
        or r.last_notified_at < now() - interval '15 minutes'
        or coalesce(r.last_read_at, '-infinity'::timestamptz) >= r.last_notified_at
      )
  ),
  marked as (
    insert into public.booking_message_reads as r (booking_id, user_id, last_notified_at)
    select p_booking_id, due.user_id, now() from due
    on conflict (booking_id, user_id) do update set last_notified_at = excluded.last_notified_at
    returning r.user_id
  )
  select due.user_id, due.role, u.email, u.display_name
  from due
  join marked on marked.user_id = due.user_id
  join public.users u on u.id = due.user_id;
end;
$$;

revoke all on function public.send_booking_message(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.send_booking_message(uuid, uuid, text, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- Questions before booking: reading.
-- ---------------------------------------------------------------------------

-- Same shape as booking_thread, with "kind": "inquiry" and the listing.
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
    'status', 'open',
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

-- For the "Ask a question" page: the listing, the host's name, whether the
-- caller can ask, and their existing conversation if there is one.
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
      'inquiry_id', (
        select q.id from public.listing_inquiries q
        where q.listing_id = l.id and q.guest_id = auth.uid()
      )
    )
  end
  from (select 1) one
  left join public.listings l on l.id = p_listing_id
  left join public.users h on h.id = l.host_id;
$$;

-- ---------------------------------------------------------------------------
-- Questions before booking: writing (booking-messages function only).
-- ---------------------------------------------------------------------------

-- Pass p_inquiry_id to reply in a conversation, or p_listing_id alone to ask
-- a host a first question (reuses the person's conversation for that listing).
-- Returns {"ok": true, "inquiry_id": ..., "message": {...}} or {"error": code}:
-- not_allowed, not_found, own_listing, not_bookable, empty, too_long,
-- bad_photo, too_many_new, rate_limited.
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
    select q.id into v_inquiry from public.listing_inquiries q
      where q.listing_id = p_listing_id and q.guest_id = p_sender_id;
    if v_inquiry is null then
      if not (v_listing.is_active and v_listing.review_status = 'approved') then
        return jsonb_build_object('error', 'not_bookable');
      end if;
      -- At most 5 new hosts asked a day, against spam.
      select count(*) into v_new from public.listing_inquiries
        where guest_id = p_sender_id and created_at > now() - interval '1 day';
      if v_new >= 5 then
        return jsonb_build_object('error', 'too_many_new');
      end if;
    end if;
  elsif public.inquiry_role(v_inquiry, p_sender_id) is null
     or public.inquiry_role(v_inquiry, p_sender_id) = 'admin' then
    return jsonb_build_object('error', 'not_allowed');
  end if;

  if not public.message_send_allowed(p_sender_id, null) then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  if v_inquiry is null then
    insert into public.listing_inquiries (listing_id, guest_id)
    values (p_listing_id, p_sender_id)
    on conflict (listing_id, guest_id) do update set last_message_at = now()
    returning id into v_inquiry;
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

create or replace function public.claim_inquiry_recipients(p_inquiry_id uuid, p_sender_id uuid)
returns table (user_id uuid, role text, email text, display_name text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select p.user_id, p.role
    from public.inquiry_people(p_inquiry_id) p
    left join public.listing_inquiry_reads r
      on r.inquiry_id = p_inquiry_id and r.user_id = p.user_id
    where p.user_id <> p_sender_id
      and (r.last_seen_at is null or r.last_seen_at < now() - interval '90 seconds')
      and (
        r.last_notified_at is null
        or r.last_notified_at < now() - interval '15 minutes'
        or coalesce(r.last_read_at, '-infinity'::timestamptz) >= r.last_notified_at
      )
  ),
  marked as (
    insert into public.listing_inquiry_reads as r (inquiry_id, user_id, last_notified_at)
    select p_inquiry_id, due.user_id, now() from due
    on conflict (inquiry_id, user_id) do update set last_notified_at = excluded.last_notified_at
    returning r.user_id
  )
  select due.user_id, due.role, u.email, u.display_name
  from due
  join marked on marked.user_id = due.user_id
  join public.users u on u.id = due.user_id;
end;
$$;

-- Reports, for both kinds. Returns {"ok", "kind", "thread_id", "already"} or {"error"}.
create or replace function public.report_booking_message(
  p_message_id uuid,
  p_user_id uuid,
  p_reason text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_msg public.booking_messages%rowtype;
  v_role text;
  v_kind text;
  v_thread uuid;
begin
  select * into v_msg from public.booking_messages where id = p_message_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_msg.booking_id is not null then
    v_kind := 'booking';
    v_thread := v_msg.booking_id;
    v_role := public.booking_thread_role(v_msg.booking_id, p_user_id);
  else
    v_kind := 'inquiry';
    v_thread := v_msg.inquiry_id;
    v_role := public.inquiry_role(v_msg.inquiry_id, p_user_id);
  end if;
  if v_role is null or v_role = 'admin' then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_msg.sender_id = p_user_id then
    return jsonb_build_object('error', 'own_message');
  end if;
  if v_msg.reported_at is null then
    update public.booking_messages
      set reported_at = now(),
          reported_by = p_user_id,
          report_reason = nullif(left(btrim(coalesce(p_reason, '')), 300), '')
      where id = p_message_id;
  end if;
  return jsonb_build_object(
    'ok', true,
    'kind', v_kind,
    'thread_id', v_thread,
    'booking_id', v_msg.booking_id,
    'already', v_msg.reported_at is not null
  );
end;
$$;

revoke all on function public.inquiry_thread(uuid) from public, anon;
revoke all on function public.inquiry_start_info(uuid) from public, anon;
grant execute on function public.inquiry_thread(uuid) to authenticated;
grant execute on function public.inquiry_start_info(uuid) to authenticated;
revoke all on function public.send_inquiry_message(uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.claim_inquiry_recipients(uuid, uuid) from public, anon, authenticated;
grant execute on function public.send_inquiry_message(uuid, uuid, uuid, text, text) to service_role;
grant execute on function public.claim_inquiry_recipients(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- The inbox: both kinds, newest first.
-- ---------------------------------------------------------------------------

drop function if exists public.my_unread_messages();
drop function if exists public.my_message_threads();

create function public.my_message_threads()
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
  with booking_threads as (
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
      and exists (select 1 from public.booking_messages m where m.booking_id = b.id)
      and (
        l.host_id = auth.uid()
        or b.guest_id = auth.uid()
        or exists (select 1 from public.booking_guests bg where bg.booking_id = b.id and bg.user_id = auth.uid())
      )
  ),
  inquiry_threads as (
    select 'inquiry'::text, q.id,
      case when l.host_id = auth.uid() then 'host' else 'asker' end,
      'open'::text,
      l.title, null::timestamptz,
      case when l.host_id = auth.uid() then q.guest_id else l.host_id end,
      r.last_read_at
    from public.listing_inquiries q
    join public.listings l on l.id = q.listing_id
    left join public.listing_inquiry_reads r on r.inquiry_id = q.id and r.user_id = auth.uid()
    where auth.uid() is not null
      and (q.guest_id = auth.uid() or l.host_id = auth.uid())
      and exists (select 1 from public.booking_messages m where m.inquiry_id = q.id)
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
    )
  from threads t
  left join public.users other on other.id = t.other_id
  cross join lateral (
    select m.body, m.image_path, m.created_at, m.sender_id
    from public.booking_messages m
    where (case when t.kind = 'booking' then m.booking_id else m.inquiry_id end) = t.id
    order by m.created_at desc, m.id desc
    limit 1
  ) last_msg
  order by last_msg.created_at desc;
$$;

create function public.my_unread_messages()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(t.unread), 0)::integer from public.my_message_threads() t;
$$;

revoke all on function public.my_message_threads() from public, anon;
revoke all on function public.my_unread_messages() from public, anon;
grant execute on function public.my_message_threads() to authenticated;
grant execute on function public.my_unread_messages() to authenticated;

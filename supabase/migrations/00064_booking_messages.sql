-- Booking messages (DECISIONS.md, 12 December 2026; plan: claude/CHAT_PLAN.md).
--
-- One thread per booking between the host and the guests on that booking
-- (the booker and friends who took a seat, 00050). Opens when the booking is
-- confirmed, read-only once it is cancelled or 3 days after the session ends.
--
-- booking_messages       the messages. No client access: reads go through
--                        booking_thread / my_message_threads, writes through
--                        the booking-messages edge function (it notifies).
-- booking_message_reads  per person per thread: when they last read it and
--                        when we last notified them (at most one email or
--                        Telegram per thread every 15 minutes while unread).
--
-- Admins (users.is_admin) can read any thread, read-only, for disputes and
-- safety reports. Additive only. Safe to run more than once.

create table if not exists public.booking_messages (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  sender_id uuid not null references public.users (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  -- Set when a host sent one message to every booking on a session.
  broadcast_id uuid,
  created_at timestamptz not null default now(),
  reported_at timestamptz,
  reported_by uuid references public.users (id) on delete set null,
  report_reason text check (report_reason is null or char_length(report_reason) <= 300)
);

create index if not exists booking_messages_booking_idx
  on public.booking_messages (booking_id, created_at);
create index if not exists booking_messages_sender_idx
  on public.booking_messages (sender_id, created_at);

create table if not exists public.booking_message_reads (
  booking_id uuid not null references public.bookings (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  last_read_at timestamptz,
  last_notified_at timestamptz,
  primary key (booking_id, user_id)
);

create index if not exists booking_message_reads_user_idx
  on public.booking_message_reads (user_id);

alter table public.booking_messages enable row level security;
alter table public.booking_message_reads enable row level security;
revoke all on table public.booking_messages from public, anon, authenticated;
revoke all on table public.booking_message_reads from public, anon, authenticated;
grant select, insert, update on table public.booking_messages to service_role;
grant select, insert, update on table public.booking_message_reads to service_role;

-- ---------------------------------------------------------------------------
-- Who is in a thread, and what they may do.
-- ---------------------------------------------------------------------------

-- Host, booker and friends with a seat. One row per person (a host who is
-- also on the booking counts once, as host).
create or replace function public.booking_thread_people(p_booking_id uuid)
returns table (user_id uuid, role text)
language sql
stable
security definer
set search_path = public
as $$
  with b as (
    select bk.id, bk.guest_id, l.host_id
    from public.bookings bk
    join public.sessions s on s.id = bk.session_id
    join public.listings l on l.id = s.listing_id
    where bk.id = p_booking_id
  ),
  everyone as (
    select b.host_id as user_id, 'host'::text as role, 1 as rank from b where b.host_id is not null
    union all
    select b.guest_id, 'booker', 2 from b where b.guest_id is not null
    union all
    select bg.user_id, 'companion', 3 from public.booking_guests bg join b on b.id = bg.booking_id
  )
  select distinct on (everyone.user_id) everyone.user_id, everyone.role
  from everyone
  order by everyone.user_id, everyone.rank;
$$;

-- 'host' | 'booker' | 'companion' | 'admin' | null (no access).
create or replace function public.booking_thread_role(p_booking_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select p.role from public.booking_thread_people(p_booking_id) p where p.user_id = p_user_id),
    (
      select 'admin'
      from public.users u
      where u.id = p_user_id and u.is_admin
        and exists (select 1 from public.bookings where id = p_booking_id)
    )
  )
  where p_user_id is not null;
$$;

-- 'open' | 'closed' (read-only) | 'none' (no thread: unpaid or abandoned).
create or replace function public.booking_thread_status(p_booking_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when b.status = 'confirmed'
      and now() < s.starts_at
        + coalesce(s.duration_mins, l.duration_mins, 120) * interval '1 minute'
        + interval '3 days'
      then 'open'
    when b.status = 'confirmed' then 'closed'
    when exists (select 1 from public.booking_messages m where m.booking_id = b.id) then 'closed'
    else 'none'
  end
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  where b.id = p_booking_id;
$$;

revoke all on function public.booking_thread_people(uuid) from public, anon, authenticated;
revoke all on function public.booking_thread_role(uuid, uuid) from public, anon, authenticated;
revoke all on function public.booking_thread_status(uuid) from public, anon, authenticated;
grant execute on function public.booking_thread_people(uuid) to service_role;
grant execute on function public.booking_thread_role(uuid, uuid) to service_role;
grant execute on function public.booking_thread_status(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Reading (signed-in clients).
-- ---------------------------------------------------------------------------

-- One thread with its people and messages. Opening it marks it read for the
-- caller (never for an admin reading it).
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
    insert into public.booking_message_reads (booking_id, user_id, last_read_at)
    values (p_booking_id, v_uid, now())
    on conflict (booking_id, user_id) do update set last_read_at = excluded.last_read_at;
  end if;

  return jsonb_build_object(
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

-- Every thread with at least one message that the caller is in, newest first.
create or replace function public.my_message_threads()
returns table (
  booking_id uuid,
  role text,
  status text,
  listing_title text,
  starts_at timestamptz,
  other_name text,
  other_avatar_url text,
  last_body text,
  last_at timestamptz,
  last_from_me boolean,
  unread integer
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select b.id,
      case when l.host_id = auth.uid() then 'host'
           when b.guest_id = auth.uid() then 'booker'
           else 'companion' end as role,
      l.title, s.starts_at, l.host_id, b.guest_id
    from public.bookings b
    join public.sessions s on s.id = b.session_id
    join public.listings l on l.id = s.listing_id
    where auth.uid() is not null
      and exists (select 1 from public.booking_messages m where m.booking_id = b.id)
      and (
        l.host_id = auth.uid()
        or b.guest_id = auth.uid()
        or exists (
          select 1 from public.booking_guests bg
          where bg.booking_id = b.id and bg.user_id = auth.uid()
        )
      )
  )
  select
    mine.id,
    mine.role,
    public.booking_thread_status(mine.id),
    mine.title,
    mine.starts_at,
    coalesce(nullif(btrim(other.display_name), ''), case when mine.role = 'host' then 'Guest' else 'Host' end),
    other.avatar_url,
    last_msg.body,
    last_msg.created_at,
    last_msg.sender_id = auth.uid(),
    (
      select count(*)::integer
      from public.booking_messages m
      left join public.booking_message_reads r
        on r.booking_id = m.booking_id and r.user_id = auth.uid()
      where m.booking_id = mine.id
        and m.sender_id <> auth.uid()
        and m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)
    )
  from mine
  left join public.users other
    on other.id = case when mine.role = 'host' then mine.guest_id else mine.host_id end
  cross join lateral (
    select m.body, m.created_at, m.sender_id
    from public.booking_messages m
    where m.booking_id = mine.id
    order by m.created_at desc, m.id desc
    limit 1
  ) last_msg
  order by last_msg.created_at desc;
$$;

create or replace function public.my_unread_messages()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(t.unread), 0)::integer from public.my_message_threads() t;
$$;

revoke all on function public.booking_thread(uuid) from public, anon;
revoke all on function public.my_message_threads() from public, anon;
revoke all on function public.my_unread_messages() from public, anon;
grant execute on function public.booking_thread(uuid) to authenticated;
grant execute on function public.my_message_threads() to authenticated;
grant execute on function public.my_unread_messages() to authenticated;

-- ---------------------------------------------------------------------------
-- Writing (booking-messages edge function, service role only).
-- ---------------------------------------------------------------------------

-- Returns {"ok": true, "message": {...}} or {"error": code}. Codes:
-- not_allowed, not_open, closed, empty, too_long, rate_limited.
create or replace function public.send_booking_message(
  p_booking_id uuid,
  p_sender_id uuid,
  p_body text,
  p_broadcast_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := public.booking_thread_role(p_booking_id, p_sender_id);
  v_status text;
  v_body text := btrim(coalesce(p_body, ''));
  v_recent integer;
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
  if char_length(v_body) = 0 then
    return jsonb_build_object('error', 'empty');
  end if;
  if char_length(v_body) > 1000 then
    return jsonb_build_object('error', 'too_long');
  end if;

  -- 30 sends an hour; a broadcast to many bookings counts once.
  if p_broadcast_id is null or not exists (
    select 1 from public.booking_messages where broadcast_id = p_broadcast_id
  ) then
    select count(distinct coalesce(broadcast_id, id)) into v_recent
    from public.booking_messages
    where sender_id = p_sender_id and created_at > now() - interval '1 hour';
    if v_recent >= 30 then
      return jsonb_build_object('error', 'rate_limited');
    end if;
  end if;

  insert into public.booking_messages (booking_id, sender_id, body, broadcast_id)
  values (p_booking_id, p_sender_id, v_body, p_broadcast_id)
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
      'created_at', v_row.created_at,
      'broadcast', v_row.broadcast_id is not null,
      'reported', false
    )
  );
end;
$$;

-- Everyone else in the thread who should hear about a new message now, and
-- marks them notified. Skips anyone notified in the last 15 minutes who has
-- not opened the thread since.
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

-- Returns {"ok": true, "booking_id": ..., "already": bool} or {"error": code}.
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
begin
  select * into v_msg from public.booking_messages where id = p_message_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_role := public.booking_thread_role(v_msg.booking_id, p_user_id);
  if v_role is null or v_role = 'admin' then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_msg.sender_id = p_user_id then
    return jsonb_build_object('error', 'own_message');
  end if;
  if v_msg.reported_at is not null then
    return jsonb_build_object('ok', true, 'booking_id', v_msg.booking_id, 'already', true);
  end if;
  update public.booking_messages
    set reported_at = now(),
        reported_by = p_user_id,
        report_reason = nullif(left(btrim(coalesce(p_reason, '')), 300), '')
    where id = p_message_id;
  return jsonb_build_object('ok', true, 'booking_id', v_msg.booking_id, 'already', false);
end;
$$;

revoke all on function public.send_booking_message(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.claim_message_recipients(uuid, uuid) from public, anon, authenticated;
revoke all on function public.report_booking_message(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.send_booking_message(uuid, uuid, text, uuid) to service_role;
grant execute on function public.claim_message_recipients(uuid, uuid) to service_role;
grant execute on function public.report_booking_message(uuid, uuid, text) to service_role;

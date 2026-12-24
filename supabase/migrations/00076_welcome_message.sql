-- An automatic welcome from the host after someone books (DECISIONS.md,
-- 24 December 2026).
--
-- stripe-webhook calls post_welcome_message after a booking is confirmed and
-- its emails are sent. It adds one message to the booking conversation, from
-- the host: their own words for that listing, or a short hello from TryKai.
--
-- The guest sees it in Messages straight away. The host's inbox stays quiet
-- until a guest replies, and nobody is emailed about it. It doesn't count
-- towards the host's 30 messages an hour.
--
-- listing_welcome_messages  the host's own words, one per listing. Only that
--                           host can read or change them; not on listings, so
--                           an edit never sends the listing back for review.
-- booking_messages.welcome  'auto' (TryKai's words), 'host' (theirs), or null
--                           for a normal message.
--
-- Replaces functions from 00064, 00065 and 00073. Additive. Safe to run more
-- than once.

create table if not exists public.listing_welcome_messages (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  updated_at timestamptz not null default now()
);

alter table public.listing_welcome_messages enable row level security;
revoke all on table public.listing_welcome_messages from public, anon, authenticated;
grant select, insert, update, delete on table public.listing_welcome_messages to authenticated;
grant select on table public.listing_welcome_messages to service_role;

drop policy if exists "Hosts manage their welcome messages" on public.listing_welcome_messages;
create policy "Hosts manage their welcome messages"
  on public.listing_welcome_messages for all to authenticated
  using (exists (select 1 from public.listings l where l.id = listing_id and l.host_id = auth.uid()))
  with check (exists (select 1 from public.listings l where l.id = listing_id and l.host_id = auth.uid()));

alter table public.booking_messages
  add column if not exists welcome text check (welcome in ('auto', 'host'));

-- One welcome per booking, however often Stripe repeats itself.
create unique index if not exists booking_messages_one_welcome_idx
  on public.booking_messages (booking_id) where welcome is not null;

-- True when it added the welcome, false when there was nothing to do.
create or replace function public.post_welcome_message(p_booking_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_host uuid;
  v_guest_name text;
  v_title text;
  v_own text;
begin
  select l.host_id, nullif(btrim(g.display_name), ''), l.title, w.body
    into v_host, v_guest_name, v_title, v_own
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  left join public.users g on g.id = b.guest_id
  left join public.listing_welcome_messages w on w.listing_id = l.id
  where b.id = p_booking_id
    and b.status = 'confirmed'
    and l.host_id is distinct from b.guest_id;

  if v_host is null or public.booking_thread_status(p_booking_id) is distinct from 'open' then
    return false;
  end if;

  insert into public.booking_messages (booking_id, sender_id, body, welcome)
  values (
    p_booking_id,
    v_host,
    coalesce(
      btrim(v_own),
      -- Keep in step with DEFAULT_WELCOME in src/lib/welcomeMessage.js.
      'Hi' || coalesce(' ' || v_guest_name, '') || '! Thanks for booking ' || v_title
        || '. Got a question before the day, or something to share? Just reply here.'
    ),
    case when v_own is null then 'auto' else 'host' end
  )
  on conflict (booking_id) where welcome is not null do nothing;
  return found;
end;
$$;

revoke all on function public.post_welcome_message(uuid) from public, anon, authenticated;
grant execute on function public.post_welcome_message(uuid) to service_role;

-- As 00065, but a welcome is not something the host sent.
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
      where sender_id = p_sender_id and created_at > now() - interval '1 hour' and welcome is null
    ) < 30;
$$;

revoke all on function public.message_send_allowed(uuid, uuid) from public, anon, authenticated;
grant execute on function public.message_send_allowed(uuid, uuid) to service_role;

-- As 00064, but a cancelled booking with only a welcome has no conversation.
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
    when exists (
      select 1 from public.booking_messages m where m.booking_id = b.id and m.welcome is null
    ) then 'closed'
    else 'none'
  end
  from public.bookings b
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  where b.id = p_booking_id;
$$;

revoke all on function public.booking_thread_status(uuid) from public, anon, authenticated;
grant execute on function public.booking_thread_status(uuid) to service_role;

-- As 00073, with "welcome" on each message.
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
          'welcome', m.welcome,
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

revoke all on function public.booking_thread(uuid) from public, anon;
grant execute on function public.booking_thread(uuid) to authenticated;

-- As 00073, but a conversation with only a welcome shows to the guests and not
-- the host, and a welcome is never the host's own last message.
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
        exists (select 1 from public.booking_messages m where m.booking_id = b.id and m.welcome is null)
        -- Only a welcome so far: the guests see it while the booking is open, the host doesn't.
        or (
          l.host_id <> auth.uid()
          and exists (select 1 from public.booking_messages m where m.booking_id = b.id)
          and public.booking_thread_status(b.id) = 'open'
        )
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
       or (t.kind = 'booking' and m.booking_id = t.id and (m.welcome is null or t.role <> 'host'))
       or (t.kind = 'booking' and m.inquiry_id in (select j.inquiry_id from joined j where j.booking_id = t.id))
    order by m.created_at desc, m.id desc
    limit 1
  ) last_msg
  order by last_msg.created_at desc;
$$;

revoke all on function public.my_message_threads() from public, anon;
grant execute on function public.my_message_threads() to authenticated;

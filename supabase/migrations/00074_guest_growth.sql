-- Guest tags, "How did you hear about us?" and growth labels (DECISIONS.md,
-- 24 December 2026).
--
-- guest_growth holds two facts about a person: whether the team knows them
-- (set by an admin on /admin/bookings, Guests) and how they say they found
-- TryKai (one tap after paying). Nothing else is stored: the label on each
-- booking ("organic", "word of mouth" ...) is worked out by the
-- booking_growth_labels view, so changing a tag corrects the whole history.
--
-- Guests can never read their own tag. They reach their answer only through
-- the two functions below.
--
-- set_by and heard_booking_id are plain uuids on purpose: another foreign key
-- to users or bookings would add relationships PostgREST has to choose between.
--
-- Additive. Safe to run more than once.

create table if not exists public.guest_growth (
  user_id uuid primary key references public.users (id) on delete cascade,
  relation text,
  relation_set_by uuid,
  relation_set_at timestamptz,
  heard_from text,
  heard_booking_id uuid,
  heard_at timestamptz,
  heard_dismissed_at timestamptz,
  constraint guest_growth_relation_check
    check (relation is null or relation in ('team', 'known', 'stranger')),
  constraint guest_growth_heard_from_check
    check (heard_from is null or heard_from in ('instagram', 'tiktok', 'google', 'friend', 'host', 'other'))
);

alter table public.guest_growth enable row level security;
revoke all on table public.guest_growth from public, anon, authenticated;
grant select, insert, update on table public.guest_growth to service_role;

comment on table public.guest_growth is
  'Admin tag (team, known, stranger) and the guest''s own "how did you hear" answer. No client access.';

-- ---------------------------------------------------------------------------
-- 1. The one-tap question
-- ---------------------------------------------------------------------------

-- True while the signed-in guest has a confirmed booking and has neither
-- answered nor closed the question. The team is never asked.
create or replace function public.should_ask_heard_about()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.bookings b
      where b.guest_id = auth.uid() and b.status = 'confirmed'
    )
    and not exists (
      select 1 from public.users u
      where u.id = auth.uid() and u.is_admin
    )
    and not exists (
      select 1 from public.guest_growth g
      where g.user_id = auth.uid()
        and (g.heard_from is not null or g.heard_dismissed_at is not null or g.relation = 'team')
    );
$$;

revoke all on function public.should_ask_heard_about() from public, anon;
grant execute on function public.should_ask_heard_about() to authenticated;

-- p_answer null means the guest closed the question. The first answer stands.
create or replace function public.answer_heard_about(p_booking_id uuid, p_answer text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (
    select 1 from public.bookings b
    where b.id = p_booking_id and b.guest_id = v_uid and b.status = 'confirmed'
  ) then
    raise exception 'not_allowed';
  end if;
  if p_answer is not null
    and p_answer not in ('instagram', 'tiktok', 'google', 'friend', 'host', 'other') then
    raise exception 'invalid_answer';
  end if;

  insert into public.guest_growth as g
    (user_id, heard_from, heard_booking_id, heard_at, heard_dismissed_at)
  values (
    v_uid,
    p_answer,
    case when p_answer is not null then p_booking_id end,
    case when p_answer is not null then now() end,
    case when p_answer is null then now() end
  )
  on conflict (user_id) do update
    set heard_from = excluded.heard_from,
        heard_booking_id = excluded.heard_booking_id,
        heard_at = excluded.heard_at,
        heard_dismissed_at = excluded.heard_dismissed_at
    where g.heard_from is null and g.heard_dismissed_at is null;
end;
$$;

revoke all on function public.answer_heard_about(uuid, text) from public, anon;
grant execute on function public.answer_heard_about(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. One label per person per booking. The only home of these rules.
-- ---------------------------------------------------------------------------
--
-- Tag:     the admin's tag, else team for admins, else known for someone who
--          was already a host when they booked. (A guest who becomes a host
--          later keeps their label.)
-- Channel: the guest's answer, else the link they first arrived by.
-- Label:   team and known win. Instagram or TikTok is likely_organic until an
--          admin says "stranger", then organic. A friend on the booking is
--          organic_friend when the booker is organic, else word_of_mouth.

create or replace view public.booking_growth_labels
with (security_invoker = true) as
with people as (
  select b.id as booking_id, b.guest_id as user_id, 'booker'::text as role, b.guest_id as booker_id
  from public.bookings b
  where b.status in ('confirmed', 'cancelled')
  union all
  select b.id, bg.user_id, 'friend', b.guest_id
  from public.booking_guests bg
  join public.bookings b on b.id = bg.booking_id
  where b.status in ('confirmed', 'cancelled') and bg.user_id <> b.guest_id
),
tagged as (
  select
    p.booking_id,
    p.user_id,
    p.role,
    b.status,
    b.created_at as booked_at,
    b.utm_source,
    l.title as listing_title,
    u.display_name,
    u.full_name,
    u.email,
    g.heard_from,
    g.relation is null as relation_is_auto,
    coalesce(
      g.relation,
      case
        when u.is_admin then 'team'
        when exists (
          select 1 from public.listings own
          where own.host_id = p.user_id and own.created_at < b.created_at
        ) then 'known'
      end
    ) as relation,
    case
      when b.utm_source in ('ig', 'instagram', 'instagram.com', 'l.instagram.com') then 'instagram'
      when b.utm_source in ('tiktok', 'tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com') then 'tiktok'
      when b.utm_source ~ '^google(\.|$)'
        or b.utm_source = 'com.google.android.googlequicksearchbox' then 'google'
    end as link_channel,
    -- Instagram stamps utm_source=ig on every bio link, hosts' included. Only
    -- our own links carry the word "instagram" or "tiktok", or trykai_bio.
    coalesce(b.utm_campaign = 'trykai_bio' or b.utm_source in ('instagram', 'tiktok'), false) as link_is_ours
  from people p
  join public.bookings b on b.id = p.booking_id
  join public.users u on u.id = p.user_id
  left join public.guest_growth g on g.user_id = p.user_id
  left join public.sessions s on s.id = b.session_id
  left join public.listings l on l.id = s.listing_id
),
booker_labels as (
  select
    t.*,
    case
      when t.relation in ('team', 'known') then t.relation
      when coalesce(t.heard_from, t.link_channel) in ('instagram', 'tiktok') then
        case when t.relation = 'stranger' then 'organic' else 'likely_organic' end
      when coalesce(t.heard_from, t.link_channel) = 'google' then 'google'
      when t.heard_from = 'friend' then 'word_of_mouth'
      when t.heard_from = 'host' then 'through_host'
      when t.heard_from = 'other' then 'other'
      when t.relation = 'stranger' then 'unknown_source'
      else 'unsorted'
    end as label
  from tagged t
  where t.role = 'booker'
)
select * from booker_labels
union all
select
  t.*,
  case
    when t.relation in ('team', 'known') then t.relation
    when bl.label = 'organic' then 'organic_friend'
    else 'word_of_mouth'
  end as label
from tagged t
join booker_labels bl on bl.booking_id = t.booking_id
where t.role = 'friend';

revoke all on table public.booking_growth_labels from public, anon, authenticated;
grant select on table public.booking_growth_labels to service_role;

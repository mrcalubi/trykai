-- Nudges for hosts whose dates have run out (DECISIONS.md, 25 December 2026).
--
-- The hourly send-reminders job (00037) also asks a host with no dates left to
-- add one. At most two messages each time they run out:
--   day_1  from 24 hours after their last date ended
--   day_7  from 7 days after it ended
-- Then nothing until a new date has come and gone.
--
-- Who gets one:
--   * every date they had has ended (cancelled ones don't count), so a host
--     with any date still to come is left alone, on whichever listing it is
--   * they have an approved, live listing to add a date to
--   * payouts are on (guests can't see dates before that) and they are not
--     suspended
--   * they have not turned these off. Someone who never ticked the box at
--     sign-up has not turned anything off, so they still get them; someone who
--     used an unsubscribe link or the switch in Settings has.
--
-- Each has a cut-off (day 3, day 10), so the first run after this ships does
-- not write to every host who went quiet months ago.
--
-- claim_host_date_nudges() picks and claims in one statement, so two
-- overlapping runs cannot send the same nudge twice. Same rule as 00037 and
-- 00051: claimed, then sent; a failed send is not retried.
--
-- Additive. Safe to run more than once.

-- One row per host and kind: the last time each was sent.
create table if not exists public.host_date_nudges (
  host_id uuid not null references public.users (id) on delete cascade,
  kind text not null check (kind in ('day_1', 'day_7')),
  last_date_ended_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (host_id, kind)
);

comment on table public.host_date_nudges is
  'When a host was last asked to add dates. Written by claim_host_date_nudges(); no client access.';

alter table public.host_date_nudges enable row level security;
revoke all on table public.host_date_nudges from public, anon, authenticated;
grant select on table public.host_date_nudges to service_role;

create or replace function public.claim_host_date_nudges(p_limit integer default 50)
returns table (
  kind text,
  host_id uuid,
  recipient_email text,
  recipient_name text,
  listing_id uuid,          -- the live listing they taught most recently
  listing_title text,
  classes_held integer,     -- same count as "Sessions held" on their profile (00040)
  unsubscribe_token uuid
)
language sql
security definer
set search_path = public
as $$
  with last_dates as (
    -- Past or future: a date still to come puts ended_at in the future, so
    -- that host is not due.
    select
      l.host_id,
      max(s.starts_at + (coalesce(s.duration_mins, l.duration_mins, 120) * interval '1 minute')) as ended_at
    from public.sessions s
    join public.listings l on l.id = s.listing_id
    where s.status is distinct from 'cancelled'
      and l.host_id is not null
    group by l.host_id
  ),
  due as (
    select
      d.host_id,
      d.ended_at,
      case when now() >= d.ended_at + interval '7 days' then 'day_7' else 'day_1' end as kind
    from last_dates d
    where (now() >= d.ended_at + interval '24 hours' and now() < d.ended_at + interval '3 days')
       or (now() >= d.ended_at + interval '7 days' and now() < d.ended_at + interval '10 days')
  ),
  picked as (
    select
      d.host_id,
      d.ended_at,
      d.kind,
      u.email,
      u.display_name,
      u.marketing_token,
      live.id as listing_id,
      live.title
    from due d
    join public.users u on u.id = d.host_id
    join lateral (
      select l.id, l.title
      from public.listings l
      where l.host_id = d.host_id
        and l.is_active
        and l.review_status = 'approved'
      order by (
        select max(s.starts_at)
        from public.sessions s
        where s.listing_id = l.id
          and s.status is distinct from 'cancelled'
      ) desc nulls last, l.created_at desc, l.id
      limit 1
    ) live on true
    where u.email is not null
      and u.stripe_payouts_enabled
      and not coalesce(u.is_suspended, false)
      and not (
        not u.marketing_opt_in
        and coalesce(u.marketing_opt_in_source, '') in ('settings', 'unsubscribe')
      )
      -- Already sent since they ran out.
      and not exists (
        select 1
        from public.host_date_nudges n
        where n.host_id = d.host_id
          and n.kind = d.kind
          and n.sent_at > d.ended_at
      )
    order by d.ended_at
    limit greatest(coalesce(p_limit, 0), 0)
  ),
  claimed as (
    insert into public.host_date_nudges as n (host_id, kind, last_date_ended_at, sent_at)
    select p.host_id, p.kind, p.ended_at, now()
    from picked p
    on conflict (host_id, kind) do update
      set last_date_ended_at = excluded.last_date_ended_at,
          sent_at = excluded.sent_at
      -- A second run waiting on this row sees it was just sent, and gets nothing.
      where n.sent_at <= excluded.last_date_ended_at
    returning n.host_id, n.kind
  )
  select
    p.kind,
    p.host_id,
    p.email,
    p.display_name,
    p.listing_id,
    p.title,
    public.host_sessions_held(p.host_id),
    p.marketing_token
  from picked p
  join claimed c on c.host_id = p.host_id and c.kind = p.kind;
$$;

comment on function public.claim_host_date_nudges(integer) is
  'Claims and returns hosts to ask for new dates (24 hours and 7 days after their last one). service_role only; called by send-reminders.';

revoke all on function public.claim_host_date_nudges(integer) from public, anon, authenticated;
grant execute on function public.claim_host_date_nudges(integer) to service_role;

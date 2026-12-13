-- Web push for new messages (DECISIONS.md, 12 December 2026). One row per
-- browser that turned on notifications in Settings. Sending only happens once
-- VAPID keys are set on the booking-messages function (OPERATIONS.md).
-- Additive. Safe to run more than once.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
revoke all on table public.push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on table public.push_subscriptions to service_role;

-- Save this browser for the signed-in person (a browser moves to whoever
-- turned it on last). At most 10 browsers each; the oldest goes first.
create or replace function public.save_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or p_endpoint is null or p_endpoint not like 'https://%' then
    return false;
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
  delete from public.push_subscriptions
  where id in (
    select id from public.push_subscriptions
    where user_id = auth.uid()
    order by created_at desc
    offset 10
  );
  return true;
end;
$$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns boolean
language sql
security definer
set search_path = public
as $$
  with gone as (
    delete from public.push_subscriptions
    where endpoint = p_endpoint and user_id = auth.uid()
    returning 1
  )
  select exists (select 1 from gone);
$$;

revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke all on function public.delete_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.delete_push_subscription(text) to authenticated;

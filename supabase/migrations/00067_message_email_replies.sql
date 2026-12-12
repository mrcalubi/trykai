-- Reply to a message by email (DECISIONS.md, 12 December 2026). Each person
-- gets their own reply address per conversation, r-<token>@<reply domain>,
-- used as the reply-to on message emails once MESSAGE_REPLY_DOMAIN is set.
-- The message-email-reply function receives Resend's email.received webhook,
-- checks the token and that the email came from that person's address, and
-- posts the reply. Service role only. Additive. Safe to run more than once.

create table if not exists public.message_reply_tokens (
  token text primary key check (token ~ '^[a-z0-9]{20}$'),
  kind text not null check (kind in ('booking', 'inquiry')),
  thread_id uuid not null,
  user_id uuid not null references public.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (kind, thread_id, user_id)
);

-- Resend delivers webhooks at least once: an email is posted only the first time.
create table if not exists public.message_inbound_emails (
  email_id text primary key,
  received_at timestamptz not null default now(),
  outcome text
);

alter table public.message_reply_tokens enable row level security;
alter table public.message_inbound_emails enable row level security;
revoke all on table public.message_reply_tokens from public, anon, authenticated;
revoke all on table public.message_inbound_emails from public, anon, authenticated;
grant select, insert, update on table public.message_reply_tokens to service_role;
grant select, insert, update on table public.message_inbound_emails to service_role;

create or replace function public.message_reply_token(p_kind text, p_thread_id uuid, p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
begin
  select token into v_token from public.message_reply_tokens
    where kind = p_kind and thread_id = p_thread_id and user_id = p_user_id;
  if v_token is not null then
    return v_token;
  end if;
  v_token := substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 20);
  insert into public.message_reply_tokens (token, kind, thread_id, user_id)
  values (v_token, p_kind, p_thread_id, p_user_id)
  on conflict (kind, thread_id, user_id) do nothing;
  select token into v_token from public.message_reply_tokens
    where kind = p_kind and thread_id = p_thread_id and user_id = p_user_id;
  return v_token;
end;
$$;

revoke all on function public.message_reply_token(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.message_reply_token(text, uuid, uuid) to service_role;

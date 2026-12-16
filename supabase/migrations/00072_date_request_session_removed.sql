-- A date request stops counting as accepted once its date is removed
-- (bug fix, 16 December 2026; date requests are 00070).
--
-- Accepting a request opens a session (accept_date_request). If the host then
-- removed that date (delete_empty_session marks it cancelled), the request
-- stayed 'accepted', so the listing page kept saying "<host> said yes" with a
-- Book button for a date that was gone. Now, when a session is cancelled or
-- deleted, every request it answered goes back to 'declined', and the guest
-- sees "<host> can't make those times" with a way to suggest others. 'held'
-- (00033) is not removal: it is temporary and the request stays accepted.
--
-- Covers every way a date goes: Remove on Hosting, a host cancelling a date
-- with bookings, an admin, or a hard delete. Requests already left accepted on
-- a removed date are put right below.
--
-- Safe to run more than once.

create or replace function public.date_requests_on_session_removed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  update public.date_requests
  set status = 'declined',
      responded_at = now(),
      updated_at = now()
  where session_id = v_session
    and status = 'accepted';
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public.date_requests_on_session_removed() from public, anon, authenticated;

drop trigger if exists date_requests_session_cancelled on public.sessions;
create trigger date_requests_session_cancelled
  after update of status on public.sessions
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function public.date_requests_on_session_removed();

-- Before, so the request still points at the session (the foreign key then
-- sets session_id to null).
drop trigger if exists date_requests_session_deleted on public.sessions;
create trigger date_requests_session_deleted
  before delete on public.sessions
  for each row
  execute function public.date_requests_on_session_removed();

-- Requests accepted onto a date that has already been removed.
update public.date_requests r
set status = 'declined',
    responded_at = now(),
    updated_at = now()
where r.status = 'accepted'
  and (
    r.session_id is null
    or exists (
      select 1
      from public.sessions s
      where s.id = r.session_id
        and s.status = 'cancelled'
    )
  );

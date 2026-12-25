-- Host date nudges check. Run in the staging SQL Editor after 00077.
--
-- begin … rollback so nothing is kept and nothing is sent (this only calls the
-- database function; send-reminders does the sending). "ROLLBACK" with no
-- error means every check passed.

begin;

do $$
declare
  v_area text;
  v_id uuid;
  v_listing uuid;
  v_live uuid := gen_random_uuid();
  v_guest uuid := gen_random_uuid();
  v_got text;
  v_row record;
  c record;
begin
  select name into v_area from public.planning_areas limit 1;
  create temp table hn_hosts (name text primary key, id uuid, listing_id uuid) on commit drop;

  insert into public.users (id, full_name, email, display_name)
  values (v_guest, 'HN Guest', 'hn-guest-' || v_guest || '@trykai.test', 'HN Guest');

  -- One host each, with one 60-minute date that ended this long ago.
  for c in
    select * from (values
      ('just_ended',   interval '23 hours'),
      ('day_1',        interval '25 hours'),
      ('unbooked',     interval '30 hours'),
      ('more_dates',   interval '25 hours'),
      ('date_removed', interval '25 hours'),
      ('between',      interval '5 days'),
      ('day_7',        interval '7 days 1 hour'),
      ('long_gone',    interval '11 days'),
      ('never_ticked', interval '25 hours'),
      ('settings_off', interval '25 hours'),
      ('unsubscribed', interval '7 days 1 hour'),
      ('suspended',    interval '25 hours'),
      ('no_payouts',   interval '25 hours'),
      ('hidden',       interval '25 hours'),
      ('in_review',    interval '25 hours')
    ) as t (name, ended_ago)
  loop
    v_id := gen_random_uuid();
    v_listing := gen_random_uuid();
    insert into hn_hosts values (c.name, v_id, v_listing);
    insert into public.users (id, full_name, email, display_name, is_host)
    values (v_id, 'HN ' || c.name, 'hn-' || v_id || '@trykai.test', 'HN ' || c.name, true);
    update public.users
    set stripe_payouts_enabled = c.name <> 'no_payouts',
        is_suspended = c.name = 'suspended',
        marketing_opt_in = c.name not in ('never_ticked', 'settings_off'),
        marketing_opt_in_source = case c.name when 'settings_off' then 'settings' else 'signup' end
    where id = v_id;
    insert into public.listings (
      id, host_id, title, description, category, price_per_person, max_guests, duration_mins,
      area, review_status, is_active, full_address
    ) values (
      v_listing, v_id, 'HN ' || c.name, 'A session used only inside this rollback.', 'Food', 2500, 6, 60,
      v_area, case c.name when 'in_review' then 'pending' else 'approved' end, c.name <> 'hidden', 'Blk 1 Check Street'
    );
    insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
    values (v_listing, now() - c.ended_ago - interval '1 hour', 60, 6, 6, 'open');
  end loop;

  insert into public.bookings (session_id, guest_id, guests_count, total_amount, platform_fee, status)
  select s.id, v_guest, 1, 2500, 300, 'confirmed'
  from public.sessions s
  join hn_hosts h on h.listing_id = s.listing_id
  where h.name in ('day_1', 'day_7');

  -- A date still to come on another listing, even one nobody can see yet.
  insert into public.listings (
    id, host_id, title, description, category, price_per_person, max_guests, duration_mins,
    area, review_status, is_active, full_address
  )
  select v_live, h.id, 'HN second', 'A session used only inside this rollback.', 'Food', 2500, 6, 60,
    v_area, 'pending', true, 'Blk 1 Check Street'
  from hn_hosts h where h.name = 'more_dates';
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
  values (v_live, now() + interval '5 days', 60, 6, 6, 'open');
  -- A date to come that was removed does not count.
  insert into public.sessions (listing_id, starts_at, duration_mins, spots_total, spots_remaining, status)
  select h.listing_id, now() + interval '5 days', 60, 6, 6, 'cancelled'
  from hn_hosts h where h.name = 'date_removed';

  -- The real unsubscribe link turns nudges off.
  if not (
    select public.unsubscribe_marketing(u.marketing_token)
    from public.users u join hn_hosts h on h.id = u.id where h.name = 'unsubscribed'
  ) then
    raise exception 'unsubscribe link did not work';
  end if;

  -- ---- Clients cannot call it or read the table. ----
  if has_function_privilege('authenticated', 'public.claim_host_date_nudges(integer)', 'execute')
    or has_function_privilege('anon', 'public.claim_host_date_nudges(integer)', 'execute')
    or has_table_privilege('authenticated', 'public.host_date_nudges', 'select')
    or has_table_privilege('anon', 'public.host_date_nudges', 'select') then
    raise exception 'clients must not reach host date nudges';
  end if;

  if exists (select 1 from public.claim_host_date_nudges(0)) then
    raise exception 'limit 0 should claim nothing';
  end if;

  -- ---- Exactly the right hosts, with the right message. ----
  create temp table hn_out on commit drop as
    select h.name, n.* from public.claim_host_date_nudges(100000) n join hn_hosts h on h.id = n.host_id;
  select string_agg(name || '=' || kind, ' ' order by name) into v_got from hn_out;
  if v_got is distinct from 'date_removed=day_1 day_1=day_1 day_7=day_7 never_ticked=day_1 unbooked=day_1' then
    raise exception 'wrong hosts: %', v_got;
  end if;

  select o.*, h.listing_id as own_listing, u.marketing_token, u.email into v_row
  from hn_out o join hn_hosts h on h.name = o.name join public.users u on u.id = o.host_id
  where o.name = 'day_1';
  if v_row.classes_held <> 1 or v_row.listing_id <> v_row.own_listing or v_row.listing_title <> 'HN day_1'
    or v_row.recipient_name <> 'HN day_1' or v_row.recipient_email <> v_row.email
    or v_row.unsubscribe_token <> v_row.marketing_token then
    raise exception 'wrong details: %', v_row;
  end if;
  if (select classes_held from hn_out where name = 'unbooked') <> 0 then
    raise exception 'a date nobody booked is not a class held';
  end if;

  -- ---- Nothing twice, until a new date has come and gone. ----
  if exists (select 1 from public.claim_host_date_nudges(100000) n join hn_hosts h on h.id = n.host_id) then
    raise exception 'a second run should claim nothing';
  end if;
  update public.host_date_nudges n set sent_at = now() - interval '26 hours'
  from hn_hosts h where h.id = n.host_id and h.name = 'day_1';
  select string_agg(h.name || '=' || n.kind, ' ') into v_got
  from public.claim_host_date_nudges(100000) n join hn_hosts h on h.id = n.host_id;
  if v_got is distinct from 'day_1=day_1' then
    raise exception 'a nudge from before the last date should not block the next one: %', v_got;
  end if;

  raise notice 'host date nudges check passed';
end $$;

rollback;

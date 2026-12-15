-- Hosts choose whether a listing takes date requests (DECISIONS.md,
-- 16 December 2026). Date requests are 00070.
--
-- listings.accepts_date_requests, on by default so every listing keeps
-- working as it does today. Public like booking_cutoff_hours: the listing
-- page needs it to show or hide "Suggest a time". The host sets it on Create
-- and Edit listing. Changing it does not send an approved listing back for
-- review (guard_listing_review only compares the content tuple from 00038).
--
-- When it is off the date-requests Edge Function refuses new requests.
-- Requests already sent stay: the host still sees and answers them on
-- Hosting, and the guest can still see or cancel theirs.
--
-- Additive. Safe to run more than once.

alter table public.listings
  add column if not exists accepts_date_requests boolean not null default true;

comment on column public.listings.accepts_date_requests is
  'Guests may suggest dates and times for this listing (00070). Set by the host.';

grant select (accepts_date_requests) on table public.listings to anon, authenticated;
grant update (accepts_date_requests) on table public.listings to authenticated;

-- Review avatars and reply emails.
--
-- 1. reviews_for_host and reviews_for_listing (00048) sent only the
--    reviewer's display name in `users`, so review cards always fell back to
--    the initial. They now send avatar_url too. Same return types, so this is
--    create or replace and the grants stay as they were.
--
-- 2. review_replies.guest_notified_at: when the guest was emailed about the
--    host's reply (review-reply-email function). Claimed before the send so a
--    repeat call, or an edit, sends nothing.
--
-- Additive. Safe to run more than once.

create or replace function public.reviews_for_host(p_host_id uuid)
returns table (
  id uuid,
  reviewer_id uuid,
  rating integer,
  comment text,
  created_at timestamptz,
  listing_title text,
  photo_paths text[],
  users jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.id,
    r.reviewer_id,
    r.rating,
    r.comment,
    r.created_at,
    l.title as listing_title,
    r.photo_paths,
    jsonb_build_object('full_name', u.display_name, 'avatar_url', u.avatar_url) as users
  from public.reviews r
  join public.bookings b on b.id = r.booking_id
  join public.sessions s on s.id = b.session_id
  join public.listings l on l.id = s.listing_id
  left join public.users u on u.id = r.reviewer_id
  where r.reviewee_id = p_host_id
    and r.role = 'guest'
    and l.host_id = p_host_id
    and public.review_is_public(r)
  order by r.created_at desc;
$$;

create or replace function public.reviews_for_listing(p_listing_id uuid)
returns table (
  id uuid,
  reviewer_id uuid,
  rating integer,
  comment text,
  created_at timestamptz,
  photo_paths text[],
  users jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.id,
    r.reviewer_id,
    r.rating,
    r.comment,
    r.created_at,
    r.photo_paths,
    jsonb_build_object('full_name', u.display_name, 'avatar_url', u.avatar_url) as users
  from public.reviews r
  join public.bookings b on b.id = r.booking_id
  join public.sessions s on s.id = b.session_id
  left join public.users u on u.id = r.reviewer_id
  where s.listing_id = p_listing_id
    and r.role = 'guest'
    and public.review_is_public(r)
  order by r.created_at desc;
$$;

alter table public.review_replies
  add column if not exists guest_notified_at timestamptz;

comment on column public.review_replies.guest_notified_at is
  'When the guest was emailed about this reply. Set once, before the send (review-reply-email).';

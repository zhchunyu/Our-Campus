-- Read-only. Run with the project SQL editor, never an app-side service key.
-- Cohort: retained notices created in the past 24 hours. No bodies, IDs or tokens.
-- Current device state and retained provider receipts are not handset delivery evidence.
with settings as (
  select now() as checked_at, now() - interval '24 hours' as since
), inputs as (
  select count(*) as posts_24h,
         count(p.id) as cross_author_replies_24h
  from public.hall_messages m
  left join public.hall_messages p on p.id = m.reply_to and p.region_id = m.region_id
     and p.deleted_at is null and p.author_id <> m.author_id
  where m.deleted_at is null and m.created_at >= (select since from settings)
), kinds(kind) as (
  values ('hall-reply'), ('hall-message'), ('hall-match')
), active as (
  select distinct user_id from public.campus_push_devices
  where provider = 'getui' and enabled and updated_at >= now() - interval '90 days'
), recent as (
  select n.type, n.id, n.read_at, j.status, a.user_id is not null as device_now,
         r.devices_accepted
  from public.notifications n
  join kinds k on n.type = k.kind
  left join active a on a.user_id = n.recipient_id
  left join campus_private.information_jobs j on j.kind = 'push' and j.target_id = n.id
  cross join lateral (
    select count(*) as devices_accepted from public.campus_push_receipts p
    where p.notification_id = n.id and p.provider_result = 'accepted'
  ) r
  where n.created_at >= (select since from settings)
)
select (select checked_at from settings) as checked_at, k.kind,
       (select posts_24h from inputs) as visible_hall_posts_24h,
       (select cross_author_replies_24h from inputs) as cross_author_replies_24h,
       (select count(*) from public.campus_subscriptions where kind = 'hall-message') as region_subscriptions_now,
       (select count(*) from public.campus_ai_reminder_preferences where enabled) as ai_opt_ins_now,
       (select count(*) from active) as accounts_with_active_device_now,
       count(r.id) as notices_24h,
       count(r.id) filter (where r.read_at is null) as unread,
       count(r.id) filter (where not r.device_now) as no_current_device,
       count(r.id) filter (where r.status is null) as no_retained_push_job,
       count(r.id) filter (where r.status in ('ready','running','retry')) as pending_jobs,
       count(r.id) filter (where r.status = 'cancelled') as cancelled_jobs,
       count(r.id) filter (where r.status = 'failed') as failed_jobs,
       count(r.id) filter (where r.status = 'done') as completed_jobs,
       count(r.id) filter (where r.status = 'done' and r.devices_accepted = 0) as completed_without_receipt,
       count(r.id) filter (where r.devices_accepted > 0) as notices_with_receipt,
       coalesce(sum(r.devices_accepted), 0) as accepted_device_notice_pairs
from kinds k left join recent r on r.type = k.kind
group by k.kind order by k.kind;

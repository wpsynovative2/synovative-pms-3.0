-- 0027_website_statuses.sql
--
-- Two more website statuses, for sites not yet live: "Under development" and
-- "Waiting for client response". websites_status_check is re-made with them.
--
-- A site in either is still Synovative's to look after, so its renewal is
-- chased as an Active one's is: a domain bought when a build starts lapses all
-- the same if the build runs long. notify_website_renewals() now skips only
-- Off-boarded sites, and websites_renewal_idx covers the same rows. The
-- function is otherwise as before.
--
-- Run this before anyone picks one of the new statuses: until then the
-- database refuses it.
--
-- Mirrors WebsiteStatus / WEBSITE_STATUSES in lib/types.ts and the status
-- filter, badges and Status field on the Websites page.

alter table websites drop constraint websites_status_check;

alter table websites
  add constraint websites_status_check
  check (status = any (array[
    'Active', 'Under development', 'Waiting for client response', 'Off-boarded'
  ]));

comment on column websites.status is
  'Active, Under development, Waiting for client response or Off-boarded. Renewal is chased for every status but Off-boarded.';

drop index websites_renewal_idx;
create index websites_renewal_idx on websites (renewal_due) where (status <> 'Off-boarded');

create or replace function notify_website_renewals()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_count integer;
begin
  with due as (
    select w.*, w.renewal_due - ist_today() as days_left
      from websites w
     -- Every site Synovative still looks after, built or not (0027).
     where w.status <> 'Off-boarded'
       and w.renewal_due is not null
       -- Only what Synovative pays for; a client renewing their own needs no chasing.
       and (w.synovative_domain or w.synovative_hosting)
  ),
  picked as (
    select * from due
     where days_left in (30, 15, 7, 1, 0)
        or (days_left < 0 and days_left >= -180 and (-days_left) % 7 = 0)
  ),
  people as (
    select p.id from profiles p
     where p.active
       and (
         p.role in ('super_admin', 'admin')
         or exists (
           select 1 from profile_departments pd
            where pd.profile_id = p.id
              and pd.department in (
                'Website Developers', 'Accounts & Finance', 'Business Development Executives'
              )
         )
       )
  ),
  inserted as (
    insert into notifications (profile_id, type, title, body, href)
    select people.id,
           'website_renewal',
           case
             when s.days_left < 0 then 'Website renewal overdue'
             when s.days_left = 0 then 'Website renewal due today'
             when s.days_left = 1 then 'Website renewal tomorrow'
             else 'Website renewal in ' || s.days_left || ' days'
           end,
           s.name || coalesce(nullif(' (' || s.url || ')', ' ()'), '') ||
           case when s.days_left < 0 then ' was due on ' else ' renews on ' end ||
           to_char(s.renewal_due, 'FMDD Mon YYYY') || ' - ' ||
           case
             when s.synovative_domain and s.synovative_hosting then 'domain and hosting'
             when s.synovative_domain then 'domain'
             else 'hosting'
           end || '.',
           '/websites?site=' || s.id
      from picked s
     cross join people
     where not exists (
       select 1 from notifications n
        where n.profile_id = people.id
          and n.type = 'website_renewal'
          and n.href = '/websites?site=' || s.id
          and n.created_at >= current_date
     )
    returning 1
  )
  select count(*) into v_count from inserted;
  return v_count;
end;
$function$;

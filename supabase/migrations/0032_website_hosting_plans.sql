-- 0032_website_hosting_plans.sql
--
-- Hosting plan is a fixed list. It was free text, so one account collected
-- several names ("business hosting 1", "Business Web Hosting: 1", "bussiness
-- hosting 2"). The website form now offers only Synovative's four accounts and
-- the client's own, and this puts the sites already there on the same names:
--
--   business (web) hosting 1         -> Synovative web hosting 1
--   business (web) hosting 2         -> Synovative web hosting 2
--   the claude.synovative account    -> Vercel claude.synovative
--   the wp.synovative2 account       -> Vercel wp.synovative2
--   Raajlaxmi own hosting,
--   Adwise solution                  -> Client owns
--   no plan, hosting not held by us  -> Client owns
--
-- "Client owns" means Synovative does not hold the hosting, so those sites have
-- synovative_hosting turned off and their hosting is no longer chased for
-- renewal. Adwise solution says where the hosting is, so it is kept as the
-- hosting provider (0026), or in the notes when a provider is already there.
-- The other plans leave synovative_hosting as it was.
--
-- Any other name is left alone: the form shows it until a listed plan is
-- picked. There is no check constraint for the same reason; the form is what
-- holds to the list. It also requires where a client-held domain or hosting is,
-- and the login of hosting the client owns - not enforced here, since sites
-- already saved may have neither.
--
-- Safe to run before or after the app is deployed, and to run again.
--
-- Mirrors WEBSITE_HOSTING_PLANS / CLIENT_OWNS_HOSTING in lib/types.ts and
-- WebsiteFormModal.

with named as (
  select id, lower(btrim(regexp_replace(hosting_plan, '\s+', ' ', 'g'))) as plan
    from websites
),
mapped as (
  select n.id,
         n.plan = 'adwise solution' as is_adwise,
         case
           when n.plan ~ '^bus+iness (web )?hosting ?:? ?1$' then 'Synovative web hosting 1'
           when n.plan ~ '^bus+iness (web )?hosting ?:? ?2$' then 'Synovative web hosting 2'
           when n.plan like 'claude.synovative@%'            then 'Vercel claude.synovative'
           when n.plan like 'wp.synovative2@%'               then 'Vercel wp.synovative2'
           when n.plan in ('raajlaxmi own hosting', 'adwise solution') then 'Client owns'
           when n.plan = '' and not w.synovative_hosting     then 'Client owns'
         end as new_plan
    from named n
    join websites w on w.id = n.id
)
update websites w
   set hosting_plan       = m.new_plan,
       synovative_hosting = w.synovative_hosting and m.new_plan <> 'Client owns',
       hosting_provider   = case
         when m.is_adwise and w.hosting_provider = '' then 'Adwise solution'
         else w.hosting_provider
       end,
       notes              = case
         when m.is_adwise and w.hosting_provider not in ('', 'Adwise solution')
           then concat_ws(E'\n', nullif(w.notes, ''), 'Hosting plan was: Adwise solution')
         else w.notes
       end
  from mapped m
 where m.id = w.id
   and m.new_plan is not null;

comment on column websites.hosting_plan is
  'One of Synovative''s hosting accounts, or ''Client owns''; empty when not set. The list is WEBSITE_HOSTING_PLANS in the app (0032).';

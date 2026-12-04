-- 0025_website_builds.sql
--
-- What a website is built with is no longer a fixed list. The form offers
-- WordPress, Next.js and Plain code, every technology already saved on a site,
-- and lets a new one be typed; websites.built_with stores the name as written.
-- The old check (WordPress / Plain code / Other) is replaced by one that only
-- asks for a name of sensible length. Rows saved as "Other" keep it, and it
-- stays on offer while any site uses it.
--
-- Run this before anyone saves a site with a technology outside the old three:
-- until then the database refuses it.
--
-- Mirrors WEBSITE_BUILDS / websiteBuildOptions in lib/types.ts and the Built
-- with field in WebsiteFormModal.

alter table websites drop constraint websites_built_with_check;

alter table websites
  add constraint websites_built_with_check
  check (char_length(btrim(built_with)) between 1 and 60);

comment on column websites.built_with is
  'What the site is built with: WordPress, Next.js, Plain code, or any name typed in the form.';

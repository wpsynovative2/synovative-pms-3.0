-- 0026_website_providers.sql
--
-- Where a client-held domain or hosting comes from. When Synovative does not
-- hold the domain (or the hosting), the website form asks who it is with -
-- GoDaddy, Hostinger, ... - and keeps it here; it is cleared when Synovative
-- takes it over. Readable by whoever can see the site, like the rest of the
-- row: it is not a secret.
--
-- The login ID and password asked for beside it are not stored here. They are
-- an ordinary row in website_credentials ("Domain registrar" / "Hosting"), so
-- the password stays unselectable, every reveal is logged, and only
-- can_see_website_passwords() may write it, as for any other login.
--
-- Safe to run after the app is deployed: a new site with no provider leaves
-- the columns out, and an edit names them only when they change.
--
-- Mirrors Website.domainProvider / hostingProvider, WEBSITE_PROVIDERS and the
-- client-held fields in WebsiteFormModal.

alter table websites
  add column domain_provider  text not null default '',
  add column hosting_provider text not null default '';

comment on column websites.domain_provider is
  'Where the client''s domain is registered, when Synovative does not hold it.';
comment on column websites.hosting_provider is
  'Where the client''s hosting is, when Synovative does not hold it.';

-- 0029_website_enquiry_sheet.sql
--
-- Where a site's enquiry forms deliver: the Google Sheet each submission is
-- written to. The website form asks for it and the drawer links to it, so
-- whoever follows up leads, or fixes a form that has stopped delivering, finds
-- the sheet from the site rather than by asking around.
--
-- Readable by whoever can see the site, like the rest of the row: it is a
-- link, and who may open the sheet is still decided by its Google sharing.
-- The form takes only a Google Sheets link; the database asks only for an
-- https address of sensible length, so Google changing its URLs never needs a
-- migration.
--
-- Safe to run after the app is deployed: a new site with no sheet leaves the
-- column out, and an edit names it only when it changes.
--
-- Mirrors Website.enquirySheetUrl / isGoogleSheetUrl in lib/types.ts and the
-- Enquiry form sheet field in WebsiteFormModal.

alter table websites
  add column enquiry_sheet_url text not null default '',
  add constraint websites_enquiry_sheet_url_check
    check (
      enquiry_sheet_url = ''
      or (enquiry_sheet_url ~* '^https://' and char_length(enquiry_sheet_url) <= 2000)
    );

comment on column websites.enquiry_sheet_url is
  'The Google Sheet the site''s enquiry forms deliver to; empty when not set.';

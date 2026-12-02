-- 0024_admin_invoice_links.sql
--
-- Admins tie an invoice to the projects and individual tasks it bills for.
-- can_link_invoices() is can_manage_invoices() (Super Admin, Accounts &
-- Finance) and Admin; only invoice_links is written by it. Syncing, fetching,
-- refetching and deleting invoices, and payment follow-ups, stay with
-- can_manage_invoices() (0009, 0011).
--
-- Mirrors canLinkInvoices.

create or replace function can_link_invoices()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select can_manage_invoices() or coalesce(auth_role() = 'admin', false);
$function$;

revoke all on function can_link_invoices() from public, anon;
grant execute on function can_link_invoices() to authenticated;

drop policy invoice_links_write on invoice_links;
create policy invoice_links_write on invoice_links for all to authenticated
  using ((select can_link_invoices()))
  with check ((select can_link_invoices()));

notify pgrst, 'reload schema';

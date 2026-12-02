-- 0023_project_cancel_reason.sql
--
-- Cancelling a project asks why. projects.cancel_reason is required to move a
-- project to Cancelled (guard_cancel_reason) and cannot be blanked while it is
-- Cancelled; leaving Cancelled clears it, and the change log keeps what it
-- said. Projects cancelled before this have none and need none. A session with
-- no user (the SQL editor) is not asked.
--
-- Deploy the app first. An older one sends no reason, so cancelling there is
-- refused once this has run.
--
-- Mirrors Project.cancelReason and the Status field in ProjectFormModal.

alter table projects add column cancel_reason text not null default '';

create or replace function guard_cancel_reason()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  new.cancel_reason := btrim(coalesce(new.cancel_reason, ''));
  if new.status <> 'Cancelled' then
    new.cancel_reason := '';
    return new;
  end if;
  if new.cancel_reason <> '' or auth.uid() is null then
    return new;
  end if;
  -- Nested so OLD is never read on insert.
  if tg_op = 'UPDATE' then
    if old.status = 'Cancelled' and old.cancel_reason = '' then
      return new;
    end if;
  end if;
  raise exception 'Give a reason for cancelling the project.' using errcode = '22023';
end;
$function$;

create trigger projects_guard_cancel_reason
  before insert or update of status, cancel_reason on projects
  for each row execute function guard_cancel_reason();

notify pgrst, 'reload schema';

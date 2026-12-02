-- 0022_project_completion.sql
--
-- A project completes itself.
--
-- 1. An Active project becomes Completed once every task in it is approved:
--    when the last open one is approved, deleted or moved to another project.
-- 2. A Completed project goes back to Active when an open task comes into it:
--    one is added, moved in, or taken back off Approved.
--
-- Only those events move it, so a status someone picks by hand stays until the
-- next one. On Hold, Cancelled and Archived projects, repeating projects
-- (blueprints) and projects with no tasks are left alone. The change log shows
-- it as a change by whoever approved or added the task.
--
-- Mirrors followTaskCompletion in lib/completion.ts.

create or replace function follow_task_completion()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_reopen   uuid;
  v_complete uuid;
begin
  -- Nested so OLD and NEW are only read where they exist.
  if tg_op = 'INSERT' then
    if new.status <> 'Approved' then
      v_reopen := new.project_id;
    end if;
  elsif tg_op = 'DELETE' then
    if old.status <> 'Approved' then
      v_complete := old.project_id;
    end if;
  else
    if new.status <> 'Approved'
       and (old.status = 'Approved' or new.project_id is distinct from old.project_id) then
      v_reopen := new.project_id;
    end if;
    if old.status <> 'Approved'
       and (new.status = 'Approved' or new.project_id is distinct from old.project_id) then
      v_complete := old.project_id;
    end if;
  end if;

  -- The project row is locked before it is judged: two last tasks approved at
  -- once, or one approved while another is added, go one after the other and
  -- the second sees what the first did.
  if v_reopen is not null then
    perform 1 from projects where id = v_reopen for no key update;
    update projects set status = 'Active'
     where id = v_reopen and status = 'Completed' and recurrence is null;
  end if;

  if v_complete is not null then
    perform 1 from projects where id = v_complete for no key update;
    update projects set status = 'Completed'
     where id = v_complete and status = 'Active' and recurrence is null
       and exists (select 1 from tasks where project_id = v_complete)
       and not exists (
             select 1 from tasks where project_id = v_complete and status <> 'Approved');
  end if;
  return null;
end;
$function$;

revoke all on function follow_task_completion() from public, anon, authenticated;

create trigger tasks_project_completion
  after insert or delete or update of status, project_id on tasks
  for each row execute function follow_task_completion();

/* ------------------------------------------------------------- catch up */

-- Projects already finished when this runs. The change log shows each as a
-- change by System.
update projects p set status = 'Completed'
 where p.status = 'Active' and p.recurrence is null
   and exists (select 1 from tasks t where t.project_id = p.id)
   and not exists (
         select 1 from tasks t where t.project_id = p.id and t.status <> 'Approved');

notify pgrst, 'reload schema';

-- 0021_drop_planning_status.sql
--
-- A project no longer has a Planning status: it is Active from the start.
--
-- Every project in Planning becomes Active, the column defaults to Active, and
-- a repeat of a Completed, Cancelled or Archived project starts Active
-- (make_project_occurrence, otherwise as 0004).
--
-- Postgres cannot drop an enum value, so the type is made again without it. The
-- rows are converted as the column changes type, so no row trigger fires and
-- nothing is written to the change log. Which projects were in Planning is not
-- kept.
--
-- Deploy the app first. An older one still sends 'Planning' for a new project,
-- which is refused once this has run.
--
-- Mirrors ProjectStatus / PROJECT_STATUSES in lib.

alter table projects alter column status drop default;

alter type project_status rename to project_status_old;

create type project_status as enum (
  'Active',
  'On Hold',
  'Completed',
  'Cancelled',
  'Archived'
);

alter table projects
  alter column status type project_status
  using (case status::text when 'Planning' then 'Active' else status::text end)::project_status;

alter table projects alter column status set default 'Active';

drop type project_status_old;

-- One copy of a repeating project: the project, its services, members, tasks
-- and their dependencies. p_day is the date the rule produced (series_date),
-- p_start the day the copy starts.
create or replace function make_project_occurrence(p_source_id uuid, p_day date, p_index integer, p_start date, p_name text, p_notify boolean)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  src        projects%rowtype;
  t          record;
  v_shift    integer;
  v_deadline date;
  v_due      date;
  v_tstart   date;
  v_new      uuid;
  v_task     uuid;
  -- Blueprint task id -> the id of its copy in this occurrence.
  v_copies   jsonb := '{}'::jsonb;
begin
  select * into src from projects where id = p_source_id;
  v_shift    := p_start - src.start_date;
  v_deadline := greatest(src.deadline + v_shift, p_start);

  insert into projects (
    name, color, client_name, start_date, deadline, description, status,
    priority, leader_id, created_by, company_id, client_id, property_id,
    series_source_id, series_index, series_date, step_by_step
  ) values (
    p_name, src.color, src.client_name, p_start, v_deadline, src.description,
    case when src.status in ('Completed', 'Cancelled', 'Archived')
         then 'Active'::project_status else src.status end,
    src.priority, src.leader_id, src.created_by,
    src.company_id, src.client_id, src.property_id,
    src.id, p_index, p_day, src.step_by_step
  ) returning id into v_new;

  insert into project_services (project_id, service)
    select v_new, service from project_services where project_id = src.id;
  insert into project_members (project_id, profile_id)
    select v_new, profile_id from project_members where project_id = src.id;

  -- Same tasks and assignees, fresh state, creation order kept (§9.2). A
  -- content task keeps its kind, count, types and placements; its slots are
  -- laid out by the tasks trigger (0026).
  for t in
    select * from tasks where project_id = src.id order by created_at, id
  loop
    v_tstart := least(greatest(snap_to_working_day(t.start_date + v_shift), p_start), v_deadline);
    v_due    := least(greatest(snap_to_working_day(t.due_date + v_shift), v_tstart), v_deadline);

    insert into tasks (
      project_id, title, description, department, assignee_id, priority,
      start_date, due_date, estimated_hours, tags, kind, content_count,
      content_types, content_placements, created_by, created_at, duration_days
    ) values (
      v_new, t.title, t.description, t.department, t.assignee_id, t.priority,
      v_tstart, v_due, t.estimated_hours, t.tags, t.kind, t.content_count,
      t.content_types, t.content_placements, t.created_by, clock_timestamp(), t.duration_days
    ) returning id into v_task;

    v_copies := v_copies || jsonb_build_object(t.id::text, v_task::text);

    if p_notify and t.assignee_id is not null then
      insert into notifications (profile_id, type, title, body, href)
      values (
        t.assignee_id, 'task_assigned', 'New task assigned',
        '"' || t.title || '" in ' || p_name || '.',
        task_href(v_task, v_new)
      );
    end if;
  end loop;

  -- Once every task exists, and in creation order, so a chain is projected
  -- from its head down.
  for t in
    select d.task_id, d.depends_on_task_id
      from task_dependencies d
      join tasks x on x.id = d.task_id
     where x.project_id = src.id
     order by x.created_at, x.id, d.created_at
  loop
    insert into task_dependencies (task_id, depends_on_task_id)
    values (
      (v_copies ->> t.task_id::text)::uuid,
      (v_copies ->> t.depends_on_task_id::text)::uuid
    );
  end loop;

  return v_new;
end;
$function$;

notify pgrst, 'reload schema';

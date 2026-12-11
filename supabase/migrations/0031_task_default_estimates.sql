-- 0031_task_default_estimates.sql
--
-- Default time estimates. A standard task's estimate follows its piece of
-- content (POC) - the Content Bank piece allotted to it, as its design
-- (allotted_task_id) or its reel (motion_allotted_task_id) - until a person
-- sets one by hand:
--
--   no piece allotted               1 hour
--   Static Design (SD)              20 minutes
--   Reel Editing (RE)               90 minutes
--   Site Branding (SB)              20 minutes
--   Static to Motion (STM)          45 minutes
--   Festival STM (FSTM)             45 minutes
--   Festival Static (Festival Std)  20 minutes
--   any other CB type               45 minutes
--
-- Both parts of a Static to Motion / Festival STM piece take its estimate.
-- Content tasks (a writer's batch) are left alone: their pieces are written on
-- them rather than allotted to them, and one batch mixes types. A task still
-- holding several pieces from before 0048 follows the first created.
-- estimated_hours keeps two decimals, so 20 minutes is stored as 0.33.
--
-- tasks.estimate_is_manual says a person set the estimate:
--
-- 1. A new standard task not marked manual takes the default - always the
--    no-piece one, as nothing can be allotted to a task before it exists.
-- 2. When a piece is allotted, moved, re-typed or deleted, each task it leaves
--    or reaches whose estimate is not manual takes its new default
--    (content_bank_follow_estimates). These writes raise the transaction-local
--    `pms.auto_estimate` flag, so rule 3 leaves them alone.
-- 3. An estimate changed on the row is manual, unless it was changed to the
--    default; setting estimate_is_manual back to false restores the default.
-- 4. Recurring copies carry their source's mark: make_project_occurrence (as
--    0021_drop_planning_status.sql left it) and make_task_occurrence (as in
--    0004_functions.sql) are re-made with that one column added.
--
-- backfill_task_estimates(dry_run, include_approved) applies the rule to the
-- tasks already there, for the service role only, in one transaction; running
-- it again changes nothing. It is not run here: see scripts/backfill-estimates.mjs.
--
-- Run before deploying the app that names estimate_is_manual.
-- Mirrors lib/estimates.ts (CB_TYPE_ESTIMATES, getDefaultEstimate,
-- followPocEstimates), TaskFormModal and AllotDialog.

alter table tasks add column estimate_is_manual boolean not null default false;
comment on column tasks.estimate_is_manual is
  'True when a person set estimated_hours. Otherwise the database keeps it at the default for the task''s piece of content (0031).';

/* -------------------------------------------------------------- the rule */

-- Minutes for one piece of a CB type, by name or by the team's code, matched
-- trimmed and in any case. Mirrors CB_TYPE_ESTIMATES.
create or replace function cb_type_estimate_minutes(p_type text)
 returns integer
 language sql
 immutable
 set search_path to 'public'
as $function$
  select case lower(regexp_replace(btrim(coalesce(p_type, '')), '\s+', ' ', 'g'))
    when 'static design'    then 20
    when 'sd'               then 20
    when 'reel editing'     then 90
    when 're'               then 90
    when 'site branding'    then 20
    when 'sb'               then 20
    when 'static to motion' then 45
    when 'stm'              then 45
    when 'festival stm'     then 45
    when 'fstm'             then 45
    when 'festival static'  then 20
    when 'festival std'     then 20
    else 45
  end;
$function$;

-- The estimate a task carries until a person sets one, in hours as
-- estimated_hours stores them. Null for a content task. Mirrors getDefaultEstimate.
create or replace function default_estimate_hours(p_kind text, p_has_poc boolean, p_cb_type text)
 returns numeric
 language sql
 immutable
 set search_path to 'public'
as $function$
  select case
    when p_kind = 'content' then null
    when not coalesce(p_has_poc, false) then round(60 / 60.0, 2)
    else round(cb_type_estimate_minutes(p_cb_type) / 60.0, 2)
  end;
$function$;

-- The CB type of the piece of content allotted to a task, as its design or its
-- reel; null when there is none. Mirrors taskPoc.
create or replace function task_poc_type(p_task_id uuid)
 returns cb_type
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select c.type
    from content_bank c
   where c.allotted_task_id = p_task_id or c.motion_allotted_task_id = p_task_id
   order by c.created_at, c.id
   limit 1;
$function$;

create or replace function task_default_estimate(p_task_id uuid, p_kind text)
 returns numeric
 language sql
 stable
 set search_path to 'public'
as $function$
  select default_estimate_hours(p_kind, p.type is not null, p.type::text)
    from (select task_poc_type(p_task_id) as type) p;
$function$;

/* ------------------------------------------------- 1 and 3. on the row */

create or replace function apply_task_estimate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  -- A content task has no default. Under the flag the default is being set
  -- for it, and the mark stays as it is.
  if new.kind = 'content'
     or coalesce(current_setting('pms.auto_estimate', true), '') = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if not new.estimate_is_manual then
      new.estimated_hours := task_default_estimate(new.id, new.kind);
    end if;
  elsif new.estimate_is_manual is distinct from old.estimate_is_manual then
    -- The caller said which it is; back to automatic takes the default.
    if not new.estimate_is_manual then
      new.estimated_hours := task_default_estimate(new.id, new.kind);
    end if;
  elsif new.estimated_hours is distinct from old.estimated_hours then
    new.estimate_is_manual := new.estimated_hours <> task_default_estimate(new.id, new.kind);
  end if;
  return new;
end;
$function$;

create trigger tasks_default_estimate
  before insert or update of estimated_hours, estimate_is_manual on tasks
  for each row execute function apply_task_estimate();

/* -------------------------------------------- 2. following the piece */

-- Each named task whose estimate a person has not set takes its default.
-- Returns how many changed. Mirrors followPocEstimates.
create or replace function refresh_task_estimates(p_task_ids uuid[])
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_was   text := coalesce(current_setting('pms.auto_estimate', true), '');
  v_count integer;
begin
  perform set_config('pms.auto_estimate', 'on', true);
  update tasks t
     set estimated_hours = d.hours
    from (
      select x.id, task_default_estimate(x.id, x.kind) as hours
        from tasks x
       where x.id = any (p_task_ids)
         and x.kind = 'standard'
         and not x.estimate_is_manual
    ) d
   where t.id = d.id
     and not t.estimate_is_manual
     and t.estimated_hours is distinct from d.hours;
  get diagnostics v_count = row_count;
  perform set_config('pms.auto_estimate', v_was, true);
  return v_count;
end;
$function$;

create or replace function follow_piece_estimates()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_ids uuid[] := '{}';
begin
  if tg_op = 'UPDATE'
     and new.allotted_task_id is not distinct from old.allotted_task_id
     and new.motion_allotted_task_id is not distinct from old.motion_allotted_task_id
     and new.type = old.type then
    return null;
  end if;
  if tg_op <> 'DELETE' then
    v_ids := v_ids || array[new.allotted_task_id, new.motion_allotted_task_id];
  end if;
  if tg_op <> 'INSERT' then
    v_ids := v_ids || array[old.allotted_task_id, old.motion_allotted_task_id];
  end if;
  v_ids := array_remove(v_ids, null);
  if cardinality(v_ids) > 0 then
    perform refresh_task_estimates(v_ids);
  end if;
  return null;
end;
$function$;

-- A deleted task blanks its pieces' links by foreign key, which arrives here
-- as an update and finds nothing to refresh.
create trigger content_bank_follow_estimates
  after insert or delete or update of allotted_task_id, motion_allotted_task_id, type
  on content_bank
  for each row execute function follow_piece_estimates();

/* --------------------------------------- 4. copies carry the mark */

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
      content_types, content_placements, created_by, created_at, duration_days,
      estimate_is_manual
    ) values (
      v_new, t.title, t.description, t.department, t.assignee_id, t.priority,
      v_tstart, v_due, t.estimated_hours, t.tags, t.kind, t.content_count,
      t.content_types, t.content_placements, t.created_by, clock_timestamp(), t.duration_days,
      t.estimate_is_manual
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

-- One copy of a repeating individual task.
create or replace function make_task_occurrence(p_source_id uuid, p_day date, p_index integer, p_start date, p_name text, p_notify boolean)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  src    tasks%rowtype;
  v_due  date;
  v_task uuid;
begin
  select * into src from tasks where id = p_source_id;
  v_due := greatest(snap_to_working_day(src.due_date + (p_start - src.start_date)), p_start);

  insert into tasks (
    project_id, title, description, department, assignee_id, priority,
    start_date, due_date, estimated_hours, tags, created_by, created_at,
    series_source_id, series_index, series_date,
    company_id, property_id, client_ids, estimate_is_manual
  ) values (
    null, p_name, src.description, src.department, src.assignee_id, src.priority,
    p_start, v_due, src.estimated_hours, src.tags, src.created_by, clock_timestamp(),
    src.id, p_index, p_day,
    src.company_id, src.property_id, src.client_ids, src.estimate_is_manual
  ) returning id into v_task;

  if p_notify and src.assignee_id is not null then
    insert into notifications (profile_id, type, title, body, href)
    values (
      src.assignee_id, 'task_assigned', 'New task assigned',
      '"' || p_name || '", due ' || to_char(v_due, 'FMDD Mon YYYY') || '.',
      task_href(v_task, null)
    );
  end if;
  return v_task;
end;
$function$;

/* ------------------------------------------- the tasks already there */

-- Applies the rule to every standard task whose estimate a person has not set,
-- Approved ones only when asked (their estimates are what Reports measured
-- against). With p_dry_run nothing is written. One call is one transaction, and
-- a second run finds nothing left to change. The change log is left out, as
-- for reproject_file_waits() (0020_file_waits.sql). Returns what would change
-- or did: counts by CB type ("No POC" for tasks with no piece) and a few rows
-- of each.
create or replace function backfill_task_estimates(p_dry_run boolean default true, p_include_approved boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_checked  integer;
  v_changing integer;
  v_approved integer := 0;
  v_updated  integer := 0;
  v_by_type  jsonb;
  v_sample   jsonb;
begin
  drop table if exists pg_temp.task_estimate_backfill;
  create temp table task_estimate_backfill on commit drop as
    select t.id, t.title, t.status, p.type as cb_type,
           t.estimated_hours as old_hours,
           default_estimate_hours(t.kind, p.type is not null, p.type::text) as new_hours
      from tasks t
      cross join lateral (select task_poc_type(t.id) as type) p
     where t.kind = 'standard'
       and not t.estimate_is_manual
       and (p_include_approved or t.status <> 'Approved');
  delete from task_estimate_backfill where old_hours = new_hours;

  select count(*) into v_checked
    from tasks t
   where t.kind = 'standard' and not t.estimate_is_manual
     and (p_include_approved or t.status <> 'Approved');
  select count(*) into v_changing from task_estimate_backfill;
  if not p_include_approved then
    select count(*) into v_approved
      from tasks t
     where t.kind = 'standard' and not t.estimate_is_manual and t.status = 'Approved';
  end if;

  select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) into v_by_type
    from (
      select coalesce(cb_type::text, 'No POC') as k, count(*) as n
        from task_estimate_backfill
       group by 1
    ) x;

  select coalesce(jsonb_agg(to_jsonb(s) order by s.cb_type, s.title), '[]'::jsonb) into v_sample
    from (
      select id, title, status, coalesce(cb_type::text, 'No POC') as cb_type,
             old_hours, new_hours
        from (
          select b.*, row_number() over (partition by b.cb_type order by b.title, b.id) as n
            from task_estimate_backfill b
        ) r
       where n <= 3
    ) s;

  if not p_dry_run then
    perform set_config('pms.auto_estimate', 'on', true);
    perform set_config('pms.quiet_change_log', 'on', true);
    update tasks t
       set estimated_hours = b.new_hours
      from task_estimate_backfill b
     where t.id = b.id
       and not t.estimate_is_manual;
    get diagnostics v_updated = row_count;
    perform set_config('pms.quiet_change_log', '', true);
    perform set_config('pms.auto_estimate', '', true);
  end if;

  raise notice 'backfill_task_estimates: % checked, % to change, % updated%',
    v_checked, v_changing, v_updated, case when p_dry_run then ' (dry run)' else '' end;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'include_approved', p_include_approved,
    'checked', v_checked,
    'to_change', v_changing,
    'updated', v_updated,
    'approved_left_alone', v_approved,
    'by_cb_type', v_by_type,
    'sample', v_sample
  );
end;
$function$;

/* ------------------------------------------------------------- grants */

revoke all on function task_poc_type(uuid) from public, anon, authenticated;
revoke all on function task_default_estimate(uuid, text) from public, anon, authenticated;
revoke all on function refresh_task_estimates(uuid[]) from public, anon, authenticated;
revoke all on function backfill_task_estimates(boolean, boolean) from public, anon, authenticated;
grant execute on function backfill_task_estimates(boolean, boolean) to service_role;

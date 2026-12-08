-- 0028_content_design_already_approved.sql
--
-- Approving a designer's task moves the pieces allotted to it from Ready To
-- Design to Design Completed (0037), but only at the moment of approval, and
-- only the pieces that are Ready To Design then. A designer is often allotted a
-- piece, and approved, before its writer has marked it ready; when the writer
-- then did, nothing looked at the task again and the piece stayed at Ready To
-- Design for good. The same happened to a piece allotted to a task already
-- approved. Now the rule holds from either side:
--
-- * content_design_approved(type, task, reel task): the rule in one place - the
--   static task is approved and, for a Static to Motion / Festival STM piece,
--   the reel task too. complete_content_design() (0037, 0040) now asks it, and
--   behaves as before.
-- * settle_content_design() on content_bank: a piece that becomes Ready To
--   Design, or whose allotment or type changes while it is, goes straight on to
--   Design Completed when its design is already approved. It raises the same
--   pms.design_by_approval flag approval does (0040), so the writer who marks it
--   ready need not be ops. The journey trigger stamps ready_at, then
--   completed_at.
-- * Pieces already stuck like that are moved on here, by no user: their change
--   log reads "System".
--
-- Taking the approval back still reopens a piece (0045). That sets Ready To
-- Design only when its task has just left Approved, so this trigger finds the
-- design no longer approved and leaves it there: the two never undo each other.
--
-- Mirrors isDesignApproved / settleDesign in lib/types.ts.

create or replace function content_design_approved(
  p_type cb_type, p_task_id uuid, p_motion_task_id uuid
)
 returns boolean
 language sql
 stable
 set search_path to 'public'
as $function$
  select p_task_id is not null
     and exists (select 1 from tasks s where s.id = p_task_id and s.status = 'Approved')
     and (
       not is_stm_type(p_type)
       or exists (select 1 from tasks m where m.id = p_motion_task_id and m.status = 'Approved')
     );
$function$;

comment on function content_design_approved(cb_type, uuid, uuid) is
  'Whether a piece''s design is approved: its static task and, for Static to Motion / Festival STM, its reel task too (0028).';

-- 0040's function, asking the shared rule. The task just approved is already
-- Approved in its own row, as an after trigger sees it.
create or replace function complete_content_design()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  perform set_config('pms.design_by_approval', 'on', true);
  update content_bank c
     set stage = 'Design Completed'
   where c.stage = 'Ready To Design'
     and (c.allotted_task_id = new.id or c.motion_allotted_task_id = new.id)
     and content_design_approved(c.type, c.allotted_task_id, c.motion_allotted_task_id);
  perform set_config('pms.design_by_approval', '', true);
  return null;
end;
$function$;

create or replace function settle_content_design()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  perform set_config('pms.design_by_approval', 'on', true);
  update content_bank c
     set stage = 'Design Completed'
   where c.id = new.id
     and c.stage = 'Ready To Design'
     and content_design_approved(c.type, c.allotted_task_id, c.motion_allotted_task_id);
  perform set_config('pms.design_by_approval', '', true);
  return null;
end;
$function$;

revoke all on function settle_content_design() from public, anon, authenticated;

-- After triggers fire in name order, and this one must come after
-- content_bank_log_change: the change that made the piece ready is logged
-- first, and the move this makes folds into that entry (one per request,
-- 0047). Fired the other way round, the two would fold to "changed and changed
-- back" and the status change would vanish from the log.
create trigger content_bank_settle_design
  after insert or update of stage, type, allotted_task_id, motion_allotted_task_id
  on content_bank
  for each row
  when (new.stage = 'Ready To Design' and new.allotted_task_id is not null)
  execute function settle_content_design();

-- The pieces already waiting on an approval that has happened.
select set_config('pms.design_by_approval', 'on', true);
update content_bank c
   set stage = 'Design Completed'
 where c.stage = 'Ready To Design'
   and content_design_approved(c.type, c.allotted_task_id, c.motion_allotted_task_id);
select set_config('pms.design_by_approval', '', true);

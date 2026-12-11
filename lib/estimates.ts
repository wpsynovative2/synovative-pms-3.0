import type { ContentEntry, ContentType, Task, TaskKind } from "./types";

/*
 * Default time estimates. A standard task's estimate follows its piece of
 * content (POC) - the Content Bank piece allotted to it, as its design or as
 * its reel - until a person sets one by hand:
 *
 *   no piece allotted     NO_POC_ESTIMATE_MINUTES
 *   a piece allotted      by its CB type, from CB_TYPE_ESTIMATES
 *   any other CB type     OTHER_CB_TYPE_ESTIMATE_MINUTES
 *
 * Content tasks (a writer's batch) are left out: their pieces are written on
 * them rather than allotted to them, and one batch mixes types.
 *
 * The database applies the same rule and is the source of truth
 * (0031_task_default_estimates.sql: cb_type_estimate_minutes,
 * default_estimate_hours). Change a value here and there together.
 */

/** Minutes per piece, by CB type. `code` is the team's shorthand for it. */
export const CB_TYPE_ESTIMATES = [
  { code: "SD", type: "Static Design", minutes: 20 },
  { code: "RE", type: "Reel Editing", minutes: 90 },
  { code: "SB", type: "Site Branding", minutes: 20 },
  { code: "STM", type: "Static to Motion", minutes: 45 },
  { code: "FSTM", type: "Festival STM", minutes: 45 },
  { code: "Festival Std", type: "Festival Static", minutes: 20 },
] as const satisfies readonly { code: string; type: ContentType; minutes: number }[];

/** A standard task with no piece of content allotted to it. */
export const NO_POC_ESTIMATE_MINUTES = 60;

/** A piece whose CB type is not listed above, or has none. */
export const OTHER_CB_TYPE_ESTIMATE_MINUTES = 45;

const normalise = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

const MINUTES_BY_NAME = new Map<string, number>(
  CB_TYPE_ESTIMATES.flatMap((e) => [
    [normalise(e.type), e.minutes],
    [normalise(e.code), e.minutes],
  ]),
);

/** Minutes for one piece of a CB type, named or by its code, in any case. */
export function cbTypeEstimateMinutes(cbType: string | null | undefined): number {
  return MINUTES_BY_NAME.get(normalise(cbType ?? "")) ?? OTHER_CB_TYPE_ESTIMATE_MINUTES;
}

/** Hours to the hundredth, as tasks.estimated_hours stores them: 20 minutes is 0.33. */
export const minutesToHours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

export interface EstimateInput {
  /** Only a standard task has a default; left out, it counts as standard. */
  kind?: TaskKind;
  /** The piece of content allotted to the task; null or left out when there is none. */
  poc?: { type?: string | null } | null;
}

/**
 * The estimate a task carries until a person sets one, in hours. Null for a
 * content task, which has no default.
 */
export function getDefaultEstimate(task: EstimateInput): number | null {
  if (task.kind === "content") return null;
  if (!task.poc) return minutesToHours(NO_POC_ESTIMATE_MINUTES);
  return minutesToHours(cbTypeEstimateMinutes(task.poc.type));
}

/** Two estimates the database would store as the same value. */
export const sameEstimate = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * The piece of content allotted to a task, as its design or its reel. Since
 * 0048 a task takes one; a task that held several before keeps the first
 * created, as task_poc_type() does.
 */
export function taskPoc(taskId: string, entries: ContentEntry[]): ContentEntry | undefined {
  let first: ContentEntry | undefined;
  for (const e of entries) {
    if (e.allottedTaskId !== taskId && e.motionAllottedTaskId !== taskId) continue;
    if (
      !first ||
      e.createdAt < first.createdAt ||
      (e.createdAt === first.createdAt && e.id < first.id)
    ) {
      first = e;
    }
  }
  return first;
}

/** A task's default as things stand: its kind and the piece allotted to it. */
export const taskDefaultEstimate = (task: Pick<Task, "id" | "kind">, entries: ContentEntry[]) =>
  getDefaultEstimate({ kind: task.kind, poc: taskPoc(task.id, entries) ?? null });

/**
 * The estimate a new task is saved with, and whether a person set it. No piece
 * can be allotted to a task before it exists, so a standard task's default is
 * the no-piece one; an estimate left at it is the database's to keep up.
 * `manual` is the caller's word when it has one (the task form knows whether
 * the field was touched); otherwise anything but the default counts as set.
 */
export function newTaskEstimate(
  kind: TaskKind | undefined,
  hours: number,
  manual?: boolean,
): { estimatedHours: number; estimateIsManual: boolean } {
  const fallback = getDefaultEstimate({ kind, poc: null });
  if (fallback === null) return { estimatedHours: hours, estimateIsManual: false };
  const isManual = manual ?? !sameEstimate(hours, fallback);
  return { estimatedHours: isManual ? hours : fallback, estimateIsManual: isManual };
}

/**
 * The tasks after the pieces allotted to some of them changed: each named task
 * whose estimate a person has not set takes its new default, as
 * refresh_task_estimates() does in the database. The same array when nothing
 * moves, so a caller can tell.
 */
export function followPocEstimates(
  tasks: Task[],
  entries: ContentEntry[],
  taskIds: readonly (string | null | undefined)[],
): Task[] {
  const ids = new Set(taskIds.filter((id): id is string => !!id));
  if (!ids.size) return tasks;
  let changed = false;
  const next = tasks.map((t) => {
    if (!ids.has(t.id) || t.estimateIsManual) return t;
    const hours = taskDefaultEstimate(t, entries);
    if (hours === null || sameEstimate(hours, t.estimatedHours)) return t;
    changed = true;
    return { ...t, estimatedHours: hours };
  });
  return changed ? next : tasks;
}

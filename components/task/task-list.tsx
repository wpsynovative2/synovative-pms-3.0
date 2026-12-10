"use client";

import { useMemo } from "react";
import { DatePicker } from "@/components/ui/date-picker";
import { IconFilter, IconTasks } from "@/components/ui/icons";
import { Paged } from "@/components/ui/paged";
import {
  Avatar,
  Badge,
  Card,
  EmptyState,
  ProgressBar,
  SearchInput,
  Select,
  cx,
} from "@/components/ui/primitives";
import { MultiFilter } from "@/components/ui/selects";
import { stageDetail, stageValueOf } from "@/components/content/stage-picker";
import {
  CONTENT_STAGE_STYLE,
  PRIORITIES,
  TASK_STATUS_STYLE,
  TASK_STATUSES,
} from "@/lib/master-data";
import { daysBetween, formatShortDate, todayISO } from "@/lib/calendar";
import { canSeeClients } from "@/lib/permissions";
import { useStore } from "@/lib/store";
import { CrmChain, taskCrm } from "@/components/crm/crm-chain";
import { isOpenOverdue } from "@/lib/analytics";
import { formatDuration, isTimerRunning, taskElapsedMs } from "@/lib/time";
import {
  CONTENT_STAGES,
  allottedContent,
  contentLabel,
  contentProgress,
  isTaskWaiting,
  taskLabel,
} from "@/lib/types";
import type {
  ContentEntry,
  ContentStage,
  Database,
  Priority,
  Project,
  Task,
  TaskStatus,
  User,
} from "@/lib/types";
import {
  DueDate,
  OverdueBadge,
  PriorityBadge,
  ProjectChip,
  RecurrenceBadge,
  StatusBadge,
} from "./task-bits";

/* ---------------------------------------------------------------- filters */

/** How the list is ordered. "due" is the default the work queues up in. */
export type TaskSort =
  "due" | "dueDesc" | "priority" | "status" | "title" | "created" | "logged";

export const TASK_SORT_LABEL: Record<TaskSort, string> = {
  due: "Due date — soonest",
  dueDesc: "Due date — latest",
  priority: "Priority — highest",
  status: "Status",
  title: "Title A–Z",
  created: "Recently added",
  logged: "Time logged — most",
};

export interface TaskFilterState {
  query: string;
  /**
   * Any of these; none means all. "overdue" is not a stored status — it is the
   * same rule the badges use.
   */
  statuses: (TaskStatus | "open" | "overdue")[];
  priority: Priority | "all";
  department: string;
  /** A profile id, "all", or "none" for work nobody holds yet. */
  assigneeId: string;
  /** Who allotted the task, i.e. who created it. */
  createdById: string;
  from: string;
  to: string;
  /** A service on the task's *project*; individual tasks have none. */
  service: string;
  projectId: string;
  sort: TaskSort;
}

export const emptyTaskFilters: TaskFilterState = {
  query: "",
  statuses: [],
  createdById: "all",
  priority: "all",
  department: "all",
  assigneeId: "all",
  from: "",
  to: "",
  service: "all",
  projectId: "all",
  sort: "due",
};

/** Highest first, so Critical work sorts to the top. */
const PRIORITY_RANK: Record<Priority, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
};

/** The order a task moves through, rather than the alphabet. */
const STATUS_RANK = new Map(TASK_STATUSES.map((s, i) => [s, i]));

/** What the filters read besides the tasks: whose work each one is. */
export type TaskSearchData = Pick<Database, "projects" | "companies" | "clients" | "properties">;

/**
 * The search box matches a task's title and tags, and whose work it is: its
 * project's name, and the company, property and client contacts behind it -
 * the project's, or an individual task's own (taskCrm). Client rows only reach
 * people who may see clients (0020), so nobody else finds a task by a client's
 * name either.
 */
function taskSearch(q: string, data: TaskSearchData | undefined): (t: Task) => boolean {
  const has = (s: string | null | undefined) => !!s && s.toLowerCase().includes(q);
  const projectById = new Map((data?.projects ?? []).map((p) => [p.id, p]));
  const companies = new Map((data?.companies ?? []).map((c) => [c.id, c.name]));
  const properties = new Map((data?.properties ?? []).map((p) => [p.id, p.name]));
  const clients = new Map((data?.clients ?? []).map((c) => [c.id, c.fullName]));

  const crmHit = (crm: ReturnType<typeof taskCrm>) =>
    has(crm.companyId ? companies.get(crm.companyId) : null) ||
    has(crm.fallbackCompany) ||
    has(crm.propertyId ? properties.get(crm.propertyId) : null) ||
    crm.clientIds.some((id) => has(clients.get(id)));

  // Every task on a project shares its names, so each project is checked once.
  const projectHit = new Map<string, boolean>();
  return (t) => {
    if (has(t.title) || t.tags.some(has)) return true;
    const project = t.projectId ? projectById.get(t.projectId) : undefined;
    if (!project) return crmHit(taskCrm(t, null));
    let hit = projectHit.get(project.id);
    if (hit === undefined) {
      hit = has(project.name) || crmHit(taskCrm(t, project));
      projectHit.set(project.id, hit);
    }
    return hit;
  };
}

/**
 * Filters, then orders the list.
 *
 * Whatever the chosen order, finished (Approved) work is pushed to the bottom
 * so it stops competing with what still needs doing — the one rule that holds
 * across every sort.
 *
 * `data` is what the search and the service filter read off a task's project
 * and its company, property and clients.
 */
export function applyTaskFilters(
  tasks: Task[],
  f: TaskFilterState,
  data?: TaskSearchData,
): Task[] {
  const q = f.query.trim().toLowerCase();
  const done = (t: Task) => (t.status === "Approved" ? 1 : 0);
  const servicesOf = new Map((data?.projects ?? []).map((p) => [p.id, p.services]));
  const matchesQuery = q ? taskSearch(q, data) : null;
  const matched = tasks.filter((t) => {
    if (matchesQuery && !matchesQuery(t)) return false;
    if (
      f.statuses.length &&
      !f.statuses.some((s) =>
        s === "open" ? t.status !== "Approved" : s === "overdue" ? isOpenOverdue(t) : t.status === s,
      )
    )
      return false;
    if (f.priority !== "all" && t.priority !== f.priority) return false;
    if (f.department !== "all" && t.department !== f.department) return false;
    if (f.assigneeId === "none") {
      if (t.assigneeId !== null) return false;
    } else if (f.assigneeId !== "all" && t.assigneeId !== f.assigneeId)
      return false;
    if (f.createdById !== "all" && t.createdBy !== f.createdById) return false;
    if (f.projectId !== "all" && t.projectId !== f.projectId) return false;
    if (f.service !== "all") {
      // Services belong to the project, so an individual task can never match.
      const services = t.projectId ? servicesOf.get(t.projectId) : undefined;
      if (!services?.includes(f.service)) return false;
    }
    if (f.from && t.dueDate < f.from) return false;
    if (f.to && t.dueDate > f.to) return false;
    return true;
  });

  const tiebreak = (a: Task, b: Task) =>
    a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title);

  const order: Record<TaskSort, (a: Task, b: Task) => number> = {
    due: tiebreak,
    dueDesc: (a, b) =>
      b.dueDate.localeCompare(a.dueDate) || a.title.localeCompare(b.title),
    priority: (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || tiebreak(a, b),
    status: (a, b) =>
      (STATUS_RANK.get(a.status) ?? 0) - (STATUS_RANK.get(b.status) ?? 0) ||
      tiebreak(a, b),
    title: (a, b) => a.title.localeCompare(b.title),
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    logged: (a, b) => taskElapsedMs(b) - taskElapsedMs(a) || tiebreak(a, b),
  };

  return matched.sort((a, b) => done(a) - done(b) || order[f.sort](a, b));
}

const STATUS_OPTIONS = [
  { value: "open", label: "Open (not approved)" },
  { value: "overdue", label: "Overdue" },
  ...TASK_STATUSES.map((s) => ({ value: s, label: s })),
];

export function TaskFilters({
  value,
  onChange,
  users,
  /** The projects the list can draw on — drives the project and service pickers. */
  projects,
  showDepartment = true,
  showAssignee = true,
  /** Off on a project's own page, where every task is already that project's. */
  showProject = true,
}: {
  value: TaskFilterState;
  onChange: (next: TaskFilterState) => void;
  users: User[];
  projects?: Project[];
  showDepartment?: boolean;
  showAssignee?: boolean;
  showProject?: boolean;
}) {
  const { db, currentUser } = useStore();
  // Client names are searchable only by those who may see clients (0020).
  const searchPlaceholder =
    currentUser && canSeeClients(currentUser)
      ? "Search tasks, tags, projects, companies, clients, properties…"
      : "Search tasks, tags, projects, companies, properties…";

  // Only services actually in play, so the list stays short and truthful.
  const services = useMemo(() => {
    const seen = new Set<string>();
    for (const p of projects ?? []) for (const s of p.services) seen.add(s);
    return [...seen].sort();
  }, [projects]);
  const set = <K extends keyof TaskFilterState>(k: K, v: TaskFilterState[K]) =>
    onChange({ ...value, [k]: v });

  const dirty = JSON.stringify(value) !== JSON.stringify(emptyTaskFilters);

  return (
    <Card className="flex flex-wrap items-end gap-2.5 p-3.5">
      <SearchInput
        className="min-w-52 flex-1"
        placeholder={searchPlaceholder}
        aria-label="Search tasks"
        value={value.query}
        active={!!value.query.trim()}
        onChange={(e) => set("query", e.target.value)}
      />

      <MultiFilter
        className="w-52"
        options={STATUS_OPTIONS}
        value={value.statuses}
        onChange={(v) => set("statuses", v as TaskFilterState["statuses"])}
        allLabel="All statuses"
        noun="statuses"
        aria-label="Status"
      />

      <Select
        className="w-auto min-w-32"
        value={value.priority}
        active={value.priority !== "all"}
        onChange={(e) =>
          set("priority", e.target.value as TaskFilterState["priority"])
        }
        aria-label="Priority"
      >
        <option value="all">All priorities</option>
        {PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </Select>

      {showDepartment ? (
        <Select
          className="w-auto min-w-40"
          value={value.department}
          active={value.department !== "all"}
          onChange={(e) => set("department", e.target.value)}
          aria-label="Department"
        >
          <option value="all">All departments</option>
          {db.departments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </Select>
      ) : null}

      {showAssignee ? (
        <Select
          className="w-auto min-w-36"
          value={value.assigneeId}
          active={value.assigneeId !== "all"}
          onChange={(e) => set("assigneeId", e.target.value)}
          aria-label="Assignee"
        >
          <option value="all">Anyone</option>
          <option value="none">Unassigned</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.fullName}
            </option>
          ))}
        </Select>
      ) : null}

      <Select
        className="w-auto min-w-36"
        value={value.createdById}
        active={value.createdById !== "all"}
        onChange={(e) => set("createdById", e.target.value)}
        aria-label="Allotted by"
      >
        <option value="all">Allotted by anyone</option>
        {users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.fullName}
          </option>
        ))}
      </Select>

      {services.length ? (
        <Select
          className="w-auto min-w-40"
          value={value.service}
          active={value.service !== "all"}
          onChange={(e) => set("service", e.target.value)}
          aria-label="Service"
        >
          <option value="all">All services</option>
          {services.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </Select>
      ) : null}

      {showProject && projects && projects.length ? (
        <Select
          className="w-auto min-w-40"
          value={value.projectId}
          active={value.projectId !== "all"}
          onChange={(e) => set("projectId", e.target.value)}
          aria-label="Project"
        >
          <option value="all">All projects</option>
          {[...projects]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </Select>
      ) : null}

      <div className="flex items-end gap-2">
        <div className="w-36">
          <DatePicker
            value={value.from}
            active={!!value.from}
            onChange={(v) => set("from", v)}
            config={db.calendar}
            ignoreWorkingRules
            allowPast
            placeholder="Due from"
            clearable
          />
        </div>
        <div className="w-36">
          <DatePicker
            value={value.to}
            active={!!value.to}
            onChange={(v) => set("to", v)}
            config={db.calendar}
            ignoreWorkingRules
            allowPast
            placeholder="Due to"
            clearable
          />
        </div>
      </div>

      <label className="ml-auto flex items-center gap-2 text-[12px] text-ink-faint">
        Sort
        <Select
          className="w-auto min-w-44"
          value={value.sort}
          onChange={(e) => set("sort", e.target.value as TaskSort)}
          aria-label="Sort by"
        >
          {(Object.keys(TASK_SORT_LABEL) as TaskSort[]).map((k) => (
            <option key={k} value={k}>
              {TASK_SORT_LABEL[k]}
            </option>
          ))}
        </Select>
      </label>

      {dirty ? (
        <button
          onClick={() => onChange(emptyTaskFilters)}
          className="inline-flex h-9.5 items-center gap-1.5 rounded-[10px] border border-line bg-surface-2 px-3 text-[12px] text-ink-muted hover:text-ink"
        >
          <IconFilter size={13} /> Clear
        </button>
      ) : null}
    </Card>
  );
}

/* ------------------------------------------------------------- task rows */

/*
 * The task list is a table: one grid template shared by the header and every
 * row, so each column starts at the same place on every line. Columns drop
 * away as the list narrows - the allotted content's status first (it moves up
 * beside the title), then time and priority, then due date - and a hidden
 * cell takes no space, so the template steps down with them. They follow the
 * width the list is given (container queries), not the screen: the same rows
 * sit in a half-width dashboard card.
 */
const TASK_GRID = cx(
  "grid items-center gap-x-4",
  "grid-cols-[minmax(0,1fr)_auto_auto]",
  "@3xl:grid-cols-[minmax(0,1fr)_6.5rem_12.5rem_11rem]",
  "@5xl:grid-cols-[minmax(0,1fr)_6.5rem_7rem_5.5rem_12.5rem_11rem]",
  "@6xl:grid-cols-[minmax(0,1fr)_9rem_6.5rem_7rem_5.5rem_12.5rem_11rem]",
);

/** Column headings for a task table; pairs with TaskRow. */
export function TaskTableHeader() {
  return (
    <div className="@container">
      <div
        className={cx(
          TASK_GRID,
          "hidden border-b border-line bg-surface-2 px-4 py-2 text-[10px] font-medium tracking-wide text-ink-faint uppercase @3xl:grid",
        )}
      >
        <span className="pl-5">Task</span>
        <span className="hidden @6xl:block">Content</span>
        <span>Due</span>
        <span className="hidden text-right @5xl:block">Time / est.</span>
        <span className="hidden @5xl:block">Priority</span>
        <span>Status</span>
        <span>Assigned to</span>
      </div>
    </div>
  );
}

export function TaskRow({
  task,
  onOpen,
  showProject = true,
}: {
  task: Task;
  onOpen: (id: string) => void;
  showProject?: boolean;
}) {
  const { db, userById, projectById } = useStore();
  const assignee = userById(task.assigneeId);
  const project = task.projectId ? projectById(task.projectId) : null;
  const crm = taskCrm(task, project);
  const elapsed = taskElapsedMs(task);
  const running = isTimerRunning(task);
  // A content task also shows how many of its pieces are written.
  const batch =
    task.kind === "content" ? contentProgress(task, db.contentEntries) : null;
  // A designer's or reel editor's task shows where its allotted piece stands.
  const pieces = allottedContent(task.id, db.contentEntries);

  return (
    <div className="@container border-b border-line-soft last:border-0">
      <button
        onClick={() => onOpen(task.id)}
        className={cx(
          TASK_GRID,
          "group w-full px-4 py-3 text-left transition-colors hover:bg-surface-2",
          running && "bg-brand/6",
        )}
      >
        {/* Task: status dot, title, then where it belongs. */}
        <span className="flex min-w-0 items-start gap-2.5">
          <span
            className={cx(
              "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
              TASK_STATUS_STYLE[task.status].dot,
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13px] font-medium text-ink group-hover:text-ink-strong">
                {taskLabel(task)}
              </span>
              <RecurrenceBadge item={task} />
              {batch ? (
                <span
                  title="Pieces written, of those asked for, plus extras"
                  className="shrink-0 rounded-full border border-brand-bright/30 bg-brand/10 px-1.5 py-0.5 font-mono text-[10px] text-brand-ink"
                >
                  {batch.label}
                </span>
              ) : null}
              {/* Its own column once the list is wide enough. */}
              {pieces.length ? (
                <span className="shrink-0 @6xl:hidden">
                  <ContentStages pieces={pieces} compact />
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[11px] text-ink-faint">
              {showProject ? <ProjectChip project={project} /> : null}
              {showProject ? <span aria-hidden>·</span> : null}
              <span className="truncate">{task.department}</span>
              {/* The due date has its own column from md up. */}
              <span className="@3xl:hidden">
                · <DueDate task={task} />
              </span>
            </span>
            {/* Inside a project every row would repeat the same line. The client
                stays in the task panel, so rows don't get crowded. */}
            {showProject ? (
              <CrmChain
                inline
                className="mt-0.5"
                companyId={crm.companyId}
                clientId={null}
                propertyId={crm.propertyId}
                fallbackCompany={crm.fallbackCompany}
              />
            ) : null}
            {batch ? (
              <span className="mt-1.5 block max-w-56">
                <ProgressBar
                  value={batch.percent}
                  barClassName="bg-st-approved"
                />
              </span>
            ) : null}
          </span>
        </span>

        <span className="hidden min-w-0 @6xl:block">
          <ContentStages pieces={pieces} />
        </span>

        <span className="hidden @3xl:block">
          <DueCell task={task} />
        </span>

        <span className="hidden text-right text-[12px] @5xl:block">
          <span className="font-mono text-ink">{formatDuration(elapsed)}</span>
          <span className="text-ink-faint"> / {task.estimatedHours}h</span>
        </span>

        <span className="hidden @5xl:block">
          <PriorityBadge priority={task.priority} />
        </span>

        <span className="min-w-0">
          <StatusBadge status={task.status} task={task} stacked />
        </span>

        <span
          className="flex min-w-0 items-center gap-2"
          title={
            assignee
              ? `Assigned to ${assignee.fullName}`
              : "Nobody assigned yet"
          }
        >
          {assignee ? (
            <>
              <Avatar name={assignee.fullName} size={24} className="shrink-0" />
              <span className="hidden min-w-0 truncate text-[12px] text-ink @3xl:block">
                {assignee.fullName}
              </span>
            </>
          ) : (
            <span className="hidden text-[12px] text-ink-faint italic @3xl:block">
              Unassigned
            </span>
          )}
        </span>
      </button>
    </div>
  );
}

/** The due date, and underneath it how late it is - instead of a pill by the title. */
function DueCell({ task }: { task: Task }) {
  const today = todayISO();
  const done = task.status === "Approved";
  // A waiting task's date is a projection, so it is never late (0014).
  const waiting = isTaskWaiting(task);
  const late =
    !done && !waiting && task.dueDate < today ? daysBetween(task.dueDate, today) : 0;
  return (
    <span className="flex flex-col leading-tight">
      <span
        className={cx(
          "text-[12px]",
          late ? "font-medium text-st-rejected" : "text-ink",
        )}
      >
        {formatShortDate(task.dueDate)}
      </span>
      <span
        className={cx(
          "text-[10px]",
          late
            ? "text-st-rejected"
            : task.dueDate === today && !done
              ? "text-st-submitted"
              : "text-ink-faint",
        )}
      >
        {late
          ? `${late} day${late === 1 ? "" : "s"} late`
          : done
            ? "Done"
            : waiting
              ? "Projected"
            : task.dueDate === today
              ? "Due today"
              : `in ${daysBetween(today, task.dueDate)} day${daysBetween(today, task.dueDate) === 1 ? "" : "s"}`}
      </span>
    </span>
  );
}

/** Production order, so a task holding several pieces lists the least done first. */
const STAGE_ORDER: (ContentStage | null)[] = [null, ...CONTENT_STAGES];

/**
 * The status of the content allotted to a task - Ready To Design, Design
 * Completed and so on - the same badge the Content Bank shows. One piece
 * names itself underneath; several (from before 0048) are grouped by status
 * with a count. `compact` is the small chip that sits beside the title when
 * the list is too narrow for the column.
 */
function ContentStages({
  pieces,
  compact = false,
}: {
  pieces: ContentEntry[];
  compact?: boolean;
}) {
  if (pieces.length === 0) return null;
  const groups = STAGE_ORDER.map((stage) => ({
    stage,
    pieces: pieces.filter((e) => e.stage === stage),
  })).filter((g) => g.pieces.length);
  const title = pieces
    .map((e) => {
      const detail = stageDetail(stageValueOf(e));
      return `${contentLabel(e)}: ${e.stage ?? "Not set"}${detail ? ` ${detail}` : ""}`;
    })
    .join("\n");

  if (compact) {
    return (
      <span className="flex items-center gap-1" title={title}>
        {groups.map((g) => (
          <span
            key={g.stage ?? "unset"}
            className={cx(
              "rounded-full border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap",
              g.stage ? CONTENT_STAGE_STYLE[g.stage] : "border-line bg-surface-2 text-ink-muted",
            )}
          >
            {g.stage ?? "Not set"}
            {g.pieces.length > 1 ? ` ×${g.pieces.length}` : ""}
          </span>
        ))}
      </span>
    );
  }

  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5" title={title}>
      {groups.map((g) => (
        <Badge key={g.stage ?? "unset"} className={g.stage ? CONTENT_STAGE_STYLE[g.stage] : undefined}>
          {g.stage ?? "Not set"}
          {g.pieces.length > 1 ? <span className="font-mono">×{g.pieces.length}</span> : null}
        </Badge>
      ))}
      <span className="max-w-full truncate text-[10px] text-ink-faint">
        {pieces.length === 1 ? contentLabel(pieces[0]) : `${pieces.length} pieces`}
      </span>
    </span>
  );
}

export function TaskListCard({
  tasks,
  onOpen,
  showProject = true,
  emptyTitle = "No tasks match these filters",
  emptyBody,
  resetKey,
}: {
  tasks: Task[];
  onOpen: (id: string) => void;
  showProject?: boolean;
  /** The filters in force: a change starts again from the first page. */
  resetKey?: string;
  emptyTitle?: string;
  emptyBody?: string;
}) {
  if (tasks.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<IconTasks size={28} />}
          title={emptyTitle}
          body={emptyBody}
        />
      </Card>
    );
  }
  return (
    <Paged items={tasks} noun="tasks" resetKey={resetKey}>
      {(rows) => (
        <Card className="overflow-hidden">
          <TaskTableHeader />
          {/* Re-keying on the visible set restarts the entrance animation whenever
              a filter or the page changes which rows are shown. */}
          <div key={signatureOf(rows)} className="rows-in">
            {rows.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                onOpen={onOpen}
                showProject={showProject}
              />
            ))}
          </div>
        </Card>
      )}
    </Paged>
  );
}

/** Cheap stable hash of the visible rows, used only as an animation key. */
function signatureOf(tasks: Task[]): string {
  let h = 0;
  for (const t of tasks) {
    for (let i = 0; i < t.id.length; i++)
      h = (Math.imul(h, 31) + t.id.charCodeAt(i)) | 0;
  }
  return `${tasks.length}:${h}`;
}

/* -------------------------------------------------------------- timeline */

/**
 * §9.3 — vertical timeline in creation order, each node coloured by status.
 */
export function TaskTimeline({
  tasks,
  onOpen,
}: {
  tasks: Task[];
  onOpen: (id: string) => void;
}) {
  const { userById } = useStore();
  const ordered = useMemo(
    () => [...tasks].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [tasks],
  );

  if (ordered.length === 0) {
    return (
      <EmptyState
        icon={<IconTasks size={30} />}
        title="No tasks yet"
        body="Tasks will appear here once they're added to this project."
      />
    );
  }

  return (
    <Paged items={ordered} noun="tasks" pagerClassName="pb-2">
      {(rows) => (
        <ol className="relative space-y-3 py-2 pl-8">
          <span className="absolute top-3 bottom-3 left-[13px] w-px bg-line" />
          {rows.map((task) => {
            const assignee = userById(task.assigneeId);
            const running = isTimerRunning(task);
            return (
              <li key={task.id} className="relative">
                <span
                  className={cx(
                    "absolute top-4 -left-8 h-3.5 w-3.5 rounded-full border-2 border-canvas",
                    TASK_STATUS_STYLE[task.status].dot,
                    running && "ring-2 ring-brand-bright/60",
                  )}
                />
                <button
                  onClick={() => onOpen(task.id)}
                  className="group w-full rounded-xl border border-line bg-surface-2/70 px-4 py-3 text-left transition-colors hover:border-brand-bright/40 hover:bg-surface-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                      {taskLabel(task)}
                    </span>
                    <OverdueBadge task={task} />
                    <PriorityBadge priority={task.priority} />
                    <StatusBadge status={task.status} task={task} />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">
                    {assignee ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Avatar name={assignee.fullName} size={18} />
                        {assignee.fullName}
                      </span>
                    ) : null}
                    <span className="text-ink-faint">{task.department}</span>
                    <DueDate task={task} />
                    <span className="font-mono text-ink-faint">
                      {formatDuration(taskElapsedMs(task))} / {task.estimatedHours}h
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </Paged>
  );
}

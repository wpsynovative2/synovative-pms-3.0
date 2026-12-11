"use client";

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { todayISO } from "./calendar";
import { followTaskCompletion } from "./completion";
import { markWaiting } from "./dependencies";
import { ENV_FILE_VERSIONS, countEnvVariables, envByteLength } from "./env-files";
import { followPocEstimates, newTaskEstimate } from "./estimates";
import { datesParam, restampGroups, type FreedTaskDates } from "./files";
import { splitBlueprints } from "./recurrence";
import { groupCodes, taskCodeIn } from "./task-groups";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  ALL_SCOPES,
  CLIENT_COLUMNS,
  COMPANY_COLUMNS,
  CONTENT_COLUMNS,
  EMPTY_DB,
  EXPENSE_COLUMNS,
  OBC_COLUMNS,
  PROJECT_COLUMNS,
  PROPERTY_COLUMNS,
  TASK_COLUMNS,
  VENDOR_COLUMNS,
  WEBSITE_COLUMNS,
  WORKSTATION_COLUMNS,
  INVENTORY_ITEM_COLUMNS,
  loadInventoryEvents,
  loadChangeLog,
  loadInvoiceDetails,
  loadInvoiceProjects,
  loadInvoiceTasks,
  loadTaskOpens,
  WEBSITE_CREDENTIAL_COLUMNS,
  closeCollab,
  configRow,
  loadNotificationPage,
  loadScopes,
  openCollab,
  resetTaskSync,
  obcItemRow,
  obcServiceRow,
  patchColumns,
  projectRow,
  seriesColumns,
  taskRow,
  templateItemRow,
  toNotification,
  type NotificationQuery,
  type Scope,
  type ScopeFailure,
} from "./data/db";
import { getSupabase } from "./supabase/client";
import { isSupabaseConfigured } from "./supabase/config";
import type { ChangeEntityType, ChangeEntry } from "./change-log";
import { isAllotted, isContentEmpty, isDesignApproved, settleDesign, stampJourney } from "./types";
import type {
  AppNotification,
  Workstation,
  InventoryItem,
  InventoryEvent,
  NotificationType,
  TaskOpen,
  CalendarConfig,
  Client,
  CollabEntity,
  Comment,
  Company,
  ContentEntry,
  ContentPlacement,
  ContentStage,
  Database,
  DriveFolder,
  Expense,
  LinkGroup,
  MeetingMinutes,
  Obc,
  ObcAllotment,
  ObcItem,
  ObcService,
  OperationalLink,
  OutputLocation,
  Priority,
  Project,
  ProjectTemplate,
  Property,
  PropertyConfig,
  RecurrenceSeries,
  Remark,
  Review,
  ReviewDecision,
  ReviewSource,
  Role,
  Short,
  FileGroup,
  FileItem,
  ShortFields,
  ShortsPlan,
  Task,
  TaskGroup,
  TaskTemplate,
  InvoiceCall,
  CustomerContact,
  InvoiceLink,
  InvoiceProjectOption,
  InvoiceTaskOption,
  User,
  Vendor,
  Website,
  WebsiteCredential,
  WebsiteRenewal,
  WebsiteEnvFile,
} from "./types";

/*
 * Client-side state for the signed-in user, backed by Supabase.
 *
 * Reads: on sign-in the core scopes are loaded, and every other scope the first
 * time a screen reads it (Row Level Security decides what comes back). Afterwards
 * a scope already read is refetched when this user changes it, when a
 * notification arrives (someone else changed something relevant), and when the
 * tab regains focus — Realtime is used for notifications only (§19).
 *
 * Writes: each mutation updates the screen straight away, then runs against
 * Supabase. Writes are queued so they reach the database in order; if one fails
 * the user sees why and the affected scopes are reloaded, undoing the change.
 * Workflow transitions (timer, submit, review, expense verdicts) go through the
 * SECURITY DEFINER functions in supabase/migrations, which re-check every rule.
 */

/* --------------------------------------------------------------- helpers */

const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Turns Postgres / PostgREST errors into something a person can act on. */
function friendlyError(err: unknown): string {
  const e = err as { message?: string; code?: string };
  const message = e?.message ?? String(err);
  if (e?.code === "42501" || /row-level security|permission denied/i.test(message)) {
    return "You don't have permission to do that.";
  }
  if (e?.code === "23503" || /foreign key/i.test(message)) {
    return "It's still used elsewhere (for example by expenses or tasks), so it can't be removed.";
  }
  if (/websites_built_with_check/.test(message)) {
    return "The database doesn't accept that technology yet - run migration 0025_website_builds.sql.";
  }
  if (/(save|reveal)_website_env_file|website_env_files/.test(message) && /could not find/i.test(message)) {
    return "Environment files need migration 0030_website_env_files.sql to be run first.";
  }
  if (/link_groups_name_unique/.test(message)) {
    return "A group with that name already exists.";
  }
  if (e?.code === "23505" || /duplicate key|already exists/i.test(message)) {
    return "That already exists.";
  }
  if (/one_running_timer_per_user/.test(message)) {
    return "You already have a timer running — pause it first.";
  }
  if (/Failed to fetch|NetworkError|fetch failed/i.test(message)) {
    return "Can't reach the server. Check your connection and try again.";
  }
  return message;
}

/** Supabase calls resolve with `{ error }` rather than throwing. */
async function run<T extends { error: { message: string; code?: string } | null }>(
  q: PromiseLike<T>,
): Promise<T> {
  const res = await q;
  if (res.error) throw res.error;
  return res;
}

/* ------------------------------------------------------------ app state */

type AuthStatus = "starting" | "signed-out" | "loading" | "signed-in";

export interface Toast {
  id: string;
  kind: "error" | "success";
  message: string;
}

interface State {
  db: Database;
  auth: AuthStatus;
  userId: string | null;
  toasts: Toast[];
  /** Scopes that have been read at least once, or could not be (a toast said so). */
  loaded: ReadonlySet<Scope>;
}

const SERVER_STATE: State = {
  db: EMPTY_DB,
  auth: "starting",
  userId: null,
  toasts: [],
  loaded: new Set(),
};
let state: State = SERVER_STATE;

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}
const setDb = (db: Database) => setState({ db });

const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

function toast(message: string, kind: Toast["kind"] = "error") {
  const id = newId();
  setState({ toasts: [...state.toasts, { id, kind, message }] });
  window.setTimeout(() => dismissToast(id), kind === "error" ? 7000 : 3500);
}
function dismissToast(id: string) {
  if (state.toasts.some((t) => t.id === id)) {
    setState({ toasts: state.toasts.filter((t) => t.id !== id) });
  }
}

const sb = (): SupabaseClient => getSupabase();

/* ------------------------------------------------------- refresh queue */

const queuedScopes = new Set<Scope>();
let pendingWrites = 0;
let writeEpoch = 0;
let refreshing = false;
let lastFullRefresh = 0;
let lastTaskRefresh = 0;

/*
 * Returning to the tab catches up in two steps, because Supabase bills every
 * byte it sends (0031). Tasks, synced by version and so cheap, after a minute
 * away; everything else only after a quarter of an hour. Your own saves and
 * your notifications refresh what they touch in between.
 */
const TASK_REFRESH_AFTER_MS = 60_000;
const FULL_REFRESH_AFTER_MS = 15 * 60_000;

/** Scopes this session has read. No other is ever downloaded. */
const wantedScopes = new Set<Scope>();

/** Reads the given scopes again; one no screen has read yet is left for then. */
function requestRefresh(scopes: Iterable<Scope>) {
  for (const s of scopes) if (wantedScopes.has(s)) queuedScopes.add(s);
  scheduleFlush();
}

/**
 * A screen is reading this scope: download it if that has not happened yet.
 * Called while rendering, so the request waits for the render to end - which
 * also puts everything one screen reads into one round trip.
 */
function needScope(scope: Scope) {
  if (wantedScopes.has(scope) || state.auth !== "signed-in") return;
  wantedScopes.add(scope);
  queuedScopes.add(scope);
  queueMicrotask(scheduleFlush);
}

function scheduleFlush() {
  // Never apply server data over optimistic changes that haven't been written yet.
  if (pendingWrites > 0 || refreshing || queuedScopes.size === 0) return;
  if (state.auth !== "signed-in" && state.auth !== "loading") return;
  void flush();
}

/**
 * What a broken scope should say. A table PostgREST cannot find is nearly
 * always a migration that has not been run, so say that rather than leaving
 * someone to read "schema cache" and conclude their data is gone.
 */
function describeFailures(failures: ScopeFailure[]): string {
  const names = failures.map((f) => f.scope).join(", ");
  const missing = failures.some((f) => /schema cache|does not exist|find the table/i.test(f.message));
  const detail = failures[0]?.message ?? "";
  return missing
    ? `Couldn't load ${names}: ${detail}. This usually means a database migration is still to be run — everything else is unaffected, and no data has been lost.`
    : `Couldn't load ${names}: ${detail}`;
}

/*
 * A scope that keeps failing would otherwise toast on every save and every
 * time the tab regains focus. Say it once, and again only if what is broken
 * changes.
 */
let reportedFailures = "";

async function flush() {
  const scopes = Array.from(queuedScopes);
  queuedScopes.clear();
  refreshing = true;
  const epoch = writeEpoch;
  try {
    const { data, failures } = await loadScopes(sb(), scopes, state.db);
    if (writeEpoch !== epoch) {
      // A write started while we were fetching — this data may predate it.
      for (const s of scopes) queuedScopes.add(s);
    } else if (state.userId) {
      // Whatever did load is applied; a scope that failed keeps what it had.
      setState({
        db: { ...state.db, ...data },
        loaded: new Set([...state.loaded, ...scopes]),
      });
      if (failures.length === 0 && [...wantedScopes].every((s) => scopes.includes(s))) {
        lastFullRefresh = Date.now();
      }
      if (scopes.includes("tasks")) lastTaskRefresh = Date.now();
    }

    const signature = failures.map((f) => f.scope).sort().join("|");
    if (signature && signature !== reportedFailures) toast(describeFailures(failures));
    if (signature !== reportedFailures) reportedFailures = signature;
  } catch (err) {
    // loadScopes reports per-scope problems rather than throwing, so reaching
    // here means something broader went wrong - no session, no network.
    toast(`Couldn't load the latest data: ${friendlyError(err)}`);
  } finally {
    refreshing = false;
    scheduleFlush();
  }
}

/* ---------------------------------------------------------- write queue */

let chain: Promise<unknown> = Promise.resolve();

/**
 * Apply `optimistic` to the screen now, then run `write` after every earlier
 * write. Resolves to whether it succeeded; failures are shown to the user and
 * the given scopes are reloaded either way.
 */
function commit(
  scopes: Scope[],
  optimistic: ((db: Database) => Database) | null,
  write: (client: SupabaseClient) => Promise<unknown>,
): Promise<boolean> {
  let touched = scopes;
  if (optimistic) {
    // A task approved, reopened, added or removed may move its project (0022).
    const followed = followTaskCompletion(state.db, optimistic(state.db));
    setDb(followed.db);
    if (followed.touched) touched = [...scopes, "projects"];
  }
  pendingWrites += 1;
  writeEpoch += 1;
  const result = chain.then(async () => {
    try {
      await write(sb());
      return true;
    } catch (err) {
      toast(friendlyError(err));
      return false;
    } finally {
      pendingWrites -= 1;
      requestRefresh(touched);
    }
  });
  chain = result;
  return result;
}

/* ---------------------------------------------------- optimistic helpers */

/** Files deleted: out of every task waiting on them, with any dates picked (0018). */
function dropFileLinks(tasks: Task[], itemIds: string[], dates: FreedTaskDates): Task[] {
  return tasks.map((t) =>
    t.fileItemIds?.some((x) => itemIds.includes(x))
      ? {
          ...t,
          fileItemIds: t.fileItemIds.filter((x) => !itemIds.includes(x)),
          ...(dates[t.id] ?? {}),
        }
      : t,
  );
}

const mapTask = (db: Database, id: string, fn: (t: Task) => Task): Database => ({
  ...db,
  tasks: db.tasks.map((t) => (t.id === id ? fn(t) : t)),
});

function closeOpenSession(task: Task, reason: Task["sessions"][number]["endReason"], note?: string): Task {
  return {
    ...task,
    sessions: task.sessions.map((s) =>
      s.endedAt === null ? { ...s, endedAt: now(), endReason: reason, endNote: note } : s,
    ),
  };
}

function openSession(task: Task, userId: string): Task {
  if (task.sessions.some((s) => s.endedAt === null)) return task;
  return {
    ...task,
    status: "In Progress",
    sessions: [
      ...task.sessions,
      { id: newId(), userId, startedAt: now(), endedAt: null, endReason: null },
    ],
  };
}

/* ------------------------------------------------------------- session */

let initialised = false;
let channel: RealtimeChannel | null = null;
let activating: string | null = null;

function subscribeToNotifications(userId: string) {
  channel?.unsubscribe();
  channel = sb()
    .channel(`notifications:${userId}`)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "notifications",
        filter: `profile_id=eq.${userId}`,
      },
      (payload) => {
        const n = toNotification(payload.new as Record<string, unknown>);
        if (state.db.notifications.some((x) => x.id === n.id)) return;
        setDb({
          ...state.db,
          notifications: [n, ...state.db.notifications],
          unreadNotifications: state.db.unreadNotifications + (n.read ? 0 : 1),
        });
        // A notification means someone changed work this user can see. Fetch
        // what that kind of change touches, not every scope that might.
        requestRefresh(NOTIFICATION_SCOPES[n.type] ?? ["tasks"]);
      },
    )
    .subscribe();
}

/** What a notification of each kind may have changed. Anything unlisted: tasks. */
const NOTIFICATION_SCOPES: Partial<Record<NotificationType, Scope[]>> = {
  // Being given a task can open a project to you for the first time.
  task_assigned: ["tasks", "projects"],
  expense_added: ["expenses"],
  expense_reviewed: ["expenses"],
  content_allotted: ["tasks", "content"],
  website_renewal: ["websites"],
  inventory_assigned: ["inventory"],
  invoice_follow_up: ["invoices"],
};

function resetSession() {
  resetTaskSync();
  channel?.unsubscribe();
  channel = null;
  queuedScopes.clear();
  wantedScopes.clear();
  reportedFailures = "";
  setState({ db: EMPTY_DB, auth: "signed-out", userId: null, loaded: new Set() });
}

/**
 * Scopes every screen needs, loaded on signing in. The rest are downloaded when
 * a screen first reads them (SLICE_SCOPE): Supabase bills every byte, and most
 * people never open most modules.
 */
const CORE_SCOPES: Scope[] = ["master", "users", "projects", "tasks", "calendar"];

/** Load this user's workspace and check their profile may use the app. */
async function activate(userId: string): Promise<{ ok: boolean; error?: string }> {
  if (activating === userId) return { ok: true };
  activating = userId;
  resetTaskSync();
  queuedScopes.clear();
  wantedScopes.clear();
  for (const s of CORE_SCOPES) wantedScopes.add(s);
  setState({ auth: "loading", userId, loaded: new Set() });
  try {
    // The core scopes are not optional: without users there is no way to tell
    // whether this login may be here at all, so a failure is fatal to sign-in.
    const { data, failures } = await loadScopes(sb(), CORE_SCOPES);
    if (failures.length) throw new Error(describeFailures(failures));
    const full = { ...EMPTY_DB, ...data };
    const me = full.users.find((u) => u.id === userId);
    if (!me) {
      await sb().auth.signOut();
      resetSession();
      return { ok: false, error: "This login has no profile yet. Ask an administrator to add you." };
    }
    if (!me.active) {
      await sb().auth.signOut();
      resetSession();
      return { ok: false, error: "This account is deactivated." };
    }
    // All of it is fresh: coming back to the tab has nothing to catch up on yet.
    lastFullRefresh = Date.now();
    lastTaskRefresh = Date.now();
    setState({ db: full, auth: "signed-in", userId, loaded: new Set(CORE_SCOPES) });
    subscribeToNotifications(userId);
    return { ok: true };
  } catch (err) {
    resetSession();
    return { ok: false, error: `Couldn't load your workspace: ${friendlyError(err)}` };
  } finally {
    activating = null;
  }
}

async function init() {
  if (initialised) return;
  initialised = true;
  if (!isSupabaseConfigured) {
    setState({ auth: "signed-out" });
    return;
  }

  const client = sb();
  const {
    data: { session },
  } = await client.auth.getSession();
  if (session?.user) {
    const result = await activate(session.user.id);
    if (!result.ok && result.error) toast(result.error);
  } else {
    setState({ auth: "signed-out" });
  }

  client.auth.onAuthStateChange((event, next) => {
    if (event === "SIGNED_OUT") {
      resetSession();
    } else if (event === "SIGNED_IN" && next?.user && next.user.id !== state.userId) {
      void activate(next.user.id);
    }
  });

  // Catch up on anything that changed while the tab was in the background.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || state.auth !== "signed-in") return;
    const now = Date.now();
    if (now - lastFullRefresh > FULL_REFRESH_AFTER_MS) requestRefresh(ALL_SCOPES);
    else if (now - lastTaskRefresh > TASK_REFRESH_AFTER_MS) requestRefresh(["tasks"]);
  });
}

/* ------------------------------------------------------ read on demand */

/**
 * The scope behind each slice that is not loaded on signing in. Reading the
 * slice is what downloads it, so no page has to remember to ask. Comments and
 * minutes are not here: they are read for one record at a time (watchCollab).
 */
const SLICE_SCOPE = {
  expenses: "expenses",
  vendors: "vendors",
  projectTemplates: "templates",
  taskTemplates: "templates",
  notifications: "notifications",
  unreadNotifications: "notifications",
  linkGroups: "links",
  operationalLinks: "links",
  companies: "crm",
  clients: "crm",
  properties: "crm",
  obcs: "crm",
  contentEntries: "content",
  websites: "websites",
  websiteCredentials: "websites",
  websiteRenewals: "websites",
  websiteEnvFiles: "websites",
  invoices: "invoices",
  invoiceCalls: "invoices",
  invoiceLinks: "invoices",
  customerContacts: "invoices",
  workstations: "inventory",
  inventoryItems: "inventory",
} as const satisfies Partial<Record<keyof Database, Scope>>;

/** `db` for the screens, where reading a slice downloads its scope. */
function readOnDemand(db: Database): Database {
  const out = { ...db };
  for (const slice of Object.keys(SLICE_SCOPE) as (keyof typeof SLICE_SCOPE)[]) {
    const value = db[slice];
    Object.defineProperty(out, slice, {
      enumerable: true,
      get() {
        needScope(SLICE_SCOPE[slice]);
        return value;
      },
    });
  }
  return out;
}

/* ------------------------------------------------------- admin API calls */

async function callAdmin(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return { ok: false, error: json.error ?? `Request failed (${res.status}).` };
    requestRefresh(["users"]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: friendlyError(err) };
  }
}

/* ------------------------------------------------------------- context */

export interface SubmissionInput {
  outputLocation: OutputLocation;
  driveLink?: string;
  description: string;
  /** Content Bank submissions: a link to every piece on the task. */
  links?: string[];
}

export interface ReviewInput {
  decision: ReviewDecision;
  source?: ReviewSource;
  remarks: string;
  newAssigneeId?: string;
  newDueDate?: string;
}

/**
 * A project to create. The CRM chain is optional: only a project converted
 * from an OBC carries one, and everything raised by hand leaves it empty.
 */
export type NewProjectInput = Omit<
  Project,
  | "id"
  | "createdAt"
  | "createdBy"
  | "companyId"
  | "clientId"
  | "clientIds"
  | "propertyId"
  | "obcId"
> &
  Partial<Pick<Project, "companyId" | "clientId" | "clientIds" | "propertyId" | "obcId">>;

/**
 * A task created in the same breath as its project, with its dates already
 * resolved — a template's row as the creator edited it, or one typed straight
 * into the form. Both arrive the same way, because by the time Create is
 * pressed there is no difference between them.
 */
export type NewProjectTaskInput = Pick<
  Task,
  | "title"
  | "description"
  | "department"
  | "assigneeId"
  | "priority"
  | "estimatedHours"
  | "startDate"
  | "dueDate"
  | "tags"
> &
  // As with NewTaskInput: a plain task says nothing and gets one, and only a
  // content task fills these in.
  Partial<
    Pick<
      Task,
      | "kind"
      | "contentCount"
      | "contentTypes"
      | "contentPlacements"
      | "durationDays"
      | "threeDCategories"
      | "threeDSoftware"
      | "shotsBrief"
      | "cameraAngles"
      | "estimateIsManual"
    >
  > & {
    /**
     * Rows of one project wait on each other before any of them has an id, so
     * a row names the one it waits on by the caller's key (0014). The row
     * waited on comes first.
     */
    key?: string;
    dependsOnKey?: string;
  };

export interface ProjectWithTasksInput {
  project: NewProjectInput;
  /** Empty creates the project on its own. */
  tasks: NewProjectTaskInput[];
}

export type TaskGroupInput = Pick<
  TaskGroup,
  "name" | "description" | "clientSupeNotes" | "leadNote" | "generalNotes"
>;

/** What Shorts and a short are saved with (0035). */
export type ShortInput = ShortFields;

const shortColumns = (s: ShortInput) => ({
  title: s.title,
  frames: s.frames,
  description: s.description,
  client_supe_notes: s.clientSupeNotes,
  lead_note: s.leadNote,
  general_notes: s.generalNotes,
});

const taskGroupColumns = (g: TaskGroupInput) => ({
  name: g.name,
  description: g.description,
  client_supe_notes: g.clientSupeNotes,
  lead_note: g.leadNote,
  general_notes: g.generalNotes,
});

export type NewTaskInput = Omit<
  Task,
  | "id"
  | "createdAt"
  | "createdBy"
  | "sessions"
  | "submissions"
  | "reviews"
  | "remarks"
  | "kind"
  | "contentCount"
  | "contentTypes"
> &
  // A plain task is the overwhelming default, so callers say nothing and get
  // one; only the content-task form fills these in.
  Partial<Pick<Task, "kind" | "contentCount" | "contentTypes" | "contentPlacements">>;

export interface NewUserInput {
  fullName: string;
  email: string;
  /** Temporary — the user must change it at first sign-in (§6). */
  password: string;
  role: Role;
  departments: string[];
  /** Hours per working day; defaults to a standard day when left out. */
  capacityHoursPerDay?: number;
}

export type UserPatch = Partial<
  Pick<
    User,
    "fullName" | "email" | "role" | "departments" | "active" | "capacityHoursPerDay"
  >
> & {
  /** Resets the password and asks the user to change it again. */
  password?: string;
};

/** A link and where it goes: an existing group, or a new one created with it. */
export interface LinkInput {
  groupId?: string;
  newGroupName?: string;
  name: string;
  url: string;
}

/* ------------------------------------------------------------- CRM inputs */

export type CompanyInput = Omit<Company, "id" | "createdBy" | "createdAt">;
export type ClientInput = Omit<Client, "id" | "createdBy" | "createdAt">;

/** Configs come in with the property; the whole list is rewritten on save. */
export type PropertyInput = Omit<
  Property,
  "id" | "createdBy" | "createdAt" | "folders" | "driveFolderId" | "driveFolderUrl"
>;

export type ObcInput = Omit<
  Obc,
  "id" | "code" | "createdBy" | "createdAt" | "status" | "projectId" | "submittedAt" | "convertedAt"
>;

/**
 * Writing a piece. The stage and the allotment are deliberately not here: they
 * are moved only by `setContentStage` and `allotContent`, which re-check the
 * rule in the database.
 */
export type ContentInput = Omit<
  ContentEntry,
  | "id"
  | "createdBy"
  | "createdAt"
  | "stage"
  | "scheduledOn"
  | "carryMonth"
  | "deliveryDate"
  | "startedAt"
  | "startedBy"
  | "readyAt"
  | "allottedAt"
  | "completedAt"
  | "allottedTo"
  | "allottedTaskId"
  | "motionAllottedTo"
  | "motionAllottedTaskId"
  | "slot"
>;

/**
 * Who a piece is handed to, and the task of theirs it is for: one they
 * already hold on the project, or a new one raised in the same step (0025).
 */
export interface SplitContentInput {
  pieceIds: string[];
  title: string;
  assigneeId: string;
  startDate: string;
  dueDate: string;
  estimatedHours: number;
  priority: Priority;
}

export type ContentAllotment =
  | { userId: string; taskId: string }
  | { userId: string; newTask: NewTaskInput };

export type MinutesInput = Omit<MeetingMinutes, "id" | "createdBy" | "createdAt">;

/** What the Drive route hands back once the folder tree exists. */
export interface DriveResult {
  folderId: string;
  url: string;
  folders: { name: string; folderId: string; url: string }[];
}

/** What the project Drive route hands back: the folder and its two areas (0015). */
export interface ProjectDriveFolders {
  folderId: string;
  csfFolderId: string;
  team3dFolderId: string;
}

type Result = Promise<{ ok: boolean; error?: string }>;

interface StoreValue {
  /** Everything the signed-in user may see, minus repeating blueprints. */
  db: Database;
  /**
   * Repeating projects and individual tasks are blueprints (0009): the plan
   * each occurrence is copied from. They live on the Recurrence page only, so
   * they are kept out of `db` and handed out here.
   */
  blueprints: { projects: Project[]; tasks: Task[] };
  /** False until we know who is signed in and their data has loaded. */
  ready: boolean;
  /** False when .env.local lacks the Supabase keys. */
  configured: boolean;
  currentUser: User | null;
  toasts: Toast[];
  showToast: (message: string, kind?: Toast["kind"]) => void;
  dismissToast: (id: string) => void;

  login: (email: string, password: string) => Result;
  logout: () => Promise<void>;
  changePassword: (password: string) => Result;

  /** Accepts null: a project may have no leader and a task no assignee. */
  userById: (id: string | null | undefined) => User | undefined;
  projectById: (id: string) => Project | undefined;
  taskById: (id: string) => Task | undefined;
  vendorById: (id: string) => Vendor | undefined;

  createUser: (input: NewUserInput) => Result;
  updateUser: (id: string, patch: UserPatch) => Result;
  deleteUser: (id: string) => Result;

  createProject: (input: NewProjectInput) => Project;
  createProjectWithTasks: (input: ProjectWithTasksInput) => Project;
  updateProject: (id: string, patch: Partial<Project>) => void;
  deleteProject: (id: string) => void;
  /**
   * A repeat made today rather than on its date (0049). skipNext: it stands for
   * the upcoming date, which then creates nothing; otherwise it is an extra.
   */
  createOccurrenceNow: (kind: "project" | "task", sourceId: string, skipNext: boolean) => Promise<boolean>;

  createTask: (input: NewTaskInput) => Task;
  updateTask: (id: string, patch: Partial<Task>) => void;
  /** Hand a task to someone, or take it off them (0016). */
  assignTask: (taskId: string, assigneeId: string | null) => void;
  deleteTask: (id: string) => void;
  addRemark: (taskId: string, text: string) => void;

  /** 3D task groups (0022). */
  createTaskGroup: (projectId: string, input: TaskGroupInput, parentId?: string | null) => TaskGroup;
  updateTaskGroup: (id: string, input: TaskGroupInput) => void;
  deleteTaskGroup: (id: string) => void;
  saveShortsPlan: (projectId: string, input: ShortInput) => void;
  createShort: (projectId: string, input: ShortInput) => Short;
  updateShort: (id: string, input: ShortInput) => void;
  deleteShort: (id: string) => void;

  /** Files to receive (0016). */
  createFileGroup: (projectId: string, name: string) => FileGroup;
  renameFileGroup: (id: string, name: string) => void;
  deleteFileGroup: (id: string, dates?: FreedTaskDates) => void;
  addFileItem: (groupId: string, name: string) => void;
  /** `received: true` ticks a file in for good: there is no taking it back (0020). */
  updateFileItem: (id: string, patch: { name?: string; received?: true }) => void;
  deleteFileItem: (id: string, dates?: FreedTaskDates) => void;

  startTimer: (taskId: string) => void;
  pauseTimer: (taskId: string, note?: string) => void;
  switchTimer: (fromTaskId: string, toTaskId: string) => void;
  submitTask: (taskId: string, input: SubmissionInput) => void;
  reviewTask: (taskId: string, input: ReviewInput) => void;

  createExpense: (input: Omit<Expense, "id" | "createdAt" | "createdBy" | "status">) => void;
  updateExpense: (id: string, patch: Partial<Expense>) => void;
  deleteExpense: (id: string) => void;
  reviewExpense: (id: string, approved: boolean, remarks?: string) => void;

  createVendor: (input: Omit<Vendor, "id">) => void;
  updateVendor: (id: string, patch: Partial<Vendor>) => void;
  deleteVendor: (id: string) => void;

  /** Websites (0020). */
  createWebsite: (input: WebsiteInput) => Website;
  updateWebsite: (id: string, patch: Partial<WebsiteInput>) => void;
  deleteWebsite: (id: string) => void;
  /** A new login, or changes to one; `password` is only sent when given. */
  saveWebsiteCredential: (input: WebsiteCredentialInput) => void;
  deleteWebsiteCredential: (id: string) => void;
  /** Reads one password from the database, which logs that it was read. */
  revealWebsitePassword: (credentialId: string) => Promise<string>;
  /** The renewal is done: recorded, and the due date moves on a year. */
  markWebsiteRenewed: (websiteId: string, amount: number | null, note: string) => void;
  /** A new version of a site's environment file, encrypted in Vault (0030). */
  saveWebsiteEnvFile: (input: WebsiteEnvFileInput) => void;
  deleteWebsiteEnvFile: (id: string) => void;
  /** Reads one version's contents from Vault; the database logs the read and why. */
  revealWebsiteEnvFile: (id: string, action: "view" | "download") => Promise<string>;

  /**
   * Invoices from Zoho Books (0009). Fetching, syncing and refetching run on
   * the server (/api/zoho/invoices); these cover what the browser does.
   */
  /** Replace what an invoice bills for: these projects and individual tasks (0012). */
  setInvoiceLinks: (invoiceId: string, projectIds: string[], taskIds: string[]) => void;
  deleteInvoice: (id: string) => void;
  /** Reload the list after the server has written invoices. */
  refreshInvoices: () => void;
  /** The full invoice as Books returned it; read it with readInvoice(). */
  invoiceDetails: (id: string) => Promise<unknown>;
  invoiceProjects: () => Promise<InvoiceProjectOption[]>;
  invoiceTasks: () => Promise<InvoiceTaskOption[]>;
  /**
   * Payment follow-ups (0011). Logs one call per input — one phone call can
   * cover several of a company's invoices — in a single write, and sets each
   * of those invoices' next call to `next`, or clears it when `next` is null:
   * the call just made settles whatever was scheduled.
   */
  logInvoiceCalls: (inputs: InvoiceCallInput[], next: InvoiceNextCall | null) => void;
  /** Set, move or (null) clear these invoices' next call without logging one. */
  scheduleInvoiceCalls: (invoiceIds: string[], next: InvoiceNextCall | null) => void;
  deleteInvoiceCall: (id: string) => void;
  /**
   * A customer's contact person added (or edited) here (0014). Books' own
   * contacts are rewritten on every fetch, so only `pms` ones are edited.
   */
  saveCustomerContact: (input: CustomerContactInput) => CustomerContact;
  deleteCustomerContact: (id: string) => void;

  /** System Inventory (0011). The ID or code is filled in when the save comes back. */
  addInventoryItem: (input: InventoryItemInput, placement?: InventoryPlacement) => InventoryItem;
  updateInventoryItem: (id: string, patch: Partial<InventoryItemInput>) => void;
  deleteInventoryItem: (id: string) => void;
  installInventoryItem: (itemId: string, cabinetId: string, note?: string) => void;
  placeInventoryItem: (itemId: string, workstationId: string, note?: string) => void;
  /** Take it out of wherever it is and set what it is now; also how a spare changes status. */
  removeInventoryItem: (itemId: string, status: "Spare" | "Under repair" | "Retired", note?: string) => void;
  addWorkstation: (input: WorkstationInput) => Workstation;
  updateWorkstation: (id: string, patch: Partial<WorkstationInput>) => void;
  deleteWorkstation: (id: string) => void;
  assignWorkstation: (id: string, profileId: string | null, note?: string) => void;
  /** History is read when a drawer opens, not kept in the store. */
  inventoryHistory: (
    target: { itemId: string } | { workstationId: string },
  ) => Promise<InventoryEvent[]>;

  /** Records that the signed-in user opened a task (0028). Fire and forget. */
  logTaskOpen: (taskId: string) => void;
  /** One person's task opens between two instants, read when the Activity tab asks. */
  taskOpensFor: (profileId: string, fromISO: string, toISO: string) => Promise<TaskOpen[]>;
  /** The last few changes on a project, task or piece (0047). */
  changeLogFor: (entityType: ChangeEntityType, entityId: string) => Promise<ChangeEntry[]>;
  /** Asks for these scopes; true once they have arrived. See ScopeGate. */
  scopesReady: (scopes: readonly Scope[]) => boolean;
  /** Reads the comments and minutes of these records until the returned call. */
  watchCollab: (ids: string[]) => () => void;

  saveProjectTemplate: (t: ProjectTemplate) => void;
  deleteProjectTemplate: (id: string) => void;
  saveTaskTemplate: (t: TaskTemplate) => void;
  deleteTaskTemplate: (id: string) => void;

  updateCalendar: (patch: Partial<CalendarConfig>) => void;

  markNotificationRead: (n: AppNotification) => void;
  markAllNotificationsRead: () => void;
  /** One page of the inbox, straight from the database. */
  notificationPage: (query: NotificationQuery) => Promise<{ rows: AppNotification[]; total: number }>;

  createLink: (input: LinkInput) => void;
  updateLink: (id: string, input: LinkInput) => void;
  deleteLink: (id: string) => void;
  renameLinkGroup: (id: string, name: string) => void;
  deleteLinkGroup: (id: string) => void;

  companyById: (id: string | null | undefined) => Company | undefined;
  clientById: (id: string | null | undefined) => Client | undefined;
  propertyById: (id: string | null | undefined) => Property | undefined;
  obcById: (id: string | null | undefined) => Obc | undefined;

  /** Master data — Super Admin only; Row Level Security is the real guard. */
  addDepartment: (name: string) => void;
  removeDepartment: (name: string) => void;
  addService: (name: string) => void;
  removeService: (name: string) => void;

  createCompany: (input: CompanyInput) => Company;
  updateCompany: (id: string, patch: Partial<CompanyInput>) => void;
  deleteCompany: (id: string) => void;

  createClient: (input: ClientInput) => Client;
  updateClient: (id: string, patch: Partial<ClientInput>) => void;
  deleteClient: (id: string) => void;

  createProperty: (input: PropertyInput) => Property;
  updateProperty: (id: string, patch: Partial<PropertyInput>) => void;
  deleteProperty: (id: string) => void;
  /** Records the folder tree the Drive route just created. */
  saveDriveFolders: (propertyId: string, result: DriveResult) => void;
  saveProjectDrive: (projectId: string, folders: ProjectDriveFolders) => void;
  setProjectDescription: (projectId: string, description: string) => void;

  createObc: (input: ObcInput) => Obc;
  updateObc: (id: string, patch: Partial<ObcInput>) => void;
  deleteObc: (id: string) => void;
  submitObc: (id: string) => void;
  /** Raises a project (and its opening tasks) for the given delivery services. */
  convertObc: (
    id: string,
    project: NewProjectInput,
    serviceIds: string[],
    tasks?: NewProjectTaskInput[],
  ) => Project;
  /** Points delivery services at work that already exists. */
  allotObcServices: (id: string, serviceIds: string[], to: ObcAllotment) => void;

  createContentEntry: (input: ContentInput) => ContentEntry;
  updateContentEntry: (id: string, patch: Partial<ContentInput>) => void;
  deleteContentEntry: (id: string) => void;

  /** Hand a piece to someone on one of their tasks, or take it back (null). */
  /**
   * Hands a piece on; null takes it back. A Static to Motion piece also takes
   * `reel`, the reel editing part, allotted in the same go (0022).
   */
  /** A Content Writers Team Leader gives an unassigned content task to a writer (0024). */
  assignContentTask: (taskId: string, userId: string) => void;
  /** Moves picked pieces of a content task onto a new one (0024). */
  splitContentTask: (taskId: string, input: SplitContentInput) => Promise<boolean>;
  allotContent: (
    entryId: string,
    allotment: ContentAllotment | null,
    reel?: ContentAllotment | null,
  ) => void;
  /**
   * Where the piece has got to after writing. Scheduled takes the day it goes
   * out, Carry Forwarded the month it moves to (any date in it).
   */
  setContentStage: (entryId: string, stage: ContentStage | null, date?: string | null) => void;
  /** When the piece is to be delivered; null clears it (0012). */
  setContentDeliveryDate: (entryId: string, date: string | null) => void;
  /** SMM or WhatsApp Share, set from the piece's page by a manager (0039). */
  setContentPlacement: (entryId: string, placement: ContentPlacement) => void;
  /** The writer presses Start Writing on a piece of their task (0027). */
  startContentPiece: (entryId: string) => void;

  addComment: (entityType: CollabEntity, entityId: string, body: string) => void;
  deleteComment: (id: string) => void;
  saveMinutes: (input: MinutesInput, id?: string) => void;
  deleteMinutes: (id: string) => void;
}

const StoreContext = createContext<StoreValue | null>(null);

/**
 * A task's links, once the tasks they join exist (0021). The database works out
 * the dates from them, so this always follows the task rows.
 */
async function insertTaskLinks(c: SupabaseClient, tasks: Task[]) {
  const rows = tasks.flatMap((t) =>
    (t.dependsOnTaskIds ?? []).map((id) => ({ task_id: t.id, depends_on_task_id: id })),
  );
  if (rows.length) await run(c.from("task_dependencies").insert(rows));
}

/**
 * The opening tasks of a project being created, with every date clamped to the
 * project window here rather than at each call site — a form that laid a task
 * out against an older deadline can never push one outside it. A task waiting
 * on another is the exception: its dates follow the chain, and running past
 * the deadline is flagged rather than squeezed (0014).
 */
function projectTaskRows(project: Project, tasks: NewProjectTaskInput[]): Task[] {
  const clamp = (iso: string) =>
    iso < project.startDate ? project.startDate : iso > project.deadline ? project.deadline : iso;
  const ids = tasks.map(() => newId());
  const idByKey = new Map(tasks.flatMap((t, i) => (t.key ? [[t.key, ids[i]] as const] : [])));
  return tasks.map((row, i) => {
    const { key, dependsOnKey, ...input } = row;
    void key;
    const dependsOnTaskId =
      input.kind !== "content" && dependsOnKey ? (idByKey.get(dependsOnKey) ?? null) : null;
    const startDate = dependsOnTaskId ? input.startDate : clamp(input.startDate);
    const dueDate = input.dueDate < startDate ? startDate : input.dueDate;
    return {
      ...input,
      // After the spread, not before it: a caller passing `kind: undefined`
      // outright would otherwise beat a default written above it.
      kind: input.kind ?? "standard",
      contentCount: input.kind === "content" ? (input.contentCount ?? 0) : 0,
      contentTypes: input.kind === "content" ? (input.contentTypes ?? []) : [],
      contentPlacements: input.kind === "content" ? (input.contentPlacements ?? []) : [],
      // A row left at the default estimate is the database's to keep up (0031).
      ...newTaskEstimate(input.kind, input.estimatedHours, input.estimateIsManual),
      dependsOnTaskIds: dependsOnTaskId ? [dependsOnTaskId] : [],
      durationDays: dependsOnTaskId ? (input.durationDays ?? 0) : null,
      id: ids[i],
      projectId: project.id,
      status: "Not Started" as const,
      startDate,
      dueDate: dependsOnTaskId ? dueDate : clamp(dueDate),
      createdBy: me(),
      createdAt: now(),
      sessions: [],
      submissions: [],
      reviews: [],
      remarks: [],
    };
  });
}

/* -------------------------------------------------------- the mutations */

// Module-level so their identity is stable and the context value stays cheap.

const me = () => state.userId ?? "";

const actions = {
  /* ------------------------------------------------------------ auth */

  async login(email: string, password: string) {
    if (!isSupabaseConfigured) return { ok: false, error: "Supabase isn't configured yet." };
    const { data, error } = await sb().auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    if (error || !data.user) {
      return {
        ok: false,
        error: /invalid login/i.test(error?.message ?? "")
          ? "Incorrect email or password."
          : friendlyError(error),
      };
    }
    return activate(data.user.id);
  },

  async logout() {
    await sb().auth.signOut();
    resetSession();
  },

  async changePassword(password: string) {
    const { error } = await sb().auth.updateUser({ password });
    if (error) return { ok: false, error: friendlyError(error) };
    const ok = await commit(
      ["users"],
      (db) => ({
        ...db,
        users: db.users.map((u) => (u.id === me() ? { ...u, mustChangePassword: false } : u)),
      }),
      (c) => run(c.from("profiles").update({ must_change_password: false }).eq("id", me())),
    );
    return ok ? { ok: true } : { ok: false, error: "Password changed, but the profile didn't update." };
  },

  /* ----------------------------------------------------------- users */

  createUser: (input: NewUserInput) => callAdmin("/api/admin/users", "POST", input),
  updateUser: (id: string, patch: UserPatch) =>
    callAdmin(`/api/admin/users/${id}`, "PATCH", patch),
  deleteUser: (id: string) => callAdmin(`/api/admin/users/${id}`, "DELETE"),

  /* -------------------------------------------------------- projects */

  createProject(input: NewProjectInput): Project {
    const project: Project = { ...withoutCrmChain(input), id: newId(), createdBy: me(), createdAt: now() };
    void commit(
      ["projects"],
      (db) => ({ ...db, projects: [project, ...db.projects] }),
      async (c) => {
        await insertProject(c, project);
      },
    );
    return project;
  },

  /**
   * The project and its opening tasks in one write. Tasks arrive with their
   * dates already worked out — the form owns that, because it is where they
   * can be seen and changed — and are clamped to the project window here so
   * nothing can land outside it whatever the caller did. Unassigned tasks are
   * still created: the work is planned now and handed out later (§13).
   */
  createProjectWithTasks({ project, tasks }: ProjectWithTasksInput): Project {
    const created: Project = {
      ...withoutCrmChain(project),
      id: newId(),
      createdBy: me(),
      createdAt: now(),
    };
    const rows = projectTaskRows(created, tasks);

    const blueprint = !!created.recurrence;
    void commit(
      blueprint
        ? ["projects", "tasks", "content", "notifications"]
        : withSlots(["projects", "tasks"], rows.some((t) => t.kind === "content")),
      (db) => ({ ...db, projects: [created, ...db.projects], tasks: [...db.tasks, ...rows] }),
      async (c) => {
        await insertProject(c, created);
        if (rows.length) {
          await run(c.from("tasks").insert(rows.map((t) => ({ ...taskRow(t), created_by: me() }))));
          await insertTaskLinks(c, rows);
        }
        // A blueprint whose first date is today is copied now, not at 00:05.
        if (blueprint) await run(c.rpc("run_due_recurrences"));
      },
    );
    return created;
  },

  updateProject(id: string, patch: Partial<Project>) {
    // Moving a blueprint's first date to today makes it due now.
    const blueprint = !!state.db.projects.find((p) => p.id === id)?.recurrence;
    void commit(
      blueprint ? ["projects", "tasks", "content", "notifications"] : ["projects"],
      (db) => ({ ...db, projects: db.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)) }),
      async (c) => {
        const columns: Record<string, unknown> = patchColumns(patch, PROJECT_COLUMNS);
        if ("recurrence" in patch) Object.assign(columns, seriesColumns(patch.recurrence));
        if (Object.keys(columns).length) {
          await run(c.from("projects").update(columns).eq("id", id));
        }
        if (patch.services) {
          await run(c.from("project_services").delete().eq("project_id", id));
          if (patch.services.length) {
            await run(
              c.from("project_services").insert(patch.services.map((service) => ({ project_id: id, service }))),
            );
          }
        }
        if (patch.memberIds) {
          await run(c.from("project_members").delete().eq("project_id", id));
          if (patch.memberIds.length) {
            await run(
              c
                .from("project_members")
                .insert(patch.memberIds.map((profile_id) => ({ project_id: id, profile_id }))),
            );
          }
        }
        if (blueprint && patch.startDate) await run(c.rpc("run_due_recurrences"));
      },
    );
  },

  createOccurrenceNow(kind: "project" | "task", sourceId: string, skipNext: boolean) {
    // Made by the database, laid out as a scheduled copy; reload what it made.
    return commit(["projects", "tasks", "content", "notifications"], null, (c) =>
      run(
        c.rpc("create_occurrence_now", {
          p_kind: kind,
          p_source_id: sourceId,
          p_skip_next: skipNext,
        }),
      ),
    );
  },

  deleteProject(id: string) {
    void commit(
      ["projects", "tasks", "expenses"],
      (db) => ({
        ...db,
        projects: db.projects.filter((p) => p.id !== id),
        tasks: db.tasks.filter((t) => t.projectId !== id),
        expenses: db.expenses.filter((e) => e.projectId !== id),
      }),
      (c) => run(c.from("projects").delete().eq("id", id)),
    );
  },

  /* ----------------------------------------------------------- tasks */

  createTask(input: NewTaskInput): Task {
    // Shown straight away; the database hands out the real number (0022).
    const group = state.db.taskGroups.find((g) => g.id === input.groupId);
    const groupCode = group ? groupCodes(state.db.taskGroups).get(group.id) : undefined;
    const groupNumber = group
      ? Math.max(
          0,
          ...state.db.tasks.filter((t) => t.groupId === group.id).map((t) => t.groupNumber ?? 0),
        ) + 1
      : null;
    // A cam of a short is numbered the same way (0035).
    const short = state.db.shorts.find((x) => x.id === input.shortId);
    const shortNumber = short
      ? Math.max(
          0,
          ...state.db.tasks.filter((t) => t.shortId === short.id).map((t) => t.shortNumber ?? 0),
        ) + 1
      : null;
    const task: Task = {
      kind: "standard",
      contentCount: 0,
      contentTypes: [],
      ...input,
      // Shown as the database will save it: left at the default, it is kept there (0031).
      ...newTaskEstimate(input.kind, input.estimatedHours, input.estimateIsManual),
      groupNumber,
      shortNumber,
      code: groupCode
        ? taskCodeIn(groupCode, groupNumber)
        : short
          ? taskCodeIn(`Cam${short.number}`, shortNumber)
          : undefined,
      // Only individual tasks repeat on their own; project tasks repeat with their project.
      recurrence: input.projectId === null ? (input.recurrence ?? null) : null,
      id: newId(),
      createdBy: me(),
      createdAt: now(),
      sessions: [],
      submissions: [],
      reviews: [],
      remarks: [],
    };
    const blueprint = !!task.recurrence;
    void commit(
      // A content task's slots are laid out by the database (0026).
      blueprint ? ["tasks", "notifications"] : withSlots(["tasks"], task.kind === "content"),
      (db) => ({ ...db, tasks: [...db.tasks, task] }),
      async (c) => {
        await run(
          c.from("tasks").insert({
            ...taskRow(task),
            created_by: me(),
            ...seriesColumns(task.recurrence),
          }),
        );
        await insertTaskLinks(c, [task]);
        // A repeating task whose first date is today is copied now.
        if (blueprint) await run(c.rpc("run_due_recurrences"));
      },
    );
    return task;
  },

  updateTask(id: string, patch: Partial<Task>) {
    const before = state.db.tasks.find((t) => t.id === id);
    if (!before) return;
    const reassigned = !!patch.assigneeId && patch.assigneeId !== before.assigneeId;
    // Handing a task to someone else puts it back at the start (§12.2 parallel).
    const status = reassigned ? (patch.status ?? "Not Started") : (patch.status ?? before.status);
    const effective: Partial<Task> = { ...patch, status };
    const isIndividual = (patch.projectId ?? before.projectId) === null;
    // Slots follow a content task's target, assignee and title (0026).
    const slotsMove =
      before.kind === "content" &&
      ("contentCount" in patch ||
        "contentTypes" in patch ||
        "contentPlacements" in patch ||
        "assigneeId" in patch ||
        "title" in patch);
    // Content allotted to this task goes with it to the new assignee (0014).
    const assigneeMoved =
      "assigneeId" in patch && (patch.assigneeId ?? null) !== (before.assigneeId ?? null);
    const allotmentMoves =
      assigneeMoved &&
      state.db.contentEntries.some((e) => e.allottedTaskId === id || e.motionAllottedTaskId === id);

    // Filed into a group now: shown straight away, numbered by the database (0022).
    const filedIn =
      patch.groupId && !before.groupId
        ? state.db.taskGroups.find((g) => g.id === patch.groupId)
        : undefined;
    const filed = filedIn
      ? (() => {
          const groupNumber =
            Math.max(
              0,
              ...state.db.tasks.filter((t) => t.groupId === filedIn.id).map((t) => t.groupNumber ?? 0),
            ) + 1;
          const groupCode = groupCodes(state.db.taskGroups).get(filedIn.id);
          return { groupNumber, code: groupCode ? taskCodeIn(groupCode, groupNumber) : undefined };
        })()
      : {};
    // Only the links that change: writing one again would reset a task's dates.
    const links = patch.dependsOnTaskIds;
    const had = before.dependsOnTaskIds ?? [];
    const linksGone = links ? had.filter((x) => !links.includes(x)) : [];
    const linksNew = links ? links.filter((x) => !had.includes(x)) : [];

    // Set to Approved here by a reviewer: the same as approving it (0037).
    const approving = status === "Approved" && before.status !== "Approved";
    // Moved off Approved, however: the design is reopened (0045).
    const unapproving = before.status === "Approved" && status !== "Approved";
    const designMoves = (approving || unapproving) && designsContent(state.db, id);
    void commit(
      withSlots(["tasks"], slotsMove || allotmentMoves || designMoves),
      (db) => {
        const updated = mapTask(db, id, (t) => ({ ...t, ...effective, ...filed }));
        const next =
          (designMoves &&
            (approving ? completeContentDesign(updated, id) : reopenContentDesign(updated, id))) ||
          updated;
        if (!allotmentMoves) return next;
        return {
          ...next,
          contentEntries: next.contentEntries.map((e) =>
            e.allottedTaskId === id || e.motionAllottedTaskId === id
              ? stampJourney(e, {
                  ...e,
                  ...(e.allottedTaskId === id ? { allottedTo: patch.assigneeId ?? null } : {}),
                  ...(e.motionAllottedTaskId === id
                    ? { motionAllottedTo: patch.assigneeId ?? null }
                    : {}),
                })
              : e,
          ),
        };
      },
      async (c) => {
        const columns: Record<string, unknown> = patchColumns(effective, TASK_COLUMNS);
        if ("recurrence" in patch) {
          Object.assign(columns, seriesColumns(isIndividual ? patch.recurrence : null));
        }
        // Gone first and new last, so the row always has its days to complete
        // while it has a link, which the database insists on (0021).
        if (linksGone.length) {
          await run(
            c
              .from("task_dependencies")
              .delete()
              .eq("task_id", id)
              .in("depends_on_task_id", linksGone),
          );
        }
        await run(c.from("tasks").update(columns).eq("id", id));
        await insertTaskLinks(c, linksNew.length ? [{ ...before, dependsOnTaskIds: linksNew }] : []);
      },
    );
  },

  /**
   * Hands a task to someone, or takes it off them (null), through
   * assign_task() - the one way a Team Leader may change a task they did not
   * create (0016). It starts again at Not Started and the old assignee's timer
   * closes; the database records the change.
   */
  assignTask(taskId: string, assigneeId: string | null) {
    const before = state.db.tasks.find((t) => t.id === taskId);
    if (!before || (before.assigneeId ?? null) === assigneeId) return;
    // Slots and allotted content follow the assignee (0026, 0014).
    const contentMoves =
      before.kind === "content" ||
      state.db.contentEntries.some(
        (e) => e.allottedTaskId === taskId || e.motionAllottedTaskId === taskId,
      );
    void commit(
      withSlots(["tasks"], contentMoves),
      (db) =>
        mapTask(db, taskId, (t) => ({
          ...closeOpenSession(t, "Switched", "Task reassigned"),
          assigneeId,
          status: "Not Started",
          assignments: [
            ...(t.assignments ?? []),
            { id: newId(), fromUserId: t.assigneeId, toUserId: assigneeId, byUserId: me(), at: now() },
          ],
        })),
      (c) => run(c.rpc("assign_task", { p_task_id: taskId, p_assignee: assigneeId })),
    );
  },

  /* ----------------------------------------------------- 3D task groups */

  /** A group, or with `parentId` a sub-group of that group (0033). */
  createTaskGroup(projectId: string, input: TaskGroupInput, parentId: string | null = null): TaskGroup {
    const group: TaskGroup = {
      id: newId(),
      projectId,
      parentId,
      // Shown straight away; the database hands out the real number (0022, 0033).
      number:
        Math.max(
          0,
          ...state.db.taskGroups
            .filter((g) => g.projectId === projectId && g.parentId === parentId)
            .map((g) => g.number),
        ) + 1,
      ...input,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["tasks"],
      (db) => ({ ...db, taskGroups: [...db.taskGroups, group] }),
      (c) =>
        run(
          c.from("task_groups").insert({
            id: group.id,
            project_id: projectId,
            parent_id: parentId,
            ...taskGroupColumns(input),
            created_by: group.createdBy,
          }),
        ),
    );
    return group;
  },

  updateTaskGroup(id: string, input: TaskGroupInput) {
    void commit(
      ["tasks"],
      (db) => ({
        ...db,
        taskGroups: db.taskGroups.map((g) => (g.id === id ? { ...g, ...input } : g)),
      }),
      (c) => run(c.from("task_groups").update(taskGroupColumns(input)).eq("id", id)),
    );
  },

  /**
   * Takes everything in it: a group its sub-groups, and a sub-group its tasks
   * (0034). The page asks first, saying how much will go.
   */
  deleteTaskGroup(id: string) {
    void commit(
      ["tasks"],
      (db) => {
        const gone = new Set(
          db.taskGroups.filter((g) => g.id === id || g.parentId === id).map((g) => g.id),
        );
        return {
          ...db,
          taskGroups: db.taskGroups.filter((g) => !gone.has(g.id)),
          tasks: db.tasks.filter((t) => !t.groupId || !gone.has(t.groupId)),
        };
      },
      (c) => run(c.from("task_groups").delete().eq("id", id)),
    );
  },

  /* --------------------------------------------------------- 3D shorts */

  /** A 3D project's Shorts: one per project, made once and then edited (0035). */
  saveShortsPlan(projectId: string, input: ShortInput) {
    const existing = state.db.shortsPlans.find((p) => p.projectId === projectId);
    if (existing) {
      void commit(
        ["tasks"],
        (db) => ({
          ...db,
          shortsPlans: db.shortsPlans.map((p) => (p.projectId === projectId ? { ...p, ...input } : p)),
        }),
        (c) => run(c.from("shorts_plans").update(shortColumns(input)).eq("project_id", projectId)),
      );
      return;
    }
    const plan: ShortsPlan = { projectId, ...input, createdBy: me(), createdAt: now() };
    void commit(
      ["tasks"],
      (db) => ({ ...db, shortsPlans: [...db.shortsPlans, plan] }),
      (c) =>
        run(
          c.from("shorts_plans").insert({
            project_id: projectId,
            ...shortColumns(input),
            created_by: plan.createdBy,
          }),
        ),
    );
  },

  createShort(projectId: string, input: ShortInput): Short {
    const short: Short = {
      id: newId(),
      projectId,
      // Shown straight away; the database hands out the real number (0035).
      number:
        Math.max(
          0,
          ...state.db.shorts.filter((x) => x.projectId === projectId).map((x) => x.number),
        ) + 1,
      ...input,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["tasks"],
      (db) => ({ ...db, shorts: [...db.shorts, short] }),
      (c) =>
        run(
          c.from("shorts").insert({
            id: short.id,
            project_id: projectId,
            ...shortColumns(input),
            created_by: short.createdBy,
          }),
        ),
    );
    return short;
  },

  updateShort(id: string, input: ShortInput) {
    void commit(
      ["tasks"],
      (db) => ({ ...db, shorts: db.shorts.map((x) => (x.id === id ? { ...x, ...input } : x)) }),
      (c) => run(c.from("shorts").update(shortColumns(input)).eq("id", id)),
    );
  },

  /** Takes its cams with it (0035). The page asks first, saying how many. */
  deleteShort(id: string) {
    void commit(
      ["tasks"],
      (db) => ({
        ...db,
        shorts: db.shorts.filter((x) => x.id !== id),
        tasks: db.tasks.filter((t) => t.shortId !== id),
      }),
      (c) => run(c.from("shorts").delete().eq("id", id)),
    );
  },

  /* --------------------------------------------------- files to receive */

  /*
   * Files to receive (0016). Each write reloads the tasks scope, which holds the
   * files and the tasks waiting on them: the database releases those tasks when
   * the last file of a group comes in, and the refetch brings their new dates.
   * Here the group's state is worked out at once, so the Waiting marks lift.
   */
  createFileGroup(projectId: string, name: string): FileGroup {
    const group: FileGroup = {
      id: newId(),
      projectId,
      name,
      receivedOn: null,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["tasks"],
      (db) => ({ ...db, fileGroups: [...db.fileGroups, group] }),
      (c) =>
        run(
          c.from("file_groups").insert({
            id: group.id,
            project_id: projectId,
            name,
            created_by: group.createdBy,
          }),
        ),
    );
    return group;
  },

  renameFileGroup(id: string, name: string) {
    void commit(
      ["tasks"],
      (db) => ({
        ...db,
        fileGroups: db.fileGroups.map((g) => (g.id === id ? { ...g, name } : g)),
      }),
      (c) => run(c.from("file_groups").update({ name }).eq("id", id)),
    );
  },

  /**
   * Takes its files with it (0016). Tasks that waited on them stop waiting; any
   * left waiting on nothing take the dates in `dates` (delete_file_group, 0018).
   */
  deleteFileGroup(id: string, dates: FreedTaskDates = {}) {
    const itemIds = state.db.fileItems.filter((f) => f.groupId === id).map((f) => f.id);
    void commit(
      ["tasks"],
      (db) => ({
        ...db,
        fileGroups: db.fileGroups.filter((g) => g.id !== id),
        fileItems: db.fileItems.filter((f) => f.groupId !== id),
        tasks: dropFileLinks(db.tasks, itemIds, dates),
      }),
      (c) => run(c.rpc("delete_file_group", { p_group_id: id, p_dates: datesParam(dates) })),
    );
  },

  addFileItem(groupId: string, name: string) {
    const group = state.db.fileGroups.find((g) => g.id === groupId);
    if (!group) return;
    const item: FileItem = {
      id: newId(),
      groupId,
      projectId: group.projectId,
      name,
      received: false,
      receivedOn: null,
      receivedBy: null,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["tasks"],
      (db) => {
        const fileItems = [...db.fileItems, item];
        return { ...db, fileItems, fileGroups: restampGroups(db.fileGroups, fileItems) };
      },
      (c) =>
        run(
          c.from("file_items").insert({
            id: item.id,
            group_id: groupId,
            project_id: group.projectId,
            name,
            created_by: item.createdBy,
          }),
        ),
    );
  },

  updateFileItem(id: string, patch: { name?: string; received?: true }) {
    const before = state.db.fileItems.find((f) => f.id === id);
    if (!before) return;
    // Ticked in only: a file received stays received (0020).
    const ticked = patch.received === true && !before.received;
    if (patch.name === undefined && !ticked) return;
    void commit(
      ["tasks"],
      (db) => {
        const fileItems = db.fileItems.map((f) =>
          f.id === id
            ? {
                ...f,
                ...(patch.name !== undefined ? { name: patch.name } : {}),
                ...(ticked ? { received: true, receivedOn: todayISO(), receivedBy: me() } : {}),
              }
            : f,
        );
        return { ...db, fileItems, fileGroups: restampGroups(db.fileGroups, fileItems) };
      },
      (c) =>
        run(
          c
            .from("file_items")
            .update({
              ...(patch.name !== undefined ? { name: patch.name } : {}),
              ...(ticked ? { received: true } : {}),
            })
            .eq("id", id),
        ),
    );
  },

  /** As deleteFileGroup, for one file (delete_file_item, 0018). */
  deleteFileItem(id: string, dates: FreedTaskDates = {}) {
    void commit(
      ["tasks"],
      (db) => {
        const fileItems = db.fileItems.filter((f) => f.id !== id);
        return {
          ...db,
          fileItems,
          fileGroups: restampGroups(db.fileGroups, fileItems),
          tasks: dropFileLinks(db.tasks, [id], dates),
        };
      },
      (c) => run(c.rpc("delete_file_item", { p_item_id: id, p_dates: datesParam(dates) })),
    );
  },

  deleteTask(id: string) {
    const isBatch = state.db.tasks.find((t) => t.id === id)?.kind === "content";
    void commit(
      withSlots(["tasks"], isBatch),
      (db) => ({ ...db, tasks: db.tasks.filter((t) => t.id !== id) }),
      (c) => run(c.from("tasks").delete().eq("id", id)),
    );
  },

  addRemark(taskId: string, text: string) {
    const remark: Remark = { id: newId(), byUserId: me(), at: now(), text };
    void commit(
      ["tasks"],
      (db) => mapTask(db, taskId, (t) => ({ ...t, remarks: [...t.remarks, remark] })),
      (c) =>
        run(c.from("remarks").insert({ id: remark.id, task_id: taskId, by_profile_id: me(), body: text })),
    );
  },

  /* ----------------------------------------------------------- timer */

  startTimer(taskId: string) {
    const userId = me();
    void commit(
      ["tasks"],
      (db) => ({
        ...db,
        // §11.3.1 — one timer per user: any other open session closes as "Switched".
        tasks: db.tasks.map((t) =>
          t.id === taskId
            ? openSession(t, userId)
            : t.sessions.some((s) => s.endedAt === null && s.userId === userId)
              ? closeOpenSession(t, "Switched")
              : t,
        ),
      }),
      (c) => run(c.rpc("start_timer", { p_task_id: taskId })),
    );
  },

  /** "Done for the day" — session ends, task stays In Progress (Paused). */
  pauseTimer(taskId: string, note?: string) {
    void commit(
      ["tasks"],
      (db) => mapTask(db, taskId, (t) => closeOpenSession(t, "End of day", note)),
      (c) =>
        run(c.rpc("pause_timer", { p_task_id: taskId, p_reason: "End of day", p_note: note ?? null })),
    );
  },

  /** "Working on a different project" — close here, open there (§11.2 option 2). */
  switchTimer(fromTaskId: string, toTaskId: string) {
    const userId = me();
    const target = state.db.tasks.find((t) => t.id === toTaskId);
    const targetProject = target?.projectId
      ? state.db.projects.find((p) => p.id === target.projectId)
      : null;
    const note = targetProject
      ? `Switched to ${targetProject.name}`
      : `Switched to ${target?.title ?? "another task"}`;
    void commit(
      ["tasks"],
      (db) => ({
        ...db,
        tasks: db.tasks.map((t) => {
          if (t.id === fromTaskId) return closeOpenSession(t, "Switched", note);
          if (t.id === toTaskId) return openSession(t, userId);
          return t;
        }),
      }),
      async (c) => {
        await run(c.rpc("pause_timer", { p_task_id: fromTaskId, p_reason: "Switched", p_note: note }));
        await run(c.rpc("start_timer", { p_task_id: toTaskId }));
      },
    );
  },

  submitTask(taskId: string, input: SubmissionInput) {
    void commit(
      ["tasks"],
      (db) =>
        mapTask(db, taskId, (t) => ({
          ...closeOpenSession(t, "Submitted"),
          status: "Submitted",
          submissions: [
            ...t.submissions,
            {
              id: newId(),
              byUserId: me(),
              at: now(),
              outputLocation: input.outputLocation,
              driveLink: input.driveLink,
              description: input.description,
              links: input.links ?? [],
            },
          ],
        })),
      (c) =>
        run(
          c.rpc("submit_task", {
            p_task_id: taskId,
            p_output: input.outputLocation,
            p_drive_link: input.driveLink ?? null,
            p_description: input.description,
            p_links: input.links ?? [],
          }),
        ),
    );
  },

  reviewTask(taskId: string, input: ReviewInput) {
    const approving = input.decision === "Approved";
    // Reviewing an approved task again takes the approval back (0045).
    const unapproving =
      !approving && state.db.tasks.find((t) => t.id === taskId)?.status === "Approved";
    void commit(
      // An approval may finish the design of pieces allotted to the task (0037),
      // and taking one back reopens it (0045).
      withSlots(["tasks"], (approving || unapproving) && designsContent(state.db, taskId)),
      (db) => {
        const next = mapTask(db, taskId, (task) => {
          const review: Review = {
            id: newId(),
            submissionId: task.submissions[task.submissions.length - 1]?.id ?? "",
            byUserId: me(),
            at: now(),
            decision: input.decision,
            source: input.source,
            remarks: input.remarks,
            newAssigneeId: input.newAssigneeId,
            newDueDate: input.newDueDate,
          };
          const reviewed = { ...task, reviews: [...task.reviews, review] };
          if (input.decision === "Approved") return { ...reviewed, status: "Approved" };
          if (input.decision === "Changes Required") return { ...reviewed, status: "Changes Required" };
          // Parked with the client: the reviewer settles it once they answer.
          if (input.decision === "Waiting for Client Response") return { ...reviewed, status: "Waiting for Client Response" };
          // Reject → reassign, reset to Not Started, optionally move the due date.
          return {
            ...reviewed,
            status: "Not Started",
            assigneeId: input.newAssigneeId ?? task.assigneeId,
            dueDate: input.newDueDate ?? task.dueDate,
          };
        });
        return (
          (approving && completeContentDesign(next, taskId)) ||
          (unapproving && reopenContentDesign(next, taskId)) ||
          next
        );
      },
      (c) =>
        run(
          c.rpc("review_task", {
            p_task_id: taskId,
            p_decision: input.decision,
            p_remarks: input.remarks,
            p_source: input.source ?? null,
            p_new_assignee: input.newAssigneeId ?? null,
            p_new_due_date: input.newDueDate ?? null,
          }),
        ),
    );
  },

  /* -------------------------------------------------------- expenses */

  createExpense(input: Omit<Expense, "id" | "createdAt" | "createdBy" | "status">) {
    const expense: Expense = { ...input, id: newId(), status: "Pending", createdBy: me(), createdAt: now() };
    void commit(
      ["expenses"],
      (db) => ({ ...db, expenses: [expense, ...db.expenses] }),
      (c) =>
        run(
          c.from("expenses").insert({
            id: expense.id,
            ...patchColumns(expense, EXPENSE_COLUMNS),
            status: "Pending",
            created_by: me(),
          }),
        ),
    );
  },

  updateExpense(id: string, patch: Partial<Expense>) {
    void commit(
      ["expenses"],
      (db) => ({ ...db, expenses: db.expenses.map((e) => (e.id === id ? { ...e, ...patch } : e)) }),
      (c) => run(c.from("expenses").update(patchColumns(patch, EXPENSE_COLUMNS)).eq("id", id)),
    );
  },

  deleteExpense(id: string) {
    void commit(
      ["expenses"],
      (db) => ({ ...db, expenses: db.expenses.filter((e) => e.id !== id) }),
      (c) => run(c.from("expenses").delete().eq("id", id)),
    );
  },

  reviewExpense(id: string, approved: boolean, remarks?: string) {
    void commit(
      ["expenses"],
      (db) => ({
        ...db,
        expenses: db.expenses.map((e) =>
          e.id === id
            ? {
                ...e,
                status: approved ? "Approved" : "Rejected",
                financeRemarks: remarks,
                reviewedBy: me(),
                reviewedAt: now(),
              }
            : e,
        ),
      }),
      (c) =>
        run(c.rpc("review_expense", { p_expense_id: id, p_approved: approved, p_remarks: remarks ?? null })),
    );
  },

  /* --------------------------------------------------------- vendors */

  createVendor(input: Omit<Vendor, "id">) {
    const vendor: Vendor = { ...input, id: newId() };
    void commit(
      ["vendors"],
      (db) => ({ ...db, vendors: [...db.vendors, vendor] }),
      (c) => run(c.from("vendors").insert({ id: vendor.id, ...patchColumns(vendor, VENDOR_COLUMNS) })),
    );
  },

  updateVendor(id: string, patch: Partial<Vendor>) {
    void commit(
      ["vendors"],
      (db) => ({ ...db, vendors: db.vendors.map((v) => (v.id === id ? { ...v, ...patch } : v)) }),
      (c) => run(c.from("vendors").update(patchColumns(patch, VENDOR_COLUMNS)).eq("id", id)),
    );
  },

  deleteVendor(id: string) {
    void commit(
      ["vendors"],
      (db) => ({ ...db, vendors: db.vendors.filter((v) => v.id !== id) }),
      (c) => run(c.from("vendors").delete().eq("id", id)),
    );
  },

  /* ------------------------------------------------------- templates */

  saveProjectTemplate(input: ProjectTemplate) {
    const t = { ...input, id: UUID.test(input.id) ? input.id : newId() };
    void commit(
      ["templates"],
      (db) => ({
        ...db,
        projectTemplates: db.projectTemplates.some((x) => x.id === input.id)
          ? db.projectTemplates.map((x) => (x.id === input.id ? t : x))
          : [...db.projectTemplates, t],
      }),
      async (c) => {
        await run(
          c.from("project_templates").upsert({
            id: t.id,
            name: t.name,
            description: t.description,
            color: t.color,
            priority: t.priority,
            duration_days: t.durationDays,
          }),
        );
        await run(c.from("project_template_services").delete().eq("template_id", t.id));
        if (t.services.length) {
          await run(
            c
              .from("project_template_services")
              .insert(t.services.map((service) => ({ template_id: t.id, service }))),
          );
        }
        await run(c.from("project_template_tasks").delete().eq("template_id", t.id));
        if (t.tasks.length) {
          await run(
            c.from("project_template_tasks").insert(
              t.tasks.map((item, position) => ({ template_id: t.id, position, ...templateItemRow(item) })),
            ),
          );
        }
      },
    );
  },

  deleteProjectTemplate(id: string) {
    void commit(
      ["templates"],
      (db) => ({ ...db, projectTemplates: db.projectTemplates.filter((t) => t.id !== id) }),
      (c) => run(c.from("project_templates").delete().eq("id", id)),
    );
  },

  saveTaskTemplate(input: TaskTemplate) {
    const t = { ...input, id: UUID.test(input.id) ? input.id : newId() };
    void commit(
      ["templates"],
      (db) => ({
        ...db,
        taskTemplates: db.taskTemplates.some((x) => x.id === input.id)
          ? db.taskTemplates.map((x) => (x.id === input.id ? t : x))
          : [...db.taskTemplates, t],
      }),
      (c) => run(c.from("task_templates").upsert({ id: t.id, ...templateItemRow(t) })),
    );
  },

  deleteTaskTemplate(id: string) {
    void commit(
      ["templates"],
      (db) => ({ ...db, taskTemplates: db.taskTemplates.filter((t) => t.id !== id) }),
      (c) => run(c.from("task_templates").delete().eq("id", id)),
    );
  },

  /* -------------------------------------------------------- calendar */

  updateCalendar(patch: Partial<CalendarConfig>) {
    const before = state.db.calendar;
    const next = { ...before, ...patch };
    const beforeDates = new Map(before.holidays.map((h) => [h.date, h.name]));
    const nextDates = new Map(next.holidays.map((h) => [h.date, h.name]));
    const addedHolidays = next.holidays.filter((h) => beforeDates.get(h.date) !== h.name);
    const removedHolidays = before.holidays.filter((h) => !nextDates.has(h.date)).map((h) => h.date);
    const addedOverrides = next.workingOverrides.filter((d) => !before.workingOverrides.includes(d));
    const removedOverrides = before.workingOverrides.filter((d) => !next.workingOverrides.includes(d));

    void commit(
      ["calendar"],
      (db) => ({ ...db, calendar: next }),
      async (c) => {
        if (removedHolidays.length) {
          await run(c.from("holidays").delete().in("holiday_date", removedHolidays));
        }
        if (addedHolidays.length) {
          await run(
            c
              .from("holidays")
              .upsert(addedHolidays.map((h) => ({ holiday_date: h.date, name: h.name }))),
          );
        }
        if (removedOverrides.length) {
          await run(c.from("working_overrides").delete().in("override_date", removedOverrides));
        }
        if (addedOverrides.length) {
          await run(
            c
              .from("working_overrides")
              .insert(addedOverrides.map((d) => ({ override_date: d, created_by: me() }))),
          );
        }
      },
    );
  },

  /* --------------------------------------------------- notifications */

  markNotificationRead(n: AppNotification) {
    if (n.read) return;
    void commit(
      [],
      (db) => ({
        ...db,
        notifications: db.notifications.map((x) => (x.id === n.id ? { ...x, read: true } : x)),
        unreadNotifications: Math.max(0, db.unreadNotifications - 1),
      }),
      (c) => run(c.from("notifications").update({ read: true }).eq("id", n.id)),
    );
  },

  markAllNotificationsRead() {
    const userId = me();
    void commit(
      [],
      (db) => ({
        ...db,
        notifications: db.notifications.map((n) => (n.userId === userId ? { ...n, read: true } : n)),
        unreadNotifications: 0,
      }),
      (c) =>
        run(c.from("notifications").update({ read: true }).eq("profile_id", userId).eq("read", false)),
    );
  },
};

/**
 * The group a link should go in. A typed name that matches an existing group
 * (ignoring case) reuses it; otherwise a new group is made alongside the link.
 */
function resolveLinkGroup(input: LinkInput): { groupId: string; created: LinkGroup | null } {
  const name = input.newGroupName?.trim();
  if (!name) return { groupId: input.groupId ?? "", created: null };
  const existing = state.db.linkGroups.find((g) => g.name.trim().toLowerCase() === name.toLowerCase());
  if (existing) return { groupId: existing.id, created: null };
  const created: LinkGroup = { id: newId(), name, createdAt: now() };
  return { groupId: created.id, created };
}

async function insertLinkGroup(c: SupabaseClient, group: LinkGroup | null) {
  if (group) await run(c.from("link_groups").insert({ id: group.id, name: group.name }));
}

const linkActions = {
  createLink(input: LinkInput) {
    const { groupId, created } = resolveLinkGroup(input);
    const link: OperationalLink = {
      id: newId(),
      groupId,
      name: input.name.trim(),
      url: input.url.trim(),
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["links"],
      (db) => ({
        ...db,
        linkGroups: created ? [...db.linkGroups, created] : db.linkGroups,
        operationalLinks: [...db.operationalLinks, link],
      }),
      async (c) => {
        await insertLinkGroup(c, created);
        await run(
          c.from("operational_links").insert({
            id: link.id,
            group_id: link.groupId,
            name: link.name,
            url: link.url,
          }),
        );
      },
    );
  },

  updateLink(id: string, input: LinkInput) {
    const { groupId, created } = resolveLinkGroup(input);
    const patch = { groupId, name: input.name.trim(), url: input.url.trim() };
    void commit(
      ["links"],
      (db) => ({
        ...db,
        linkGroups: created ? [...db.linkGroups, created] : db.linkGroups,
        operationalLinks: db.operationalLinks.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      }),
      async (c) => {
        await insertLinkGroup(c, created);
        await run(
          c
            .from("operational_links")
            .update({ group_id: patch.groupId, name: patch.name, url: patch.url })
            .eq("id", id),
        );
      },
    );
  },

  deleteLink(id: string) {
    void commit(
      ["links"],
      (db) => ({ ...db, operationalLinks: db.operationalLinks.filter((l) => l.id !== id) }),
      (c) => run(c.from("operational_links").delete().eq("id", id)),
    );
  },

  renameLinkGroup(id: string, name: string) {
    const trimmed = name.trim();
    void commit(
      ["links"],
      (db) => ({
        ...db,
        linkGroups: db.linkGroups.map((g) => (g.id === id ? { ...g, name: trimmed } : g)),
      }),
      (c) => run(c.from("link_groups").update({ name: trimmed }).eq("id", id)),
    );
  },

  /** Removes the group and every link in it. */
  deleteLinkGroup(id: string) {
    void commit(
      ["links"],
      (db) => ({
        ...db,
        linkGroups: db.linkGroups.filter((g) => g.id !== id),
        operationalLinks: db.operationalLinks.filter((l) => l.groupId !== id),
      }),
      (c) => run(c.from("link_groups").delete().eq("id", id)),
    );
  },
};

/** Content tasks also change the Content Bank, where their slots live. */
/**
 * Approving a designer's task finishes the design of what is allotted to it
 * (0037): each piece Ready To Design moves to Design Completed, once its static
 * task is approved and, for a two-part piece, its reel task too. Null when
 * nothing moves. Mirrors complete_content_design().
 */
function completeContentDesign(db: Database, approvedId: string): Database | null {
  let moved = false;
  const contentEntries = db.contentEntries.map((e) => {
    if (e.stage !== "Ready To Design") return e;
    if (e.allottedTaskId !== approvedId && e.motionAllottedTaskId !== approvedId) return e;
    if (!isDesignApproved(e, db.tasks, approvedId)) return e;
    moved = true;
    return stampJourney(e, { ...e, stage: "Design Completed" });
  });
  return moved ? { ...db, contentEntries } : null;
}

/**
 * A task's approval taken back (0045): each piece allotted to it, static or
 * reel part, that is Design Completed goes back to Ready To Design. Scheduled,
 * Cancelled and Carry Forwarded stay. Null when nothing moves.
 */
function reopenContentDesign(db: Database, taskId: string): Database | null {
  let moved = false;
  const contentEntries = db.contentEntries.map((e) => {
    if (e.stage !== "Design Completed") return e;
    if (e.allottedTaskId !== taskId && e.motionAllottedTaskId !== taskId) return e;
    moved = true;
    return stampJourney(e, { ...e, stage: "Ready To Design" });
  });
  return moved ? { ...db, contentEntries } : null;
}

/** Whether a task has content pieces allotted to it, whose stage an approval may move. */
const designsContent = (db: Database, taskId: string) =>
  db.contentEntries.some((e) => e.allottedTaskId === taskId || e.motionAllottedTaskId === taskId);

/** The tasks a piece is allotted to, design and reel, whose estimates follow it (0031). */
function pieceHolders(entries: ContentEntry[], id: string): string[] {
  const e = entries.find((x) => x.id === id);
  return e ? [e.allottedTaskId, e.motionAllottedTaskId].filter((t): t is string => !!t) : [];
}

function withSlots(scopes: Scope[], content: boolean): Scope[] {
  return content ? [...scopes, "content"] : scopes;
}

/* ----------------------------------------------------------------- CRM */

/** A project raised by hand has no company, client, property or OBC behind it. */
function withoutCrmChain(input: NewProjectInput) {
  // clientId is always the first of clientIds; either may be the one given.
  const clientIds = input.clientIds ?? (input.clientId ? [input.clientId] : []);
  return {
    ...input,
    companyId: input.companyId ?? null,
    clientId: clientIds[0] ?? null,
    clientIds,
    propertyId: input.propertyId ?? null,
    obcId: input.obcId ?? null,
  };
}

/** A property's contacts, rewritten wholesale like its unit mix. */
async function rewritePropertyClients(c: SupabaseClient, propertyId: string, clientIds: string[]) {
  await run(c.from("property_clients").delete().eq("property_id", propertyId));
  if (clientIds.length) {
    await run(
      c.from("property_clients").insert(
        clientIds.map((clientId, position) => ({
          property_id: propertyId,
          client_id: clientId,
          position,
        })),
      ),
    );
  }
}

/**
 * Line items belong to their parent, so they are rewritten wholesale rather
 * than diffed: the form always hands back the complete list.
 */
async function rewriteConfigs(c: SupabaseClient, propertyId: string, configs: PropertyConfig[]) {
  await run(c.from("property_configs").delete().eq("property_id", propertyId));
  if (configs.length) {
    await run(c.from("property_configs").insert(configs.map((x, i) => configRow(propertyId, x, i))));
  }
}

/**
 * Saves a quote's lines without disturbing where any of them was allotted.
 *
 * This used to delete every line and re-insert it, which blanked `project_id`
 * and `task_id` on each save — an OBC edit would quietly un-allot work that
 * was already running. Now only the lines that were taken off the quote are
 * deleted, and the rest are upserted: `obcItemRow` omits the allotment
 * columns, so an existing line keeps them and a new one starts with none.
 */
async function rewriteObcItems(c: SupabaseClient, obcId: string, items: ObcItem[]) {
  const kept = items.map((x) => x.id);
  let gone = c.from("obc_items").delete().eq("obc_id", obcId);
  if (kept.length) gone = gone.not("id", "in", `(${kept.join(",")})`);
  await run(gone);
  if (items.length) {
    await run(c.from("obc_items").upsert(items.map((x, i) => obcItemRow(obcId, x, i))));
  }
}

/** The delivery list, saved the same careful way and for the same reason. */
async function rewriteObcServices(c: SupabaseClient, obcId: string, services: ObcService[]) {
  const kept = services.map((x) => x.id);
  let gone = c.from("obc_services").delete().eq("obc_id", obcId);
  if (kept.length) gone = gone.not("id", "in", `(${kept.join(",")})`);
  await run(gone);
  if (services.length) {
    await run(
      c.from("obc_services").upsert(services.map((x, i) => obcServiceRow(obcId, x, i))),
    );
  }
}

/**
 * Adding and retiring the names every picker is built from.
 *
 * Deleting needs no check of its own: `department` and `service` are real
 * foreign keys across projects, tasks, profiles, templates and vendors, so the
 * database refuses to remove a name still in use and the user sees why.
 */
const masterActions = {
  addDepartment(name: string) {
    const value = name.trim();
    if (!value) return;
    void commit(
      ["master"],
      (db) => ({ ...db, departments: [...db.departments, value].sort() }),
      (c) => run(c.from("departments").insert({ name: value })),
    );
  },

  removeDepartment(name: string) {
    void commit(
      ["master"],
      (db) => ({ ...db, departments: db.departments.filter((d) => d !== name) }),
      (c) => run(c.from("departments").delete().eq("name", name)),
    );
  },

  addService(name: string) {
    const value = name.trim();
    if (!value) return;
    void commit(
      ["master"],
      (db) => ({ ...db, services: [...db.services, value].sort() }),
      (c) => run(c.from("services").insert({ name: value })),
    );
  },

  removeService(name: string) {
    void commit(
      ["master"],
      (db) => ({ ...db, services: db.services.filter((x) => x !== name) }),
      (c) => run(c.from("services").delete().eq("name", name)),
    );
  },
};

/* ------------------------------------------------------------ websites */

export type WebsiteInput = Omit<Website, "id" | "createdBy" | "createdAt">;

export interface WebsiteEnvFileInput {
  websiteId: string;
  /** What it is called in the project: ".env.local", ".env", … */
  fileName: string;
  content: string;
  note: string;
}

export interface WebsiteCredentialInput {
  /** Absent for a new login. */
  id?: string;
  websiteId: string;
  label: string;
  loginUrl: string;
  username: string;
  recovery: string;
  notes: string;
  position: number;
  /** Only sent when set: an edit that leaves it out keeps the old one. */
  password?: string;
}

/** A year on from an ISO date, the way Postgres adds an interval of 1 year. */
function nextYear(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  // 29 Feb rolls back to 28 Feb in a common year, as Postgres does.
  const last = new Date(y + 1, m, 0).getDate();
  return `${y + 1}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/* ------------------------------------------------------- System Inventory */

export type InventoryItemInput = Pick<
  InventoryItem,
  | "category"
  | "brand"
  | "model"
  | "serialNumber"
  | "specs"
  | "purchaseDate"
  | "price"
  | "vendorId"
  | "warrantyUntil"
  | "notes"
>;

export type WorkstationInput = Pick<Workstation, "name" | "location" | "notes">;

/** Where a new component goes straight away; none leaves it spare. */
export type InventoryPlacement = { cabinetId: string } | { workstationId: string } | null;

/** The optimistic copy of a move; the database re-checks every rule (0011). */
function movedItem(
  item: InventoryItem,
  to: { cabinetId: string | null; workstationId: string | null },
  status?: InventoryItem["status"],
): InventoryItem {
  const placed = !!(to.cabinetId || to.workstationId);
  return { ...item, ...to, status: placed ? "In use" : (status ?? "Spare") };
}

/** Whatever was inside or at something deleted becomes spare, as the database does. */
function releaseFrom(items: InventoryItem[], gone: { cabinetId?: string; workstationId?: string }) {
  return items.map((i) =>
    (gone.cabinetId && i.cabinetId === gone.cabinetId) ||
    (gone.workstationId && i.workstationId === gone.workstationId)
      ? movedItem(i, { cabinetId: null, workstationId: null })
      : i,
  );
}

const inventoryActions = {
  addInventoryItem(input: InventoryItemInput, placement: InventoryPlacement = null): InventoryItem {
    const to = {
      cabinetId: placement && "cabinetId" in placement ? placement.cabinetId : null,
      workstationId: placement && "workstationId" in placement ? placement.workstationId : null,
    };
    const item: InventoryItem = movedItem(
      { ...input, id: newId(), assetTag: "", status: "Spare", cabinetId: null, workstationId: null, createdBy: me(), createdAt: now() },
      to,
    );
    void commit(
      ["inventory"],
      (db) => ({ ...db, inventoryItems: [...db.inventoryItems, item] }),
      async (c) => {
        await run(c.from("inventory_items").insert({ id: item.id, ...patchColumns(input, INVENTORY_ITEM_COLUMNS) }));
        if (to.cabinetId) {
          await run(c.rpc("inventory_install", { p_item_id: item.id, p_cabinet_id: to.cabinetId }));
        } else if (to.workstationId) {
          await run(c.rpc("inventory_place", { p_item_id: item.id, p_workstation_id: to.workstationId }));
        }
      },
    );
    return item;
  },

  updateInventoryItem(id: string, patch: Partial<InventoryItemInput>) {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        inventoryItems: db.inventoryItems.map((i) => (i.id === id ? { ...i, ...patch } : i)),
      }),
      (c) => run(c.from("inventory_items").update(patchColumns(patch, INVENTORY_ITEM_COLUMNS)).eq("id", id)),
    );
  },

  deleteInventoryItem(id: string) {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        inventoryItems: releaseFrom(db.inventoryItems.filter((i) => i.id !== id), { cabinetId: id }),
      }),
      (c) => run(c.from("inventory_items").delete().eq("id", id)),
    );
  },

  installInventoryItem(itemId: string, cabinetId: string, note = "") {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        inventoryItems: db.inventoryItems.map((i) =>
          i.id === itemId ? movedItem(i, { cabinetId, workstationId: null }) : i,
        ),
      }),
      (c) => run(c.rpc("inventory_install", { p_item_id: itemId, p_cabinet_id: cabinetId, p_note: note })),
    );
  },

  placeInventoryItem(itemId: string, workstationId: string, note = "") {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        inventoryItems: db.inventoryItems.map((i) =>
          i.id === itemId ? movedItem(i, { cabinetId: null, workstationId }) : i,
        ),
      }),
      (c) =>
        run(c.rpc("inventory_place", { p_item_id: itemId, p_workstation_id: workstationId, p_note: note })),
    );
  },

  removeInventoryItem(itemId: string, status: "Spare" | "Under repair" | "Retired", note = "") {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        inventoryItems: db.inventoryItems.map((i) =>
          i.id === itemId ? movedItem(i, { cabinetId: null, workstationId: null }, status) : i,
        ),
      }),
      (c) => run(c.rpc("inventory_remove", { p_item_id: itemId, p_status: status, p_note: note })),
    );
  },

  addWorkstation(input: WorkstationInput): Workstation {
    const desk: Workstation = {
      ...input,
      id: newId(),
      code: "",
      assignedTo: null,
      assignedAt: null,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["inventory"],
      (db) => ({ ...db, workstations: [...db.workstations, desk] }),
      (c) => run(c.from("workstations").insert({ id: desk.id, ...patchColumns(input, WORKSTATION_COLUMNS) })),
    );
    return desk;
  },

  updateWorkstation(id: string, patch: Partial<WorkstationInput>) {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        workstations: db.workstations.map((w) => (w.id === id ? { ...w, ...patch } : w)),
      }),
      (c) => run(c.from("workstations").update(patchColumns(patch, WORKSTATION_COLUMNS)).eq("id", id)),
    );
  },

  deleteWorkstation(id: string) {
    void commit(
      ["inventory"],
      (db) => ({
        ...db,
        workstations: db.workstations.filter((w) => w.id !== id),
        inventoryItems: releaseFrom(db.inventoryItems, { workstationId: id }),
      }),
      (c) => run(c.from("workstations").delete().eq("id", id)),
    );
  },

  assignWorkstation(id: string, profileId: string | null, note = "") {
    void commit(
      ["inventory", "notifications"],
      (db) => ({
        ...db,
        workstations: db.workstations.map((w) =>
          w.id === id ? { ...w, assignedTo: profileId, assignedAt: profileId ? now() : null } : w,
        ),
      }),
      (c) =>
        run(
          c.rpc("inventory_assign_workstation", {
            p_workstation_id: id,
            p_profile_id: profileId,
            p_note: note,
          }),
        ),
    );
  },

  async inventoryHistory(
    target: { itemId: string } | { workstationId: string },
  ): Promise<InventoryEvent[]> {
    try {
      return await loadInventoryEvents(sb(), target);
    } catch {
      return [];
    }
  },
};

/**
 * Task opens are a log, not something on screen, so they skip commit(): there is
 * nothing to show optimistically, nothing to refetch, and a failure (say, 0028 not
 * yet run) should never toast at someone who only opened a task.
 */
const activityActions = {
  logTaskOpen(taskId: string) {
    if (!state.userId) return;
    void sb()
      .rpc("log_task_open", { p_task_id: taskId })
      .then(
        () => undefined,
        () => undefined,
      );
  },

  async taskOpensFor(profileId: string, fromISO: string, toISO: string): Promise<TaskOpen[]> {
    return loadTaskOpens(sb(), profileId, fromISO, toISO);
  },

  async changeLogFor(entityType: ChangeEntityType, entityId: string): Promise<ChangeEntry[]> {
    return loadChangeLog(sb(), entityType, entityId);
  },

  async notificationPage(query: NotificationQuery) {
    // Behind any write still queued, so one just marked read comes back read.
    await chain;
    return loadNotificationPage(sb(), query);
  },

  watchCollab(ids: string[]) {
    if (openCollab(ids)) {
      wantedScopes.add("collab");
      requestRefresh(["collab"]);
    }
    return () => closeCollab(ids);
  },
};

/* ------------------------------------------------------------ invoices */

export type InvoiceCallInput = Omit<InvoiceCall, "id" | "createdBy" | "createdAt">;

export interface CustomerContactInput {
  /** Set to edit an existing contact. */
  id?: string;
  zohoCustomerId: string;
  name: string;
  designation: string;
  /** Comma separated. */
  phones: string;
}

export interface InvoiceNextCall {
  on: string;
  note: string;
  by: string | null;
}

const nextCallColumns = (next: InvoiceNextCall | null) => ({
  next_call_on: next?.on ?? null,
  next_call_note: next?.note.trim() ?? "",
  next_call_by: next ? next.by : null,
});

const withNextCall = (db: Database, invoiceIds: string[], next: InvoiceNextCall | null): Database => {
  const ids = new Set(invoiceIds);
  return {
    ...db,
    invoices: db.invoices.map((i) =>
      ids.has(i.id)
        ? { ...i, nextCallOn: next?.on ?? null, nextCallNote: next?.note.trim() ?? "", nextCallBy: next ? next.by : null }
        : i,
    ),
  };
};

const invoiceActions = {
  setInvoiceLinks(invoiceId: string, projectIds: string[], taskIds: string[]) {
    const current = state.db.invoiceLinks.filter((l) => l.invoiceId === invoiceId);
    const wantProjects = new Set(projectIds);
    const wantTasks = new Set(taskIds);
    const removed = current.filter((l) =>
      l.projectId ? !wantProjects.has(l.projectId) : !wantTasks.has(l.taskId ?? ""),
    );
    const added: InvoiceLink[] = [
      ...projectIds
        .filter((id) => !current.some((l) => l.projectId === id))
        .map((projectId) => ({ id: newId(), invoiceId, projectId, taskId: null })),
      ...taskIds
        .filter((id) => !current.some((l) => l.taskId === id))
        .map((taskId) => ({ id: newId(), invoiceId, projectId: null, taskId })),
    ];
    if (!removed.length && !added.length) return;
    const gone = new Set(removed.map((l) => l.id));
    void commit(
      ["invoices"],
      (db) => ({
        ...db,
        invoiceLinks: [...db.invoiceLinks.filter((l) => !gone.has(l.id)), ...added],
      }),
      async (c) => {
        if (removed.length) {
          await run(c.from("invoice_links").delete().in("id", [...gone]));
        }
        if (added.length) {
          await run(
            c.from("invoice_links").insert(
              added.map((l) => ({
                id: l.id,
                invoice_id: l.invoiceId,
                project_id: l.projectId,
                task_id: l.taskId,
              })),
            ),
          );
        }
      },
    );
  },

  deleteInvoice(id: string) {
    void commit(
      ["invoices"],
      (db) => ({
        ...db,
        invoices: db.invoices.filter((i) => i.id !== id),
        invoiceLinks: db.invoiceLinks.filter((l) => l.invoiceId !== id),
        invoiceCalls: db.invoiceCalls.filter((x) => x.invoiceId !== id),
      }),
      (c) => run(c.from("invoices").delete().eq("id", id)),
    );
  },

  refreshInvoices() {
    requestRefresh(["invoices"]);
  },

  async invoiceDetails(id: string): Promise<unknown> {
    return loadInvoiceDetails(sb(), id);
  },

  async invoiceProjects(): Promise<InvoiceProjectOption[]> {
    return loadInvoiceProjects(sb());
  },

  async invoiceTasks(): Promise<InvoiceTaskOption[]> {
    return loadInvoiceTasks(sb());
  },

  logInvoiceCalls(inputs: InvoiceCallInput[], next: InvoiceNextCall | null) {
    if (!inputs.length) return;
    const createdAt = now();
    const calls: InvoiceCall[] = inputs.map((input) => ({
      ...input,
      contact: input.contact.trim(),
      notes: input.notes.trim(),
      id: newId(),
      createdBy: me(),
      createdAt,
    }));
    const invoiceIds = [...new Set(calls.map((c) => c.invoiceId))];
    void commit(
      ["invoices"],
      (db) => withNextCall({ ...db, invoiceCalls: [...calls, ...db.invoiceCalls] }, invoiceIds, next),
      async (c) => {
        await run(
          c.from("invoice_calls").insert(
            calls.map((call) => ({
              id: call.id,
              invoice_id: call.invoiceId,
              called_on: call.calledOn,
              contact: call.contact,
              contact_id: call.contactId,
              phone: call.phone.trim(),
              outcome: call.outcome,
              notes: call.notes,
              promised_on: call.promisedOn,
              promised_amount: call.promisedAmount,
              // Named only when set, so other outcomes still save on a
              // database that has not run 0019 yet.
              ...(call.chequeCollectOn ? { cheque_collect_on: call.chequeCollectOn } : {}),
            })),
          ),
        );
        await run(c.from("invoices").update(nextCallColumns(next)).in("id", invoiceIds));
      },
    );
  },

  scheduleInvoiceCalls(invoiceIds: string[], next: InvoiceNextCall | null) {
    if (!invoiceIds.length) return;
    void commit(
      ["invoices"],
      (db) => withNextCall(db, invoiceIds, next),
      (c) => run(c.from("invoices").update(nextCallColumns(next)).in("id", invoiceIds)),
    );
  },

  deleteInvoiceCall(id: string) {
    void commit(
      ["invoices"],
      (db) => ({ ...db, invoiceCalls: db.invoiceCalls.filter((x) => x.id !== id) }),
      (c) => run(c.from("invoice_calls").delete().eq("id", id)),
    );
  },

  saveCustomerContact(input: CustomerContactInput): CustomerContact {
    const existing = input.id ? state.db.customerContacts.find((x) => x.id === input.id) : undefined;
    const contact: CustomerContact = {
      id: existing?.id ?? newId(),
      zohoCustomerId: input.zohoCustomerId,
      zohoContactPersonId: existing?.zohoContactPersonId ?? null,
      name: input.name.trim(),
      designation: input.designation.trim(),
      phones: input.phones,
      isPrimary: existing?.isPrimary ?? false,
      source: existing?.source ?? "pms",
    };
    const columns = { name: contact.name, designation: contact.designation, phones: contact.phones };
    void commit(
      ["invoices"],
      (db) => ({
        ...db,
        customerContacts: existing
          ? db.customerContacts.map((x) => (x.id === contact.id ? contact : x))
          : [...db.customerContacts, contact],
      }),
      (c) =>
        run(
          existing
            ? c.from("customer_contacts").update({ ...columns, updated_at: now() }).eq("id", contact.id)
            : c.from("customer_contacts").insert({
                id: contact.id,
                zoho_customer_id: contact.zohoCustomerId,
                source: "pms",
                ...columns,
              }),
        ),
    );
    return contact;
  },

  deleteCustomerContact(id: string) {
    void commit(
      ["invoices"],
      (db) => ({
        ...db,
        customerContacts: db.customerContacts.filter((x) => x.id !== id),
        invoiceCalls: db.invoiceCalls.map((x) => (x.contactId === id ? { ...x, contactId: null } : x)),
      }),
      (c) => run(c.from("customer_contacts").delete().eq("id", id)),
    );
  },
};

const websiteActions = {
  createWebsite(input: WebsiteInput): Website {
    const site: Website = { ...input, id: newId(), createdBy: me(), createdAt: now() };
    const columns = patchColumns(input, WEBSITE_COLUMNS);
    // Empty is the default anyway; leaving them out lets a site be added on a
    // database that has not run 0026 / 0029 yet.
    if (!input.domainProvider) delete columns.domain_provider;
    if (!input.hostingProvider) delete columns.hosting_provider;
    if (!input.enquirySheetUrl) delete columns.enquiry_sheet_url;
    void commit(
      ["websites"],
      (db) => ({ ...db, websites: [...db.websites, site] }),
      (c) => run(c.from("websites").insert({ id: site.id, ...columns })),
    );
    return site;
  },

  updateWebsite(id: string, patch: Partial<WebsiteInput>) {
    void commit(
      ["websites"],
      (db) => ({
        ...db,
        websites: db.websites.map((w) => (w.id === id ? { ...w, ...patch } : w)),
      }),
      (c) => run(c.from("websites").update(patchColumns(patch, WEBSITE_COLUMNS)).eq("id", id)),
    );
  },

  deleteWebsite(id: string) {
    void commit(
      ["websites"],
      (db) => ({
        ...db,
        websites: db.websites.filter((w) => w.id !== id),
        websiteCredentials: db.websiteCredentials.filter((x) => x.websiteId !== id),
        websiteRenewals: db.websiteRenewals.filter((x) => x.websiteId !== id),
        websiteEnvFiles: db.websiteEnvFiles.filter((x) => x.websiteId !== id),
      }),
      (c) => run(c.from("websites").delete().eq("id", id)),
    );
  },

  saveWebsiteCredential(input: WebsiteCredentialInput) {
    const { id: givenId, password, ...fields } = input;
    const id = givenId ?? newId();
    const row: WebsiteCredential = {
      ...fields,
      id,
      createdAt: state.db.websiteCredentials.find((x) => x.id === id)?.createdAt ?? now(),
    };
    const columns = {
      ...patchColumns(fields, WEBSITE_CREDENTIAL_COLUMNS),
      ...(password !== undefined ? { password } : {}),
    };
    void commit(
      ["websites"],
      (db) => ({
        ...db,
        websiteCredentials: givenId
          ? db.websiteCredentials.map((x) => (x.id === id ? row : x))
          : [...db.websiteCredentials, row],
      }),
      (c) =>
        run(
          givenId
            ? c.from("website_credentials").update(columns).eq("id", id)
            : c.from("website_credentials").insert({ id, ...columns }),
        ),
    );
  },

  deleteWebsiteCredential(id: string) {
    void commit(
      ["websites"],
      (db) => ({
        ...db,
        websiteCredentials: db.websiteCredentials.filter((x) => x.id !== id),
      }),
      (c) => run(c.from("website_credentials").delete().eq("id", id)),
    );
  },

  async revealWebsitePassword(credentialId: string): Promise<string> {
    const { data, error } = await sb().rpc("reveal_website_password", {
      p_credential_id: credentialId,
    });
    if (error) throw new Error(friendlyError(error));
    return (data as string | null) ?? "";
  },

  saveWebsiteEnvFile(input: WebsiteEnvFileInput) {
    const file: WebsiteEnvFile = {
      id: newId(),
      websiteId: input.websiteId,
      fileName: input.fileName.trim() || ".env.local",
      sizeBytes: envByteLength(input.content),
      variableCount: countEnvVariables(input.content),
      note: input.note.trim(),
      uploadedBy: me(),
      uploadedAt: now(),
    };
    void commit(
      ["websites"],
      (db) => {
        // Newest first, and only as many as the database keeps.
        const theirs = [file, ...db.websiteEnvFiles.filter((x) => x.websiteId === input.websiteId)];
        const kept = new Set(theirs.slice(0, ENV_FILE_VERSIONS).map((x) => x.id));
        return {
          ...db,
          websiteEnvFiles: [file, ...db.websiteEnvFiles].filter(
            (x) => x.websiteId !== input.websiteId || kept.has(x.id),
          ),
        };
      },
      (c) =>
        run(
          c.rpc("save_website_env_file", {
            p_id: file.id,
            p_website_id: input.websiteId,
            p_file_name: file.fileName,
            p_content: input.content,
            p_note: file.note,
          }),
        ),
    );
  },

  deleteWebsiteEnvFile(id: string) {
    void commit(
      ["websites"],
      (db) => ({ ...db, websiteEnvFiles: db.websiteEnvFiles.filter((x) => x.id !== id) }),
      (c) => run(c.from("website_env_files").delete().eq("id", id)),
    );
  },

  async revealWebsiteEnvFile(id: string, action: "view" | "download"): Promise<string> {
    const { data, error } = await sb().rpc("reveal_website_env_file", {
      p_id: id,
      p_action: action,
    });
    if (error) throw new Error(friendlyError(error));
    return (data as string | null) ?? "";
  },

  markWebsiteRenewed(websiteId: string, amount: number | null, note: string) {
    const site = state.db.websites.find((w) => w.id === websiteId);
    if (!site) return;
    const from = site.renewalDue ?? (site.startDate ? nextYear(site.startDate) : todayISO());
    const renewal: WebsiteRenewal = {
      id: newId(),
      websiteId,
      renewedOn: todayISO(),
      periodFrom: from,
      periodTo: nextYear(from),
      amount,
      note,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["websites"],
      (db) => ({
        ...db,
        websites: db.websites.map((w) =>
          w.id === websiteId ? { ...w, renewalDue: renewal.periodTo } : w,
        ),
        websiteRenewals: [renewal, ...db.websiteRenewals],
      }),
      (c) =>
        run(
          c.rpc("mark_website_renewed", {
            p_website_id: websiteId,
            p_amount: amount,
            p_note: note,
          }),
        ),
    );
  },
};

const crmActions = {
  /* ------------------------------------------------------- companies */

  createCompany(input: CompanyInput): Company {
    const company: Company = { ...input, id: newId(), createdBy: me(), createdAt: now() };
    void commit(
      ["crm"],
      (db) => ({ ...db, companies: [...db.companies, company] }),
      (c) =>
        run(
          c.from("companies").insert({
            id: company.id,
            ...patchColumns(input, COMPANY_COLUMNS),
          }),
        ),
    );
    return company;
  },

  updateCompany(id: string, patch: Partial<CompanyInput>) {
    void commit(
      ["crm"],
      (db) => ({
        ...db,
        companies: db.companies.map((x) => (x.id === id ? { ...x, ...patch } : x)),
      }),
      (c) => run(c.from("companies").update(patchColumns(patch, COMPANY_COLUMNS)).eq("id", id)),
    );
  },

  /** Cascades in the database to the company's clients and their properties. */
  deleteCompany(id: string) {
    void commit(
      ["crm", "projects"],
      (db) => {
        const clientIds = new Set(db.clients.filter((x) => x.companyId === id).map((x) => x.id));
        return {
          ...db,
          companies: db.companies.filter((x) => x.id !== id),
          clients: db.clients.filter((x) => !clientIds.has(x.id)),
          properties: db.properties.filter((x) => x.companyId !== id),
          obcs: db.obcs.filter((x) => x.companyId !== id),
        };
      },
      (c) => run(c.from("companies").delete().eq("id", id)),
    );
  },

  /* --------------------------------------------------------- clients */

  createClient(input: ClientInput): Client {
    const client: Client = { ...input, id: newId(), createdBy: me(), createdAt: now() };
    void commit(
      ["crm"],
      (db) => ({ ...db, clients: [...db.clients, client] }),
      (c) =>
        run(c.from("clients").insert({ id: client.id, ...patchColumns(input, CLIENT_COLUMNS) })),
    );
    return client;
  },

  updateClient(id: string, patch: Partial<ClientInput>) {
    void commit(
      ["crm"],
      (db) => ({ ...db, clients: db.clients.map((x) => (x.id === id ? { ...x, ...patch } : x)) }),
      (c) => run(c.from("clients").update(patchColumns(patch, CLIENT_COLUMNS)).eq("id", id)),
    );
  },

  deleteClient(id: string) {
    // The property survives its contact; it just loses the link. Where they
    // were the first contact, the next one on the list takes their place.
    const promoted = state.db.properties
      .filter((p) => p.clientId === id)
      .map((p) => ({ id: p.id, clientId: p.clientIds.find((x) => x !== id) ?? null }))
      .filter((p) => p.clientId);
    void commit(
      ["crm"],
      (db) => ({
        ...db,
        clients: db.clients.filter((x) => x.id !== id),
        properties: db.properties.map((p) => {
          if (!p.clientIds.includes(id) && p.clientId !== id) return p;
          const clientIds = p.clientIds.filter((x) => x !== id);
          return { ...p, clientIds, clientId: clientIds[0] ?? null };
        }),
      }),
      async (c) => {
        await run(c.from("clients").delete().eq("id", id));
        for (const p of promoted) {
          await run(c.from("properties").update({ client_id: p.clientId }).eq("id", p.id));
        }
      },
    );
  },

  /* ------------------------------------------------------ properties */

  createProperty(input: PropertyInput): Property {
    const property: Property = {
      ...input,
      clientId: input.clientIds[0] ?? null,
      id: newId(),
      driveFolderId: "",
      driveFolderUrl: "",
      folders: [],
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["crm"],
      (db) => ({ ...db, properties: [...db.properties, property] }),
      async (c) => {
        await run(
          c.from("properties").insert({
            id: property.id,
            ...patchColumns(property, PROPERTY_COLUMNS),
          }),
        );
        await rewriteConfigs(c, property.id, property.configs);
        await rewritePropertyClients(c, property.id, property.clientIds);
      },
    );
    return property;
  },

  updateProperty(id: string, input: Partial<PropertyInput>) {
    // The first contact on the list is the one the row carries.
    const patch = input.clientIds
      ? { ...input, clientId: input.clientIds[0] ?? null }
      : input;
    void commit(
      ["crm"],
      (db) => ({
        ...db,
        properties: db.properties.map((x) => (x.id === id ? { ...x, ...patch } : x)),
      }),
      async (c) => {
        const columns = patchColumns(patch, PROPERTY_COLUMNS);
        if (Object.keys(columns).length) {
          await run(c.from("properties").update(columns).eq("id", id));
        }
        if (patch.configs) await rewriteConfigs(c, id, patch.configs);
        if (patch.clientIds) await rewritePropertyClients(c, id, patch.clientIds);
      },
    );
  },

  deleteProperty(id: string) {
    void commit(
      ["crm"],
      (db) => ({ ...db, properties: db.properties.filter((x) => x.id !== id) }),
      (c) => run(c.from("properties").delete().eq("id", id)),
    );
  },

  /**
   * Stores what the Drive route created. The folder id on the property is what
   * stops a second click from building a second tree.
   */
  saveDriveFolders(propertyId: string, result: DriveResult) {
    const folders: DriveFolder[] = result.folders.map((f) => ({
      id: newId(),
      name: f.name,
      folderId: f.folderId,
      url: f.url,
    }));
    void commit(
      ["crm"],
      (db) => ({
        ...db,
        properties: db.properties.map((p) =>
          p.id === propertyId
            ? { ...p, driveFolderId: result.folderId, driveFolderUrl: result.url, folders }
            : p,
        ),
      }),
      async (c) => {
        await run(
          c
            .from("properties")
            .update({ drive_folder_id: result.folderId, drive_folder_url: result.url })
            .eq("id", propertyId),
        );
        await run(c.from("property_drive_folders").delete().eq("property_id", propertyId));
        if (folders.length) {
          await run(
            c.from("property_drive_folders").insert(
              folders.map((f) => ({
                id: f.id,
                property_id: propertyId,
                name: f.name,
                folder_id: f.folderId,
                url: f.url,
              })),
            ),
          );
        }
      },
    );
  },

  /**
   * Records a project's Drive folder and its CSF / 3D Team areas, once the
   * Drive route has made them (0015). Through a function, because the 3D
   * Artists' Team Leader may do this but cannot update projects directly.
   */
  saveProjectDrive(projectId: string, folders: ProjectDriveFolders) {
    void commit(
      ["projects"],
      (db) => ({
        ...db,
        projects: db.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                driveFolderId: folders.folderId,
                driveCsfFolderId: folders.csfFolderId,
                driveTeam3dFolderId: folders.team3dFolderId,
              }
            : p,
        ),
      }),
      (c) =>
        run(
          c.rpc("set_project_drive_folders", {
            p_project_id: projectId,
            p_folder_id: folders.folderId,
            p_csf_folder_id: folders.csfFolderId,
            p_team3d_folder_id: folders.team3dFolderId,
          }),
        ),
    );
  },

  /**
   * A project's description alone (0018). Through a function, because the 3D
   * Artists' Team Leader may edit a 3D project's but cannot update projects
   * directly.
   */
  setProjectDescription(projectId: string, description: string) {
    void commit(
      ["projects"],
      (db) => ({
        ...db,
        projects: db.projects.map((p) => (p.id === projectId ? { ...p, description } : p)),
      }),
      (c) =>
        run(
          c.rpc("set_project_description", {
            p_project_id: projectId,
            p_description: description,
          }),
        ),
    );
  },

  /* ------------------------------------------------------------ OBCs */

  createObc(input: ObcInput): Obc {
    const obc: Obc = {
      ...input,
      id: newId(),
      // The database assigns the real code; this placeholder only lives until
      // the refetch that follows the insert.
      code: "OBC-…",
      status: "Draft",
      projectId: null,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["crm"],
      (db) => ({ ...db, obcs: [obc, ...db.obcs] }),
      async (c) => {
        await run(c.from("obcs").insert({ id: obc.id, ...patchColumns(input, OBC_COLUMNS) }));
        await rewriteObcItems(c, obc.id, obc.items);
        await rewriteObcServices(c, obc.id, obc.services);
      },
    );
    return obc;
  },

  /**
   * Edits stay in step with the work. An OBC that has raised projects should
   * not disagree with them about who the client is, so the chain it owns —
   * company, client and property — is pushed down to every project raised
   * from it.
   *
   * Services are *not* pushed down any more. A project is now raised for the
   * particular services it covers, so overwriting its list with everything the
   * quote happens to mention would hand each project the others' work.
   *
   * Tasks are left alone for the same reason they always were. They are
   * written by hand and then lived in: renamed, reassigned, half-submitted,
   * with time logged against them. An OBC edit must never throw that away.
   */
  updateObc(id: string, patch: Partial<ObcInput>) {
    const obc = state.db.obcs.find((x) => x.id === id);
    const linked = state.db.projects.filter((p) => p.obcId === id);
    const syncing = !!obc && linked.length > 0;

    const chain = {
      ...("companyId" in patch ? { companyId: patch.companyId ?? null } : {}),
      ...("clientId" in patch
        ? { clientId: patch.clientId ?? null, clientIds: patch.clientId ? [patch.clientId] : [] }
        : {}),
      ...("propertyId" in patch ? { propertyId: patch.propertyId ?? null } : {}),
    };
    const clientName = "clientId" in patch
      ? (state.db.clients.find((x) => x.id === patch.clientId)?.fullName ??
         state.db.companies.find((x) => x.id === (patch.companyId ?? obc?.companyId))?.name ??
         "")
      : undefined;

    void commit(
      syncing ? ["crm", "projects"] : ["crm"],
      (db) => ({
        ...db,
        obcs: db.obcs.map((x) => (x.id === id ? { ...x, ...patch } : x)),
        projects: syncing
          ? db.projects.map((p) =>
              p.obcId === id
                ? {
                    ...p,
                    ...chain,
                    ...(clientName !== undefined ? { clientName } : {}),
                  }
                : p,
            )
          : db.projects,
      }),
      async (c) => {
        const columns = patchColumns(patch, OBC_COLUMNS);
        if (Object.keys(columns).length) {
          await run(c.from("obcs").update(columns).eq("id", id));
        }
        if (patch.items) await rewriteObcItems(c, id, patch.items);
        if (patch.services) await rewriteObcServices(c, id, patch.services);

        if (!syncing) return;
        const projectColumns: Record<string, unknown> = patchColumns(chain, PROJECT_COLUMNS);
        if (clientName !== undefined) projectColumns.client_name = clientName;
        if (!Object.keys(projectColumns).length) return;
        for (const p of linked) {
          await run(c.from("projects").update(projectColumns).eq("id", p.id));
        }
      },
    );
  },

  /**
   * Deleting an OBC takes the work it created with it — the projects raised
   * from it, and through them (the database cascades) their tasks, time and
   * expenses. The foreign key alone would only blank the link and strand the
   * projects, so they are removed first, by hand.
   */
  deleteObc(id: string) {
    const projectIds = state.db.projects.filter((p) => p.obcId === id).map((p) => p.id);
    void commit(
      projectIds.length ? ["crm", "projects", "tasks", "expenses"] : ["crm"],
      (db) => ({
        ...db,
        obcs: db.obcs.filter((x) => x.id !== id),
        projects: db.projects.filter((p) => !projectIds.includes(p.id)),
        tasks: db.tasks.filter((t) => !t.projectId || !projectIds.includes(t.projectId)),
        expenses: db.expenses.filter((e) => !projectIds.includes(e.projectId)),
      }),
      async (c) => {
        if (projectIds.length) {
          await run(c.from("projects").delete().in("id", projectIds));
        }
        await run(c.from("obcs").delete().eq("id", id));
      },
    );
  },

  /** Locks the quoted services in; the database stamps the time. */
  submitObc(id: string) {
    void commit(
      ["crm"],
      (db) => ({
        ...db,
        obcs: db.obcs.map((x) =>
          x.id === id ? { ...x, status: "Submitted" as const, submittedAt: now() } : x,
        ),
      }),
      (c) => run(c.from("obcs").update({ status: "Submitted" }).eq("id", id)),
    );
  },

  /**
   * Raises a project for some of an OBC's quoted services.
   *
   * Work is allotted line by line: the services that are ready become a
   * project now, the rest wait. `projects.obc_id` carries every project raised
   * from the quote, each line records which of them it went to, and
   * `obcs.project_id` keeps naming the first — it is the handle the sales team
   * already has.
   *
   * The OBC only reads as Converted ("Allotted" on screen) once no line is
   * still waiting. Losing an allotment later is handled in the database, since
   * whoever deletes a project need not be a manager.
   */
  convertObc(
    id: string,
    project: NewProjectInput,
    serviceIds: string[],
    tasks: NewProjectTaskInput[] = [],
  ): Project {
    const created: Project = {
      ...withoutCrmChain({ ...project, obcId: id }),
      id: newId(),
      createdBy: me(),
      createdAt: now(),
    };
    const rows = projectTaskRows(created, tasks);
    const obc = state.db.obcs.find((x) => x.id === id);
    const taking = new Set(serviceIds);
    const services = (obc?.services ?? []).map((x) =>
      taking.has(x.id) ? { ...x, projectId: created.id, taskId: null } : x,
    );
    const first = !obc?.projectId;
    const done = services.length > 0 && services.every(isAllotted);

    void commit(
      withSlots(["crm", "projects", "tasks"], rows.some((t) => t.kind === "content")),
      (db) => ({
        ...db,
        projects: [created, ...db.projects],
        tasks: [...db.tasks, ...rows],
        obcs: db.obcs.map((x) =>
          x.id === id
            ? {
                ...x,
                services,
                ...(first ? { projectId: created.id } : {}),
                ...(done
                  ? { status: "Converted" as const, convertedAt: x.convertedAt ?? now() }
                  : {}),
              }
            : x,
        ),
      }),
      async (c) => {
        // The project has to exist before anything can point at it.
        await insertProject(c, created);
        if (rows.length) {
          await run(c.from("tasks").insert(rows.map((t) => ({ ...taskRow(t), created_by: me() }))));
          await insertTaskLinks(c, rows);
        }
        if (taking.size) {
          await run(
            c
              .from("obc_services")
              .update({ project_id: created.id, task_id: null })
              .in("id", [...taking]),
          );
        }
        const columns: Record<string, unknown> = {};
        if (first) columns.project_id = created.id;
        if (done) columns.status = "Converted";
        if (Object.keys(columns).length) {
          await run(c.from("obcs").update(columns).eq("id", id));
        }
      },
    );
    return created;
  },

  /**
   * Sends delivery services to work that already exists — in practice the
   * individual task just raised for them. Same bookkeeping as a conversion,
   * without a project: the services point at the task, and the OBC closes once
   * none is left waiting.
   */
  allotObcServices(id: string, serviceIds: string[], to: ObcAllotment) {
    const obc = state.db.obcs.find((x) => x.id === id);
    if (!obc || serviceIds.length === 0) return;
    const taking = new Set(serviceIds);
    const link =
      to.kind === "project"
        ? { projectId: to.projectId, taskId: null }
        : { projectId: null, taskId: to.taskId };
    const services = obc.services.map((x) => (taking.has(x.id) ? { ...x, ...link } : x));
    const done = services.length > 0 && services.every(isAllotted);

    void commit(
      ["crm"],
      (db) => ({
        ...db,
        obcs: db.obcs.map((x) =>
          x.id === id
            ? {
                ...x,
                services,
                ...(done
                  ? { status: "Converted" as const, convertedAt: x.convertedAt ?? now() }
                  : {}),
              }
            : x,
        ),
      }),
      async (c) => {
        await run(
          c
            .from("obc_services")
            .update({
              project_id: link.projectId,
              task_id: link.taskId,
            })
            .in("id", [...taking]),
        );
        if (done) {
          await run(c.from("obcs").update({ status: "Converted" }).eq("id", id));
        }
      },
    );
  },

  /* ---------------------------------------------------- content bank */

  createContentEntry(input: ContentInput): ContentEntry {
    const entry: ContentEntry = stampJourney(null, {
      ...input,
      id: newId(),
      stage: null,
      scheduledOn: null,
      carryMonth: null,
      allottedTo: null,
      allottedTaskId: null,
      motionAllottedTo: null,
      motionAllottedTaskId: null,
      deliveryDate: null,
      startedAt: null,
      startedBy: null,
      readyAt: null,
      allottedAt: null,
      completedAt: null,
      // Only the database lays out slots; anything a writer adds is an extra.
      slot: null,
      createdBy: me(),
      createdAt: now(),
    }, me());
    void commit(
      ["content", "notifications"],
      (db) => ({ ...db, contentEntries: [entry, ...db.contentEntries] }),
      (c) =>
        run(c.from("content_bank").insert({ id: entry.id, ...patchColumns(input, CONTENT_COLUMNS) })),
    );
    return entry;
  },

  updateContentEntry(id: string, patch: Partial<ContentInput>) {
    // A new type moves the default estimate of the tasks the piece is allotted to (0031).
    const holders = "type" in patch ? pieceHolders(state.db.contentEntries, id) : [];
    void commit(
      holders.length ? ["content", "tasks", "notifications"] : ["content", "notifications"],
      (db) => {
        // A new type can settle a two-part piece's design (0028).
        const contentEntries = db.contentEntries.map((x) =>
          x.id === id ? settleDesign(stampJourney(x, { ...x, ...patch }, me()), db.tasks) : x,
        );
        return { ...db, contentEntries, tasks: followPocEstimates(db.tasks, contentEntries, holders) };
      },
      (c) => run(c.from("content_bank").update(patchColumns(patch, CONTENT_COLUMNS)).eq("id", id)),
    );
  },

  deleteContentEntry(id: string) {
    // Its tasks lose their piece of content, and with it their estimate (0031).
    const holders = pieceHolders(state.db.contentEntries, id);
    void commit(
      holders.length ? ["content", "tasks"] : ["content"],
      (db) => {
        const contentEntries = db.contentEntries.filter((x) => x.id !== id);
        return { ...db, contentEntries, tasks: followPocEstimates(db.tasks, contentEntries, holders) };
      },
      (c) => run(c.from("content_bank").delete().eq("id", id)),
    );
  },

  /* ------------------------------------------------ comments & minutes */

  /*
   * Allotting and staging are narrower than editing, and held by more people
   * than the writer, so they go through their own functions rather than the
   * writer-only update policy (0022).
   */
  assignContentTask(taskId: string, userId: string) {
    void commit(
      ["tasks", "content", "notifications"],
      (db) => ({
        ...db,
        tasks: db.tasks.map((t) => (t.id === taskId ? { ...t, assigneeId: userId } : t)),
        // Its empty pieces become the writer's, as the database does.
        contentEntries: db.contentEntries.map((e) =>
          e.taskId === taskId && e.slot !== null && isContentEmpty(e)
            ? { ...e, createdBy: userId }
            : e,
        ),
      }),
      (c) => run(c.rpc("assign_content_task", { p_task_id: taskId, p_profile_id: userId })),
    );
  },

  /*
   * The pieces are renumbered and the counts moved by the database, so this
   * waits for it and then reloads tasks and content rather than guessing.
   */
  splitContentTask(taskId: string, input: SplitContentInput): Promise<boolean> {
    // The new task reopens a completed project (0022).
    return commit(["projects", "tasks", "content", "notifications"], null, (c) =>
      run(
        c.rpc("split_content_task", {
          p_task_id: taskId,
          p_piece_ids: input.pieceIds,
          p_title: input.title,
          p_assignee_id: input.assigneeId,
          p_start_date: input.startDate,
          p_due_date: input.dueDate,
          p_estimated_hours: input.estimatedHours,
          p_priority: input.priority,
        }),
      ),
    );
  },

  allotContent(
    entryId: string,
    allotment: ContentAllotment | null,
    reel: ContentAllotment | null = null,
  ) {
    // New tasks are created first, in the same ordered write, so the function
    // can check each part lands on a task its holder has.
    const taskFor = (a: ContentAllotment | null): Task | null =>
      a && "newTask" in a
        ? {
            kind: "standard",
            contentCount: 0,
            contentTypes: [],
            ...a.newTask,
            ...newTaskEstimate("standard", a.newTask.estimatedHours, a.newTask.estimateIsManual),
            recurrence: null,
            id: newId(),
            createdBy: me(),
            createdAt: now(),
            sessions: [],
            submissions: [],
            reviews: [],
            remarks: [],
          }
        : null;
    const task = taskFor(allotment);
    const reelTask = allotment ? taskFor(reel) : null;
    const userId = allotment?.userId ?? null;
    const taskId = task?.id ?? (allotment && "taskId" in allotment ? allotment.taskId : null);
    const reelUserId = allotment ? (reel?.userId ?? null) : null;
    const reelTaskId = allotment
      ? (reelTask?.id ?? (reel && "taskId" in reel ? reel.taskId : null))
      : null;
    const created = [task, reelTask].filter((t): t is Task => !!t);

    // Tasks always reload: the ones the piece leaves and reaches take their new
    // default estimate (0031).
    void commit(
      ["content", "tasks", "notifications"],
      (db) => {
        const tasks = [...db.tasks, ...created];
        const before = db.contentEntries.find((e) => e.id === entryId);
        // Allotted to a task already approved: its design is done (0028).
        const contentEntries = db.contentEntries.map((e) =>
          e.id === entryId
            ? settleDesign(
                stampJourney(e, {
                  ...e,
                  allottedTo: userId,
                  allottedTaskId: taskId,
                  motionAllottedTo: reelUserId,
                  motionAllottedTaskId: reelTaskId,
                }),
                tasks,
              )
            : e,
        );
        return {
          ...db,
          tasks: followPocEstimates(tasks, contentEntries, [
            before?.allottedTaskId,
            before?.motionAllottedTaskId,
            taskId,
            reelTaskId,
          ]),
          contentEntries,
        };
      },
      async (c) => {
        for (const t of created) {
          await run(c.from("tasks").insert({ ...taskRow(t), created_by: me() }));
        }
        await run(
          c.rpc("allot_content", {
            p_content_id: entryId,
            p_profile_id: userId,
            p_task_id: taskId,
            p_motion_profile_id: reelUserId,
            p_motion_task_id: reelTaskId,
          }),
        );
      },
    );
  },

  setContentDeliveryDate(entryId: string, date: string | null) {
    void commit(
      ["content"],
      (db) => ({
        ...db,
        contentEntries: db.contentEntries.map((e) =>
          e.id === entryId
            ? {
                ...e,
                deliveryDate: date,
                // A scheduled piece's day is its delivery date (0046).
                ...(e.stage === "Scheduled" ? { scheduledOn: date } : {}),
              }
            : e,
        ),
      }),
      (c) => run(c.rpc("set_content_delivery_date", { p_content_id: entryId, p_date: date })),
    );
  },

  setContentPlacement(entryId: string, placement: ContentPlacement) {
    void commit(
      ["content"],
      (db) => ({
        ...db,
        contentEntries: db.contentEntries.map((e) => (e.id === entryId ? { ...e, placement } : e)),
      }),
      (c) => run(c.rpc("set_content_placement", { p_content_id: entryId, p_placement: placement })),
    );
  },

  startContentPiece(entryId: string) {
    const startedAt = now();
    void commit(
      ["content"],
      (db) => ({
        ...db,
        contentEntries: db.contentEntries.map((e) =>
          e.id === entryId && !e.startedAt ? { ...e, startedAt, startedBy: me() } : e,
        ),
      }),
      (c) => run(c.rpc("start_content_piece", { p_content_id: entryId })),
    );
  },

  setContentStage(entryId: string, stage: ContentStage | null, date: string | null = null) {
    const scheduledOn = stage === "Scheduled" ? date : null;
    const carryMonth = stage === "Carry Forwarded" && date ? `${date.slice(0, 7)}-01` : null;
    void commit(
      ["content"],
      (db) => ({
        ...db,
        // Marked ready after its design task was approved: on to Design
        // Completed in the same step (0028).
        contentEntries: db.contentEntries.map((e) =>
          e.id === entryId
            ? settleDesign(
                stampJourney(e, {
                  ...e,
                  stage,
                  scheduledOn,
                  carryMonth,
                  // The day it is scheduled for is its delivery date (0042).
                  deliveryDate: scheduledOn ?? e.deliveryDate,
                }),
                db.tasks,
              )
            : e,
        ),
      }),
      (c) =>
        run(
          c.rpc("set_content_stage", { p_content_id: entryId, p_stage: stage, p_date: date }),
        ),
    );
  },

  addComment(entityType: CollabEntity, entityId: string, body: string) {
    const trimmed = body.trim();
    if (!trimmed) return;
    const comment: Comment = {
      id: newId(),
      entityType,
      entityId,
      body: trimmed,
      createdBy: me(),
      createdAt: now(),
    };
    void commit(
      ["collab"],
      (db) => ({ ...db, comments: [...db.comments, comment] }),
      (c) =>
        run(
          c.from("comments").insert({
            id: comment.id,
            entity_type: entityType,
            entity_id: entityId,
            body: trimmed,
          }),
        ),
    );
  },

  deleteComment(id: string) {
    void commit(
      ["collab"],
      (db) => ({ ...db, comments: db.comments.filter((x) => x.id !== id) }),
      (c) => run(c.from("comments").delete().eq("id", id)),
    );
  },

  /** Creates a new set of minutes, or rewrites the one whose id is given. */
  saveMinutes(input: MinutesInput, id?: string) {
    const row = {
      entity_type: input.entityType,
      entity_id: input.entityId,
      title: input.title.trim(),
      meeting_date: input.meetingDate,
      attendees: input.attendees,
      body: input.body,
    };
    if (id) {
      void commit(
        ["collab"],
        (db) => ({
          ...db,
          minutes: db.minutes.map((x) => (x.id === id ? { ...x, ...input } : x)),
        }),
        (c) => run(c.from("minutes").update(row).eq("id", id)),
      );
      return;
    }
    const entry: MeetingMinutes = { ...input, id: newId(), createdBy: me(), createdAt: now() };
    void commit(
      ["collab"],
      (db) => ({ ...db, minutes: [entry, ...db.minutes] }),
      (c) => run(c.from("minutes").insert({ id: entry.id, ...row })),
    );
  },

  deleteMinutes(id: string) {
    void commit(
      ["collab"],
      (db) => ({ ...db, minutes: db.minutes.filter((x) => x.id !== id) }),
      (c) => run(c.from("minutes").delete().eq("id", id)),
    );
  },
};

async function insertProject(c: SupabaseClient, p: Project) {
  await run(
    c.from("projects").insert({
      ...projectRow(p),
      created_by: me(),
      ...seriesColumns(p.recurrence as RecurrenceSeries | null | undefined),
    }),
  );
  if (p.services.length) {
    await run(c.from("project_services").insert(p.services.map((service) => ({ project_id: p.id, service }))));
  }
  if (p.memberIds.length) {
    await run(
      c.from("project_members").insert(p.memberIds.map((profile_id) => ({ project_id: p.id, profile_id }))),
    );
  }
}

/* ------------------------------------------------------------ provider */

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    void init();
  }, []);

  const { db: everything, auth, userId, toasts, loaded } = snapshot;

  // Blueprints are taken out once here, so no page has to remember to.
  const { db, blueprints, allTasks } = useMemo(() => {
    // Which tasks are still waiting is worked out here too, from the statuses
    // on screen, so every page reads it off the task (0014).
    const marked = markWaiting(everything.tasks, everything.fileItems);
    const split = splitBlueprints(everything.projects, marked);
    const hiddenTasks = new Set(split.blueprintTasks.map((t) => t.id));
    return {
      db: readOnDemand({
        ...everything,
        projects: split.projects,
        tasks: split.tasks,
        contentEntries: everything.contentEntries.filter(
          (e) => !e.taskId || !hiddenTasks.has(e.taskId),
        ),
      }),
      blueprints: { projects: split.blueprintProjects, tasks: split.blueprintTasks },
      // Blueprints included, for the lookups by id below.
      allTasks: marked,
    };
  }, [everything]);

  const currentUser = useMemo(
    () => (auth === "signed-in" ? (db.users.find((u) => u.id === userId) ?? null) : null),
    [auth, db.users, userId],
  );

  const userById = useCallback(
    (id: string | null | undefined) => (id ? db.users.find((u) => u.id === id) : undefined),
    [db.users],
  );
  // Lookups by id still find a blueprint: a link or a form handed one by the
  // Recurrence page must work. Only lists leave them out.
  const projectById = useCallback(
    (id: string) => everything.projects.find((p) => p.id === id),
    [everything.projects],
  );
  // Marked, so a task opened by id still knows what it waits on.
  const taskById = useCallback(
    (id: string) => allTasks.find((t) => t.id === id),
    [allTasks],
  );
  // These read `everything`, not `db`: naming db.vendors here would download the
  // vendors for every screen. Looking one up is what asks for them.
  const { vendors, companies, clients, properties, obcs } = everything;
  const vendorById = useCallback(
    (id: string) => {
      if (id) needScope("vendors");
      return vendors.find((v) => v.id === id);
    },
    [vendors],
  );
  const companyById = useCallback(
    (id: string | null | undefined) => {
      if (!id) return undefined;
      needScope("crm");
      return companies.find((x) => x.id === id);
    },
    [companies],
  );
  const clientById = useCallback(
    (id: string | null | undefined) => {
      if (!id) return undefined;
      needScope("crm");
      return clients.find((x) => x.id === id);
    },
    [clients],
  );
  const propertyById = useCallback(
    (id: string | null | undefined) => {
      if (!id) return undefined;
      needScope("crm");
      return properties.find((x) => x.id === id);
    },
    [properties],
  );
  const obcById = useCallback(
    (id: string | null | undefined) => {
      if (!id) return undefined;
      needScope("crm");
      return obcs.find((x) => x.id === id);
    },
    [obcs],
  );

  const scopesReady = useCallback(
    (scopes: readonly Scope[]) => {
      for (const s of scopes) needScope(s);
      return scopes.every((s) => loaded.has(s));
    },
    [loaded],
  );

  const value = useMemo<StoreValue>(
    () => ({
      db,
      blueprints,
      ready: auth === "signed-in" || auth === "signed-out",
      configured: isSupabaseConfigured,
      currentUser,
      toasts,
      showToast: toast,
      dismissToast,
      userById,
      projectById,
      taskById,
      vendorById,
      companyById,
      clientById,
      propertyById,
      obcById,
      scopesReady,
      ...actions,
      ...linkActions,
      ...masterActions,
      ...crmActions,
      ...websiteActions,
      ...invoiceActions,
      ...inventoryActions,
      ...activityActions,
    }),
    [
      db,
      blueprints,
      auth,
      currentUser,
      toasts,
      userById,
      projectById,
      taskById,
      vendorById,
      companyById,
      clientById,
      propertyById,
      obcById,
      scopesReady,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}

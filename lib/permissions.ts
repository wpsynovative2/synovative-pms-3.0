import {
  WEBSITE_DEV_DEPARTMENT,
  CLIENT_SERVICING_DEPARTMENT,
  THREE_D_DEPARTMENT,
  THREE_D_SERVICE,
  type ProjectDriveArea,
  BUSINESS_DEV_DEPARTMENT,
  CONTENT_AUTHOR_DEPARTMENTS,
  CONTENT_WRITER_DEPARTMENT,
  FINANCE_DEPARTMENT,
  SMM_DEPARTMENT,
} from "./master-data";
import { isContentStarted } from "./types";
import type { CollabEntity, ContentEntry, Project, Role, Task, User } from "./types";

/**
 * Permission matrix from PRD §4.2.
 *
 * The UI uses these helpers to hide/disable actions. In production the same
 * rules must also exist as Supabase Row Level Security policies (§19) — the
 * client checks are convenience, not security.
 */

const GLOBAL_MANAGERS: Role[] = ["super_admin", "admin", "manager"];

export const isSuperAdmin = (u: User) => u.role === "super_admin";
export const isGlobalManager = (u: User) => GLOBAL_MANAGERS.includes(u.role);
export const isTeamLeader = (u: User) => u.role === "team_leader";
export const isFinance = (u: User) => u.departments.includes(FINANCE_DEPARTMENT);

/** Like Finance, these rights come from the department, not the role. */
export const isBusinessExec = (u: User) =>
  u.departments.includes(BUSINESS_DEV_DEPARTMENT);
export const isContentWriter = (u: User) =>
  u.departments.includes(CONTENT_WRITER_DEPARTMENT);
export const isSocialMediaMarketer = (u: User) =>
  u.departments.includes(SMM_DEPARTMENT);

export const isWebsiteDev = (u: User) => u.departments.includes(WEBSITE_DEV_DEPARTMENT);

/* -------------------------------------------------------------- invoices */

/*
 * Invoices from Zoho Books (0009). Read only — Books is the system of record.
 * Accounts & Finance and Super Admins fetch, sync, refetch and delete them, and
 * with Admins tie them to the work they bill for (0024); Business Development
 * reads them.
 * Mirrors can_view_invoices / can_manage_invoices / can_link_invoices.
 */
export const canManageInvoices = (u: User) => isSuperAdmin(u) || isFinance(u);
export const canLinkInvoices = (u: User) => canManageInvoices(u) || u.role === "admin";
export const canViewInvoices = (u: User) =>
  canManageInvoices(u) || u.role === "admin" || isBusinessExec(u);

/**
 * Payment follow-ups (0011): the people who manage invoices log calls and
 * schedule the next one; whoever logged a call, or a Super Admin, deletes it.
 * Mirrors the invoice_calls policies.
 */
export const canLogInvoiceCalls = canManageInvoices;
export const canDeleteInvoiceCall = (u: User, createdBy: string | null) =>
  canManageInvoices(u) && (createdBy === u.id || isSuperAdmin(u));

/**
 * People given the Properties page's Not invoiced tab by name, beyond the
 * roles and department below. Matched on the full name, ignoring case and
 * spacing. They must also be able to read invoices (canViewInvoices): without
 * that the tab would show every project as not invoiced.
 */
const NOT_INVOICED_VIEWERS = ["hasim shaikh", "hasim shaik"];

const normalName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The Properties page's Not invoiced tab: Super Admin, Admin, Accounts &
 * Finance, and the people named above. A view, not a right of its own — the
 * invoice data behind it is guarded by can_view_invoices() (0009).
 */
export const canSeeNotInvoicedProperties = (u: User) =>
  canViewInvoices(u) &&
  (isSuperAdmin(u) ||
    u.role === "admin" ||
    isFinance(u) ||
    NOT_INVOICED_VIEWERS.includes(normalName(u.fullName)));

/* ------------------------------------------------------------- 3D module */

/*
 * The 3D module (0022, Archi-3d.md) is for the 3D Artists department, global
 * managers and Business Development, and nobody else. Mirrors is_3d_artist,
 * is_3d_team_leader and can_manage_task_groups.
 */
export const isThreeDArtist = (u: User) => u.departments.includes(THREE_D_DEPARTMENT);
export const isThreeDTeamLeader = (u: User) => isTeamLeader(u) && isThreeDArtist(u);
export const canViewThreeD = (u: User) =>
  isGlobalManager(u) || isThreeDArtist(u) || isBusinessExec(u);
export const canCreateThreeDProjects = (u: User) =>
  isGlobalManager(u) || isThreeDTeamLeader(u);
export const canManageTaskGroups = (u: User, p: Project) =>
  !!p.is3d && (isGlobalManager(u) || p.leaderId === u.id || isThreeDTeamLeader(u));

/**
 * Files to receive (0016): add, rename, tick and delete them. The people who lay
 * out a 3D project's groups. Mirrors the file_groups / file_items policies.
 */
export const canManageProjectFiles = canManageTaskGroups;

/* -------------------------------------------------------------- websites */

/*
 * Websites (0020). Mirrors can_view_websites, can_manage_websites,
 * can_see_website_passwords and can_renew_websites.
 */
export const canViewWebsites = (u: User) =>
  isGlobalManager(u) || isWebsiteDev(u) || isFinance(u) || isBusinessExec(u);
export const canManageWebsites = (u: User) => isGlobalManager(u) || isWebsiteDev(u);
/** Managers below Admin are left out on purpose: these are client passwords. */
export const canSeeWebsitePasswords = (u: User) =>
  u.role === "super_admin" || u.role === "admin" || isWebsiteDev(u);
export const canRenewWebsites = (u: User) => canManageWebsites(u) || isFinance(u);

/* ------------------------------------------------------- user management */

export const canAddUsers = (u: User) =>
  ["super_admin", "admin", "hr_admin"].includes(u.role);

export const canEditUsers = canAddUsers;

/** Who sees the Activity tab on Reports. Mirrors can_view_user_activity() (0030). */
export const canViewUserActivity = (u: User) => ["super_admin", "admin"].includes(u.role);

export const canDeleteUsers = (u: User) => isSuperAdmin(u);

/** Only a Super Admin can grant the Admin role (§4.2). */
export const canAssignAdminRole = (u: User) => isSuperAdmin(u);

export function assignableRoles(u: User): Role[] {
  const base: Role[] = ["manager", "hr_admin", "team_leader", "team_member"];
  return canAssignAdminRole(u) ? ["admin", ...base] : base;
}

/**
 * Seniority for account management (§4.2). Someone may only edit accounts at or
 * below their own level: an HR Admin cannot touch an Admin or a Super Admin,
 * and an Admin cannot touch a Super Admin. Everyone else manages no accounts at
 * all, so their rank never comes into play.
 */
const ACCOUNT_RANK: Record<Role, number> = {
  super_admin: 3,
  admin: 2,
  hr_admin: 1,
  manager: 0,
  team_leader: 0,
  team_member: 0,
};

export const outranksAccount = (actor: Role, target: Role) =>
  ACCOUNT_RANK[actor] >= ACCOUNT_RANK[target];

/** Whether this user may edit that account — name, email, role, password or status. */
export const canEditUser = (u: User, target: User) =>
  canEditUsers(u) && outranksAccount(u.role, target.role);

/** Hard delete stays Super Admin only, and never your own account. */
export const canDeleteUser = (u: User, target: User) =>
  canDeleteUsers(u) && target.id !== u.id;

/* --------------------------------------------------------------- calendar */

export const canManageCalendar = (u: User) =>
  u.role === "super_admin" || u.role === "hr_admin";

/* --------------------------------------------------------------- projects */

export const canCreateProjects = (u: User) => isGlobalManager(u);

export const isProjectLeader = (u: User, p: Project) => p.leaderId === u.id;

/** A Team Leader listed among the project's Team Members (0017). */
export const isTeamLeaderMember = (u: User, p: Project) =>
  isTeamLeader(u) && p.memberIds.includes(u.id);

/** Global managers edit any project; a Project Leader edits only their own. */
export const canEditProject = (u: User, p: Project) =>
  isGlobalManager(u) || isProjectLeader(u, p);

/**
 * A project's description: whoever may edit the project, and for a 3D project
 * the 3D Artists' Team Leader too (0018). Mirrors can_edit_project_description.
 */
export const canEditProjectDescription = (u: User, p: Project) =>
  canEditProject(u, p) || (!!p.is3d && isThreeDTeamLeader(u));

/* ------------------------------------------------------- project Drive */

/**
 * A project selling a 3D walkthrough can have a Drive folder made for it, by
 * whoever may edit the project or the 3D Artists' Team Leader. The folder
 * holds two areas. Mirrors can_create_project_drive() (0015).
 */
export const projectNeedsDrive = (p: Project) => p.services.includes(THREE_D_SERVICE);
export const canCreateProjectDrive = (u: User, p: Project) =>
  projectNeedsDrive(p) &&
  (canEditProject(u, p) || (isTeamLeader(u) && u.departments.includes(THREE_D_DEPARTMENT)));

/**
 * Who sees each area of a project's Drive folder, in the PMS: CSF is for
 * client servicing (the Project Managers desk), Super Admin, Admin, Manager and
 * the 3D Artists' Team Leader; 3D Team is for the 3D Artists department only.
 * The folders are not shared on Drive itself - this decides what the PMS shows
 * and lets you upload to. The Drive API routes check it again server-side.
 */
export function canUseProjectDriveArea(
  u: Pick<User, "role" | "departments">,
  area: ProjectDriveArea,
): boolean {
  const threeD = u.departments.includes(THREE_D_DEPARTMENT);
  if (area === "team3d") return threeD;
  return (
    GLOBAL_MANAGERS.includes(u.role) ||
    u.departments.includes(CLIENT_SERVICING_DEPARTMENT) ||
    (u.role === "team_leader" && threeD)
  );
}

export const canDeleteProject = (u: User, p: Project) =>
  isGlobalManager(u) || isProjectLeader(u, p);

export const canViewAllProjects = (u: User) =>
  isGlobalManager(u) || isTeamLeader(u);

/**
 * A user can open a project when they can see everything, lead it, or hold at
 * least one task in it — in which case they see *all* of that project's tasks
 * (§4.2, "View projects where user has ≥ 1 task"). Being listed as a team
 * member grants nothing on its own. A Team Leader additionally sees every
 * project their department is working on.
 */
export function canViewProject(u: User, p: Project, tasks: Task[]): boolean {
  if (isGlobalManager(u)) return true;
  if (isProjectLeader(u, p)) return true;
  if (tasks.some((t) => t.projectId === p.id && t.assigneeId === u.id)) return true;
  // A Team Leader follows every project their department is working on, even
  // when none of its tasks is theirs. Seeing it does not make them its
  // reviewer - see canReviewTask.
  if (
    isTeamLeader(u) &&
    tasks.some((t) => t.projectId === p.id && u.departments.includes(t.department))
  ) {
    return true;
  }
  // A Team Leader put on the project's team sees it, so they can raise and
  // hand out its tasks (0017). For anyone else membership grants nothing.
  if (isTeamLeaderMember(u, p)) return true;
  // The 3D Artists' Team Leader and Business Development see every 3D project
  // (0022), so the 3D module is not empty for them.
  if (p.is3d && (isThreeDTeamLeader(u) || isBusinessExec(u))) return true;
  // The Content Writers' and Social Media Marketing Team Leaders also follow
  // every project with a content task, whatever department it is filed under
  // (0025, 0028).
  return (
    seesEveryContentTask(u) &&
    tasks.some((t) => t.projectId === p.id && t.kind === "content")
  );
}

/**
 * The narrower set behind the "My projects" tab: projects this person is
 * personally on, rather than every project their department touches.
 */
export function myProjects(u: User, projects: Project[], tasks: Task[]): Project[] {
  return projects.filter(
    (p) =>
      isProjectLeader(u, p) ||
      isTeamLeaderMember(u, p) ||
      tasks.some((t) => t.projectId === p.id && t.assigneeId === u.id),
  );
}

export function visibleProjects(
  u: User,
  projects: Project[],
  tasks: Task[],
): Project[] {
  return projects.filter((p) => canViewProject(u, p, tasks));
}

/* ------------------------------------------------------------ task create */

/** §4.2 "Create tasks in a project" — Team Leaders may create in any project. */
export function canCreateTaskInProject(u: User, p: Project): boolean {
  return isGlobalManager(u) || isProjectLeader(u, p) || isTeamLeader(u);
}

/**
 * Who can add a task thumbnail (0026): whoever can open the form it is on, which
 * canCreateTaskInProject and canEditTaskFully between them allow. Takes the two
 * fields a server route has to hand.
 */
export const canUploadThreeDThumbnail = (
  u: Pick<User, "id" | "role">,
  p: Pick<Project, "leaderId">,
) => GLOBAL_MANAGERS.includes(u.role) || u.role === "team_leader" || p.leaderId === u.id;

/**
 * Repeating projects and individual tasks are set up by Super Admin, Admin and
 * Manager only — a Project Leader or Team Leader can edit the work but not the
 * repeat rule.
 */
export const canSetRecurrence = (u: User) => isGlobalManager(u);

/** §10 — Project Leaders explicitly cannot create individual tasks. */
export const canManageIndividualTasks = (u: User) =>
  isGlobalManager(u) || isTeamLeader(u);

/* -------------------------------------------------------------- task edit */

/**
 * Full edit (title, dates, assignee, …). Team Leaders may fully edit only the
 * tasks they created themselves (§4.2).
 */
export function canEditTaskFully(
  u: User,
  task: Task,
  project: Project | null,
): boolean {
  if (isGlobalManager(u)) return true;
  if (task.projectId && project && isProjectLeader(u, project)) return true;
  if (isTeamLeader(u) && task.createdBy === u.id) return true;
  return false;
}

export const canDeleteTask = canEditTaskFully;

/** Work with a reviewer, the client, or already approved stays where it is. */
export const ASSIGN_LOCKED_STATUSES: Task["status"][] = [
  "Submitted",
  "Waiting for Client Response",
  "Approved",
];

/**
 * Who may hand a task to someone: anyone who may edit it fully, and a Team
 * Leader for any task of a project they can see - assigning only, the rest
 * stays with its creator (0016). Mirrors can_assign_task().
 */
export function canAssignTask(u: User, task: Task, project: Project | null): boolean {
  if (ASSIGN_LOCKED_STATUSES.includes(task.status)) return false;
  return canEditTaskFully(u, task, project) || (isTeamLeader(u) && !!task.projectId);
}

/** Timer + remarks belong to the assignee alone (§4.2, §9.4). */
export const isAssignee = (u: User, task: Task) => task.assigneeId === u.id;

export const canRunTimer = isAssignee;

/** Assignee-authored remarks for the reviewer; anyone who can see the task reads them. */
export function canAddRemark(
  u: User,
  task: Task,
  project: Project | null,
): boolean {
  return isAssignee(u, task) || canReviewTask(u, task, project);
}

/* ------------------------------------------------------------ task review */

export function canReviewTask(
  u: User,
  task: Task,
  project: Project | null,
): boolean {
  if (isGlobalManager(u)) return true;
  // A Team Leader reviews the work they allotted, wherever it sits - that is
  // the only review right the role carries. Seeing their department's other
  // projects does not extend it.
  if (isTeamLeader(u) && task.createdBy === u.id) return true;
  // The Content Writers' Team Leader also reviews every content task, whoever
  // raised it, bar their own. Mirrors can_review_task().
  if (isContentTeamLeader(u) && isContentTask(task) && !isAssignee(u, task)) return true;
  // Individual tasks otherwise belong to Super Admin, Admin or Manager (§12.2).
  if (task.projectId === null) return false;
  return !!project && isProjectLeader(u, project);
}

/**
 * The "Awaiting my review" queue. Being *allowed* to review something is not the
 * same as it being yours to chase: a Super Admin may review anything in the
 * company, but their queue is the work they allotted themselves plus the
 * projects they lead. Opening someone else's task and reviewing it still works.
 */
export function isMyReviewQueue(u: User, task: Task, project: Project | null): boolean {
  if (!canReviewTask(u, task, project)) return false;
  return (
    task.createdBy === u.id ||
    (!!project && isProjectLeader(u, project)) ||
    (isContentTeamLeader(u) && isContentTask(task))
  );
}

/* -------------------------------------------------------------- task view */

export function canViewTask(
  u: User,
  task: Task,
  project: Project | null,
): boolean {
  if (isGlobalManager(u)) return true;
  if (isAssignee(u, task)) return true;
  if (task.createdBy === u.id) return true;
  if (task.projectId && project) {
    if (isProjectLeader(u, project)) return true;
    // Anyone holding a task in the project sees every task in it.
    return false;
  }
  return false;
}

export function visibleTasks(u: User, tasks: Task[], projects: Project[]) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  // Whoever may open a project sees every task in it - the same projects the
  // database lets them read (my_project_ids): their own, ones they lead, their
  // department's for a Team Leader, and every project with a content task for
  // the Content Writers' Team Leader (0025).
  const open = new Map<string, boolean>();
  const canOpen = (projectId: string) => {
    let ok = open.get(projectId);
    if (ok === undefined) {
      const project = byId.get(projectId);
      ok = !!project && canViewProject(u, project, tasks);
      open.set(projectId, ok);
    }
    return ok;
  };
  return tasks.filter((t) => {
    const project = t.projectId ? (byId.get(t.projectId) ?? null) : null;
    if (canViewTask(u, t, project)) return true;
    return !!t.projectId && canOpen(t.projectId);
  });
}

/**
 * What the Tasks page lists. Global managers keep the company-wide view;
 * everyone else — Team Leaders and Project Leaders included — sees only the
 * tasks assigned to them. Wider access still exists where the work needs it:
 * a project's own page lists all of that project's tasks, and reviewers still
 * get their review queue.
 */
export function assignedTaskScope(u: User, tasks: Task[], projects: Project[]): Task[] {
  const visible = visibleTasks(u, tasks, projects);
  return isGlobalManager(u) ? visible : visible.filter((t) => t.assigneeId === u.id);
}

/* --------------------------------------------------------------- expenses */

/** Only the Project Leader of the project adds expenses (§4.2, §8). */
export const canAddExpense = (u: User, p: Project) => isProjectLeader(u, p);

/** Accounts & Finance department members approve or reject (§4.1). */
export const canReviewExpense = (u: User) => isFinance(u);

export const canViewExpenses = (u: User, p: Project, tasks: Task[]) =>
  isFinance(u) || canViewProject(u, p, tasks);

/* -------------------------------------------------------------- templates */

export const canManageTemplates = (u: User) =>
  u.role === "super_admin" || u.role === "admin";

/* -------------------------------------------------- workload & reporting */

export const canViewWorkload = (u: User) => isGlobalManager(u) || isTeamLeader(u);

export const canViewReports = canViewWorkload;

/** Departments a user may slice workload/reports by; null → all departments. */
export function scopedDepartments(u: User): string[] | null {
  if (isGlobalManager(u)) return null;
  if (isTeamLeader(u)) return u.departments;
  return [];
}

/* ---------------------------------------------------------------- vendors */

export const canManageVendors = (u: User) => isGlobalManager(u) || isFinance(u);

/* ---------------------------------------------------- operational links */

/** Super Admin, Admin and Manager manage links; everyone else reads them. */
export const canManageLinks = (u: User) => isGlobalManager(u);

/* --------------------------------------------------------------- CRM */

/**
 * Companies, Clients, Properties and OBCs are the sales team's records, so
 * Business Development Executives keep them alongside the global managers.
 */
export const canManageCrm = (u: User) => isGlobalManager(u) || isBusinessExec(u);

/**
 * Who sees that a client exists at all, wherever a project, task, company,
 * property or piece would name one. Everyone else gets no rows from clients.
 * Mirrors can_see_clients() (0020).
 */
export const canSeeClients = (u: User) =>
  isGlobalManager(u) || isBusinessExec(u) || isFinance(u);

/**
 * Everything held on a client - numbers, email, designation. A Manager gets
 * the name and no more. Mirrors can_see_client_details() (0020).
 */
export const canSeeClientDetails = (u: User) =>
  u.role === "super_admin" || u.role === "admin" || isBusinessExec(u) || isFinance(u);

/** The Clients module is the contact book, so it goes with the details. */
export const canViewClientsModule = canSeeClientDetails;

/**
 * Company phone numbers: Super Admin, Admin, Managers and the Business
 * Development Executives department, who call them. A client's numbers go by
 * canSeeClientDetails. Mirrors crm_phone_numbers() (0009, 0013, 0020).
 */
export const canSeeCrmPhones = (u: User) => isGlobalManager(u) || isBusinessExec(u);

/* ------------------------------------------------------ System Inventory */

/** Add, edit, move, allot and delete hardware. Mirrors can_manage_inventory() (0011). */
export const canManageInventory = (u: User) => u.role === "super_admin" || u.role === "admin";

/**
 * The whole register and its history, read-only for Managers. Everyone else
 * sees only the workstation allotted to them. Mirrors can_view_inventory().
 */
export const canViewInventory = (u: User) => isGlobalManager(u);

/**
 * Deleting is narrower than editing: these records are referenced by projects
 * that may already be running, so only Super Admin and Admin may remove one.
 */
export const canDeleteCrm = (u: User) =>
  u.role === "super_admin" || u.role === "admin";

/** A Business Executive raises the OBC; only a manager turns it into work. */
export const canConvertObc = (u: User) => isGlobalManager(u);

/* ------------------------------------------------------- Content Bank */

/**
 * Writing content belongs to the two desks that draft it — Content Writers and
 * Social Media Marketing. It is a department right, so no role overrides it.
 */
export const canWriteContent = (u: User) =>
  u.departments.some((d) => (CONTENT_AUTHOR_DEPARTMENTS as readonly string[]).includes(d));

/** A writer edits their own copy; nobody else rewrites it. */
export const canEditContentEntry = (u: User, entry: ContentEntry) =>
  canWriteContent(u) && entry.createdBy === u.id;

/**
 * A slot is one of the pieces a content task asked for; it is cleared rather
 * than deleted, and the database refuses the delete (0026).
 */
export const canDeleteContentEntry = (u: User, entry: ContentEntry) =>
  entry.slot === null && (canEditContentEntry(u, entry) || canDeleteCrm(u));

/**
 * Reading follows the project: anyone holding at least one task on it — plus
 * its leader, its department's Team Leader and the global managers — sees the
 * content written for it. On top of that, whoever a piece was allotted to
 * reads it wherever they stand, since a piece is routinely handed to someone
 * before they have any task on the project.
 */
export const canViewContentEntry = (
  u: User,
  entry: ContentEntry,
  projects: Project[],
  tasks: Task[],
) => {
  if (entry.allottedTo === u.id || entry.motionAllottedTo === u.id) return true;
  // Every Team Leader reads the whole Content Bank (0028).
  if (isTeamLeader(u)) return true;
  const project = projects.find((p) => p.id === entry.projectId);
  return !!project && canViewProject(u, project, tasks);
};

/* -------------------------------------------------------- content tasks */

/**
 * A content task is a batch: one task carrying several pieces. The writer
 * reports where each piece has got to through its stage; the task itself is
 * submitted and reviewed like any other (0024).
 */
export const isContentTask = (t: Task) => t.kind === "content";

/** A Team Leader of the writers' desk (0024). */
export const isContentTeamLeader = (u: User) => isTeamLeader(u) && isContentWriter(u);

/** Content Writers or Social Media Marketing: who content tasks go to (0028). */
export const onContentDesk = (u: User) => isContentWriter(u) || isSocialMediaMarketer(u);

/** Either desk's Team Leader follows every project with a content task (0028). */
export const seesEveryContentTask = (u: User) => isTeamLeader(u) && onContentDesk(u);

/**
 * Giving an unassigned content task to a writer: the Content Writers' Team
 * Leader, to someone on the Content Writers or Social Media Marketing team
 * (0028). Mirrors assign_content_task().
 */
export const canAssignContentTask = (u: User, task: Task) =>
  isContentTask(task) && !task.assigneeId && isContentTeamLeader(u);

/**
 * Moving picked pieces of a content task onto a new one. Mirrors
 * split_content_task(): managers, the Project Leader, and the Content
 * Writers' Team Leaders - who may only give the new task to their own team.
 */
export const canSplitContentTask = (u: User, task: Task, project: Project | null) =>
  isContentTask(task) &&
  !!project &&
  (isGlobalManager(u) || isProjectLeader(u, project) || isContentTeamLeader(u));

/**
 * Handing a piece on. Writers write; allotting is for the people who plan the
 * work - global managers, the Project Leader and Team Leaders - who are also
 * the ones who may create the task the piece is for. Mirrors
 * can_allot_content() in 0025.
 */
export function canAllotContent(u: User, project: Project | null): boolean {
  if (!project) return false;
  return isGlobalManager(u) || isProjectLeader(u, project) || isTeamLeader(u);
}

/**
 * Who a piece may be allotted to, to design or to edit into a reel: anyone but
 * the writers' desk. Mirrors may_be_allotted_content() in 0038.
 */
export const canBeAllottedContent = (u: User) => !isContentWriter(u);

/**
 * Saying where a piece has got to: its writer, the global managers, the
 * Project Leader, whoever may review the writer's task, the person it is
 * allotted to, and the author desks on the project. Mirrors
 * set_content_stage() in 0022.
 */
/**
 * Start Writing: only the writer the piece's task is assigned to, and only
 * once. Mirrors start_content_piece() in 0027.
 */
/**
 * The delivery date of a piece: its writer, and the people who plan the work.
 * Mirrors set_content_delivery_date() (0012).
 */
export const canSetContentDelivery = (u: User, entry: ContentEntry, project: Project | null) =>
  entry.createdBy === u.id ||
  isGlobalManager(u) ||
  (!!project && isProjectLeader(u, project)) ||
  isContentTeamLeader(u);

/**
 * Changing a piece's placement from its page: Super Admin, Admin and Managers.
 * The writer sets it in the piece's form. Mirrors set_content_placement() (0039).
 */
export const canSetContentPlacement = (u: User) => isGlobalManager(u);

/**
 * Marking a piece Design Completed by hand: ops only (Super Admin, Admin,
 * Managers). Approving the designer's task still does it for anyone (0037).
 * Mirrors guard_content_design_completed() (0040).
 */
export const canMarkDesignCompleted = (u: User) => isGlobalManager(u);

export function canStartContent(u: User, entry: ContentEntry, task: Task | null) {
  return !!task && task.id === entry.taskId && task.assigneeId === u.id && !isContentStarted(entry);
}

export function canSetContentStage(
  u: User,
  entry: ContentEntry,
  task: Task | null,
  project: Project | null,
  tasks: Task[],
): boolean {
  if (entry.createdBy === u.id || isGlobalManager(u)) return true;
  if (project && isProjectLeader(u, project)) return true;
  if (entry.taskId && task && canReviewTask(u, task, project)) return true;
  // The reel editor too: a Static to Motion piece is done when the reel is.
  if (entry.allottedTo === u.id || entry.motionAllottedTo === u.id) return true;
  return canWriteContent(u) && !!project && canViewProject(u, project, tasks);
}

/* -------------------------------------------------- Comments & Minutes */

/**
 * The collaboration log is open to whoever can open the record it hangs off:
 * the CRM master records are visible to every active member, while projects
 * and tasks keep the rules they already have. `canSeeRecord` is that answer,
 * worked out by the page that holds the record.
 */
export function canCollaborate(
  _entity: CollabEntity,
  canSeeRecord: boolean,
): boolean {
  return canSeeRecord;
}

/** Your own entries, plus an admin's clean-up right. */
export const canEditCollabEntry = (u: User, authorId: string) => authorId === u.id;

export const canDeleteCollabEntry = (u: User, authorId: string) =>
  authorId === u.id || canDeleteCrm(u);

/* ------------------------------------------------------------ navigation */

export interface NavGate {
  projects: boolean;
  threeD: boolean;
  tasks: boolean;
  individualTasks: boolean;
  expenses: boolean;
  templates: boolean;
  workload: boolean;
  vendors: boolean;
  reports: boolean;
  users: boolean;
  calendar: boolean;
  links: boolean;
  recurrence: boolean;
  companies: boolean;
  clients: boolean;
  properties: boolean;
  obcs: boolean;
  contentBank: boolean;
  websites: boolean;
  invoices: boolean;
  inventory: boolean;
  masterData: boolean;
}

export function navGate(u: User): NavGate {
  return {
    projects: true,
    threeD: canViewThreeD(u),
    tasks: true,
    individualTasks: true,
    expenses: true,
    templates: canManageTemplates(u),
    workload: canViewWorkload(u),
    vendors: canManageVendors(u),
    reports: canViewReports(u),
    users: canAddUsers(u),
    calendar: true,
    links: true,
    // Everyone can see what repeats; only managers can change it.
    recurrence: true,
    // The CRM master records (but the contact book) are read by everyone — a designer opening a
    // project wants to know whose property it is — and written by the sales
    // side. The OBC pipeline is narrower: it is a sales screen.
    companies: true,
    clients: canViewClientsModule(u),
    properties: true,
    obcs: canManageCrm(u),
    // Writers need it to write; everyone else reaches their project's content
    // through the task that carries it, but the library itself stays open.
    contentBank: true,
    websites: canViewWebsites(u),
    invoices: canViewInvoices(u),
    // Everyone else sees their own workstation on their Profile.
    inventory: canViewInventory(u),
    // The name lists everything else points at — Super Admin only.
    masterData: isSuperAdmin(u),
  };
}

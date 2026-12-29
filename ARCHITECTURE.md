# Synovative PMS — orientation for agents

Read this before changing anything. It explains what the app is, how it is put
together, and the handful of rules that are easy to break without noticing.

- [`Doc.md`](Doc.md) is the PRD. Code comments cite it as `§7`, `§12.2`, etc.
  When behaviour is disputed, the PRD is the intent and this file is the
  implementation.
- [`README.md`](README.md) is the human setup guide: env vars, migrations,
  first Super Admin.
- [`AGENTS.md`](AGENTS.md) carries the Next.js version warning. Heed it.

---

## 1. What the app is

An in-house project management system for a digital marketing agency serving
real-estate developers in Mumbai. **One web app for every employee** — the
navigation, the pages and the actions on them change with the signed-in user's
role and department. There is no separate admin app.

The working shape of the business:

```
Company → Client → Property → OBC → Project → Task → (time, submission, review)
```

A *Company* is a developer. A *Client* is a person at that company. A
*Property* is a project they are selling. An *OBC* ("order booking
confirmation") is a sales order raised against an accepted Zoho quote. A
manager turns an OBC into one or more *Projects*. Projects hold *Tasks*, tasks
hold time sessions, submissions and reviews. Everything downstream keeps a
foreign key back up the chain, so a running task can always be traced to the
developer who paid for it.

Work raised by hand (no sales chain) leaves `companyId` / `clientId` /
`propertyId` / `obcId` null. Both kinds coexist.

---

## 2. Stack, and what differs from your priors

| Layer | Choice |
| --- | --- |
| Framework | **Next.js 16** (App Router, Turbopack dev) |
| UI | React 19, TypeScript 5 |
| Styling | **Tailwind CSS v4** (`@tailwindcss/postcss`, no `tailwind.config.js`) |
| Data | Supabase — Postgres, Auth, Realtime, `pg_cron` |
| Uploads | Cloudinary (expense bills only) |
| Deploy | Vercel |

Next 16 conventions used here that differ from older App Router code:

- **`proxy.ts` at the repo root, not `middleware.ts`.** It exports
  `proxy(request)` and `config`. Same job: refresh the Supabase session cookie
  and redirect signed-out visitors to `/login`.
- **Typed route helpers as globals** — `LayoutProps<"/">` in
  [`app/layout.tsx`](app/layout.tsx),
  `RouteContext<"/api/admin/users/[id]">` in the dynamic API route. Do not
  hand-write `{ params: Promise<{ id: string }> }`.
- **Icons come from file conventions.** [`app/icon.png`](app/icon.png) is the
  favicon and [`app/apple-icon.png`](app/apple-icon.png) the touch icon. There
  is deliberately **no `app/favicon.ico`** — it would win over `icon.png` in
  the browser's ordering.
- Tailwind v4 has no config file. Design tokens are `@theme` custom properties
  in [`app/globals.css`](app/globals.css).

Before writing Next-specific code, read the relevant guide in
`node_modules/next/dist/docs/`. This is not optional — see `AGENTS.md`.

---

## 3. Where things live

```
app/
  layout.tsx            <html>, fonts, theme init script, metadata
  page.tsx              "/" — redirects to /dashboard or /login
  login/page.tsx        sign-in
  (app)/
    layout.tsx          auth gate → <AppShell>
    loading.tsx         route-level loading state
    <module>/page.tsx   one page per module (see §4 of README)
  api/
    admin/users/        add / edit / delete users (service role, self-checked)
    uploads/sign/       Cloudinary signature — secret stays server-side
    drive/property-folders/  creates a property's Drive tree
    zoho/quotes/        reads one quote for the OBC form
    zoho/invoices/      Zoho Books invoices: sync, fetch / refetch, PDF
components/
  layout/               app shell, scope gate, toaster, setup notice, first-sign-in
  ui/                   design system: primitives, selects, modal, popover,
                        date-picker, rich-text, recurrence-picker, paged, loader,
                        icons
  task/                 task list, detail, form, dialogs, timer controls
  project/project-form.tsx
  expense/, content/, collab/, three-d/
lib/
  types.ts              the whole domain model — start here
  store.tsx             client state + every mutation (the big one, ~2k lines)
  data/db.ts            Supabase rows ⇄ app shapes, scoped loaders
  permissions.ts        §4.2 matrix as functions (UI only)
  master-data.ts        departments, services, statuses, colour/label maps
  calendar.ts           working-day maths (§5.4)
  recurrence.ts         repeat rules
  analytics.ts          project stats, workload, reports
  time.ts               timer maths and formatting
  supabase/             browser / server / service-role clients, route auth
  google/, zoho/, uploads.ts, theme.ts
supabase/migrations/    numbered, run in order — the real schema and security
supabase/archive/       earlier step-by-step migrations the baseline replaces (3 chains)
scripts/create-admin.mjs
scripts/backfill-estimates.mjs  one-off: default estimates for existing tasks (0031)
proxy.ts                session refresh + routing (Next 16 "middleware")
```

Rule of thumb: **business rules live in `lib/` and in SQL; pages compose.**
A page that starts growing rules is a smell — put them in `lib/permissions.ts`
(for what the UI shows) and in a migration (for what is actually allowed).

---

## 4. Domain model

[`lib/types.ts`](lib/types.ts) is the single source of truth for shapes and is
worth reading in full before any non-trivial change. Highlights:

**People.** `User` has a `role` (`super_admin`, `admin`, `manager`, `hr_admin`,
`team_leader`, `team_member`) *and* a list of `departments`. Both matter — see
§5. "Project Leader" is **not** a role; it is a per-project field (`leaderId`).

**Project.** Name, colour, client name, services, window (`startDate` →
`deadline`), status, priority, optional `leaderId`, `memberIds`, optional
`recurrence` / `series`, and the nullable CRM chain.

**Task.** Belongs to a project, or `projectId: null` for an *individual task*
(§10). Carries its own history inline: `sessions` (timer), `submissions`,
`reviews`, `remarks`. Statuses: `Not Started → In Progress → Submitted →`
`{ Approved | Changes Required | Rejected | Waiting for Client Response }`.

**Templates.** `ProjectTemplate` holds `TaskTemplateItem[]`, whose dates are
*offsets in working days* (`startOffsetDays`, `durationDays`) rather than real
dates — they resolve against whatever project window they are applied to.

**CRM.** `Company`, `Client`, `Property` (with `PropertyConfig[]` unit mix and
Drive folders), `Obc` — which carries both `ObcItem[]` (the Zoho estimate,
reference) and `ObcService[]` (the delivery list, and the unit of allotment).
See §7.

**Content Bank.** `ContentEntry` — one written piece (on-pic copy, caption,
body/brief, reference links), filed against a project and usually a task, with
a `billingType` (`Count` | `Extra`) and an `allottedTo` person.

**Collaboration.** `Comment` and `MeetingMinutes` hang off any `CollabEntity`
(`company | client | property | obc | project | task`) via
[`components/collab/collab-panel.tsx`](components/collab/collab-panel.tsx).

`Database` at the bottom of the file is "everything the signed-in user may
see", and is exactly what the store holds.

---

## 5. Permissions — three layers, and which one is real

This is the part most likely to be got wrong.

| Layer | Where | Status |
| --- | --- | --- |
| Row Level Security | `supabase/migrations/*.sql` | **The real boundary.** Every browser read and write runs as the signed-in user. |
| `SECURITY DEFINER` functions | same | Workflow steps re-check their own rule (timer, submit, review, expense verdict). |
| `lib/permissions.ts` | client | **Convenience only.** Decides what to render and enable. Never a security control. |

**Any change to who may do what has to be made in both places.** Changing only
`lib/permissions.ts` produces a button that fails with a Postgres `42501`; the
store turns that into "You don't have permission to do that." Changing only
SQL leaves the UI hiding something the user is now allowed to do.

### Rights that come from the *department*, not the role

Five of these, all modelled the same way — a `u.departments.includes(...)`
helper on the client and an `is_*()` SQL function on the server:

| Department | Right | Client | SQL |
| --- | --- | --- | --- |
| Accounts & Finance | verify expenses | `isFinance` | `is_finance()` |
| Business Development Executives | keep CRM records, raise OBCs | `isBusinessExec` | `is_business_exec()` |
| Content Writers / Copywriters / Brand Strategists | write Content Bank | `isContentWriter` | `is_content_writer()` |
| Social Media Marketing | write Content Bank | `isSocialMediaMarketer` | `is_smm()` |
| 3D Artists | the 3D module ([Archi-3d.md](Archi-3d.md)) | `isThreeDArtist` | `is_3d_artist()` |
| Accounts & Finance | fetch Zoho Books invoices (with Super Admin); tie them to projects (with Super Admin and Admin) | `canManageInvoices` / `canLinkInvoices` | `can_manage_invoices()` / `can_link_invoices()` |

The last two are combined into `canWriteContent()` / `can_write_content()`.
No role overrides a department right — a Super Admin who is not in Accounts &
Finance still cannot verify an expense.

### Visibility rules worth knowing

- `canViewProject` / `can_see_project`: global managers see everything; a
  Project Leader sees theirs; **anyone holding ≥ 1 task in a project sees all
  of that project's tasks**; a Team Leader additionally sees every project
  their department has work in, or that lists them in `memberIds` (`0017`).
  For anyone else, being listed in `memberIds` grants nothing on its own.
- `assignedTaskScope`: the `/tasks` page lists only *your* tasks for everyone
  except global managers. Wider access still exists where the work needs it
  (the project page, the review queue).
- `canReviewTask` ≠ `isMyReviewQueue`. A Super Admin *may* review anything;
  their queue is only what they allotted plus projects they lead.
- The Content Writers' Team Leader reviews every content task but their own, and
  has them all in their review queue (`0033`).
- Content Bank reads follow the project **plus** the allottee — someone can be
  handed a piece before they have any task on that project.
- Account seniority (`outranksAccount`): HR Admin cannot edit an Admin or
  Super Admin; Admin cannot edit a Super Admin. Enforced again in
  [`app/api/admin/users/[id]/route.ts`](app/api/admin/users/[id]/route.ts).

`navGate(user)` at the bottom of `permissions.ts` decides the sidebar.

---

## 6. The data layer

### `lib/store.tsx`

A hand-rolled store on `useSyncExternalStore` — no Redux, no React Query. It is
the only place that writes to Supabase from the browser.

**Reads are scoped, and scopes fail independently.** `loadScopes` settles each
scope on its own and returns `{ data, failures }` rather than throwing. This
matters: a refresh asks for every scope in use at once, so when it was a
plain `Promise.all` one unreadable table (a migration not yet run) emptied
Companies, Clients, Properties, OBCs, Expenses, Vendors and Templates along
with it — indistinguishable from data loss. A broken scope now keeps whatever
it had, the rest still loads, and the toast names the scope and says a
migration is probably pending. Repeat failures are reported once.

`Scope` in [`lib/data/db.ts`](lib/data/db.ts) groups
tables that change together: `master`, `users`, `projects`, `tasks`,
`expenses`, `vendors`, `templates`, `calendar`, `notifications`, `links`,
`crm`, `content`, `collab`, `websites`, `invoices`, `inventory`. A save
refetches only the scopes it touched.

**A scope is downloaded when a screen first reads it, because egress is
billed.** Signing in loads `CORE_SCOPES` only (`master, users, projects, tasks,
calendar`). Every other slice of `db` is a getter (`SLICE_SCOPE`,
`readOnDemand`): reading `db.vendors`, or calling `vendorById` and the like,
asks for its scope, and no scope nobody has read is ever refreshed. A new slice
outside the core scopes must be added to `SLICE_SCOPE`. Three rules follow:

- A slice reads as **empty until it arrives**. A module page sits inside
  [`ScopeGate`](components/layout/scope-gate.tsx), which shows the loader until
  its scopes are in. A form whose initial state comes from such a slice, or a
  check that reads one before saving, must wait for `scopesReady([...])` too
  (`TaskFormModal`, `ProjectFormModal`, `SubmitDialog`) — otherwise it saves
  what it saw before the data came.
- Do not read a slice before you need it, and do not spread `db` in a
  component: either one downloads the scope for everyone who opens the screen.
- Comments and minutes are read per record, while it is on screen:
  `watchCollab([id])` in an effect, then `db.collabRecords` says which ones
  `db.comments` and `db.minutes` hold.

**Writes are optimistic and ordered.** Every mutation calls:

```ts
commit(scopes, optimisticDbUpdate, async (client) => { /* supabase calls */ })
```

which applies the change to the screen immediately, queues the write behind
every earlier write (`chain`), and on failure shows a toast and reloads the
affected scopes — which undoes the optimistic change. A `writeEpoch` counter
stops an in-flight refetch from overwriting a newer optimistic state.
**Never write to Supabase outside `commit`**, or the screen and the database
drift apart.

**Refreshes.** After your own saves; when a Realtime notification arrives
(meaning someone else changed work you can see), for the scopes that kind of
notification touches (`NOTIFICATION_SCOPES`); and on tab focus — tasks after a
minute away, everything in use after fifteen. Realtime is subscribed **for the current
user's notifications only** — a free-tier budget decision (§19).

**The tasks scope is synced by version (`0031`), because egress is billed.**
A refresh first asks `task_versions()` for a fingerprint per task, then
downloads only tasks that are new, whose fingerprint changed, or whose object
on screen is not the one last synced — an optimistic edit, which is how a
failed write still gets put back. Unchanged tasks keep their objects. Keep
optimistic updates immutable (replace the task object, never mutate it), or
the sync cannot see the edit. Any new child table of `tasks` must be added to
`task_versions()` as well as to `fetchTaskRows`, or changes to it go unseen.

**Errors.** `friendlyError()` maps Postgres codes to sentences people can act
on (`42501` → permission, `23503` → still in use, `one_running_timer_per_user`
→ pause the other timer first). Add to it rather than surfacing raw messages.

### `lib/data/db.ts`

The snake_case ⇄ camelCase bridge, plus:

- `loadScopes()` and the per-scope loaders.
- `fetchAll()` pages through PostgREST's 1000-row cap; its `order` columns must
  be collectively unique or rows repeat across pages.
- `*_COLUMNS` maps + `patchColumns()` — used so a partial update only sends the
  columns that actually changed.
- Row writers (`projectRow`, `taskRow`, `obcItemRow`, `seriesColumns`, …).

The store holds the newest 50 notifications, for the bell, and a count of the
unread ones. The inbox reads its own pages from the database
(`notificationPage`).

---

## 7. Workflows with real rules

**Timer (§11).** One running timer per user, enforced by a partial unique
index rather than a read-then-write. Starting a second offers to close the
first. The pause dialog implements both PRD options — *Done for the day* and
*Working on a different project*, which stops here and starts there in one
step. A `pg_cron` job stops everything at 23:59 IST and notifies the assignee;
the task stays In Progress.

**Submit → review (§12).** `submit_task()` closes the open session and sets
`Submitted`. `review_task()` applies one of four decisions. **Rejection
reassigns**: status resets to `Not Started`, the due date may move, and every
earlier submission, review and time log is kept. `Waiting for Client Response`
parks the task until the reviewer settles it.

**Project completion (`0022`).** `follow_task_completion()` on `tasks` moves an
Active project to Completed once every task in it is approved (the last open one
approved, deleted or moved away), and a Completed one back to Active when an
open task comes into it (added, moved in, taken off Approved). Only those events
move it, so a status picked by hand stays until the next. On Hold, Cancelled,
Archived, blueprints and projects with no tasks are left alone. Because the
status can move while a form is open, `ProjectFormModal` sends it only when it
was changed there. `commit()` mirrors the rule for every task write through
`followTaskCompletion` (`lib/completion.ts`) and reloads `projects` with it.

**Cancelling a project (`0023`)** asks for `projects.cancel_reason`, shown on the
project page; leaving Cancelled clears it.

**Expenses (§8).** Only the Project Leader files one; anyone in Accounts &
Finance verifies it. Bills upload straight from the browser to Cloudinary using
a signature from `/api/uploads/sign`.

**Working calendar (§5.4).** `lib/calendar.ts` + the `holidays` /
`working_overrides` tables. Past dates, Sundays and holidays are **disabled and
labelled in the picker**, not merely rejected on submit. HR overrides re-open
specific days. Task dates are also bounded by the project window (§9.1). Use
`addWorkingDays` / `nextWorkingDay` / `snapToWorkingDay`, never raw date maths.

**Recurrence.** A repeating project or individual task is a **blueprint**
(`0009`): the plan each occurrence is copied from. It is set up on the
Recurrence page only (the project and task forms offer *Repeat* only when opened
with `recurring`), and anything carrying a `RecurrenceSeries` is a blueprint —
copies never carry one. The store splits blueprints out of `db` and hands them
out as `blueprints`, so no other page lists them; `projectById` / `taskById`
still find them by id. In SQL, `is_blueprint_project()` keeps them quiet: no
assignment or overdue notifications, no timers, no content slots.

A `pg_cron` job at 00:05 IST creates **every** occurrence, the first included,
as a real project (tasks, content tasks with their slots, members, services,
company / client / property) or task, named by `occurrence_name()` —
"<Property> | <Name> | November 2026", or "<Name> | November 2026" without a
property, any `[Month]` / `[Year]` in the name taken out (`0032`; copies made
before keep their old names). Mirrors `occurrenceTitle` in `lib/recurrence.ts`. Each
copy carries a `SeriesLink` back to its blueprint. Saving a blueprint calls
`run_due_recurrences()`, so one whose first date is today appears at once.
Pausing skips the dates it covers rather than banking them. Deleting a blueprint
ends the series and keeps everything it created. Only Super Admin / Admin /
Manager may set a rule (`canSetRecurrence`).

**Dependencies and step-by-step projects (`0014`, `0021`).** A standard project
task can wait on others in its project: it starts the day the last of them is
approved and is due `durationDays` working days later. Until then its dates are
a projection from the latest due date among those still open, maintained by
triggers down the whole chain, and it cannot be timed or submitted. The store
derives `waitingOnTaskIds` (`markWaiting`) from the statuses on screen, which is what
the timer, the Waiting badge and `isOverdue` read. An SBS project is the same
mechanism laid out by the project form: its standard tasks wait on each other
in the order listed (content tasks stay outside), and a new task added later
defaults to waiting on the last one. Dependent dates may run past the project
deadline; that is flagged, not clamped. A task can also wait on files to receive from the client (`0016`, `0018`): it
starts the day the last file it waits on is ticked Received. Until then its dates are projected as if
the files came in today, and a nightly job moves them forward while they are still missing. Only a
file not yet received can be picked, and a file ticked Received stays received (`0020`).

**3D projects ([Archi-3d.md](Archi-3d.md)).** A project marked `is3d` files its
tasks in numbered groups and sub-groups: T1, then sub-groups T1.1, T1.2, then tasks
T1.1.1, T1.1.2 (`0033`). A task stays an ordinary task, so its timer, review and
dependencies are unchanged; only the groups are new, and the progress of both
levels is worked out from the tasks under them. Numbers come from counters in the database
and are never reused. A task can wait on several (`task_dependencies`, `0021`) and
starts the day the last is approved. In a step-by-step 3D project the chain follows
number order rather than creation order: triggers re-point the next task when one
is added to an earlier group, and close the gap when one is deleted. The module
shows only to the 3D Artists department, global managers and Business Development.

**Templates → project (§13).** Applying a template on the create-project form
pre-fills the project *and* seeds an editable list of task rows. Rows follow
the project window as the start date moves, until someone sets a date by hand
(`datesPinned`), which stops that row tracking. The project and all its tasks
are written in **one** call — `createProjectWithTasks` — not a project plus N
task inserts.

**OBC → work, service by service.** An OBC carries **two lists**, and confusing
them is the easiest mistake to make here:

- `obc_items` — **the estimate**, pulled from Zoho. What the client bought, in
  the client's units. Reference only; work is never raised from it.
- `obc_services` — **the delivery list**, written by hand by a Business
  Development Executive. Three sold lines routinely become ten or twelve
  services here, which is exactly why the two are separate.

The flow: the BDE raises the OBC, fetches the estimate (`/api/zoho/quotes`,
which reads Zoho CRM's `Quotes` module), writes the delivery list — "Copy from
the estimate" seeds it — and submits. Then a manager picks services in the
drawer and raises work: `convertObc()` creates a project with its opening
tasks, or `allotObcServices()` points them at an individual task just created
through the ordinary task form. `obc_services.project_id` / `.task_id` record
where each service went — one or the other, never both, enforced by a check
constraint — so the list can report "4 projects · 1 task, 5 of 5 services".

One OBC can spawn several projects; `obc.projectId` names only the first. The
OBC reads as Converted only once no service is still waiting: raising work sets
that explicitly, and losing an allotment (a project deleted, blanking its
services by foreign key) downgrades it through a trigger, because whoever
deleted it need not be a manager. On screen the status enum is relabelled: `Draft` stays Draft, `Submitted` reads **"Unallotted"**, `Converted`
reads **"Allotted"** — see `OBC_STATUS_LABEL` in `lib/master-data.ts`. The
stored enum is unchanged; do not rename it without a migration, because
triggers and existing rows depend on the words.

**Content tasks.** A task has a `kind`: `standard` is one piece of work with
one submit/review cycle; `content` is a *batch* — "five reels" is one task
carrying five Content Bank pieces. `tasks.content_count` is the target, a
floor rather than a ceiling: the writer may add more and the denominator
follows whichever is larger (`contentProgress` in `lib/types.ts`). Since `0026`
the target pieces exist from the moment the task does: a trigger on `tasks`
lays out *slots* (`content_bank.slot` 1..N, titled "<task> Count n") owned by
the task's assignee, adds or trims empty slots when the count changes, moves
empty ones to a new assignee, and refuses a direct delete of a slot. The writer
fills slots in; anything added beyond them is an *extra* (`slot` null, billed
Extra by default) and the count reads "3/5 + 2", where 3 is the slots the
writer has given a status — a status, not merely text, is what marks a piece
done. Empty slots are hidden from the
Content Bank and project lists (`isContentEmpty`). Pieces are
**not** reviewed one by one: since `0024` the writer reports where each piece
has got to through its stage (shown as "Status" — Ready To Design, Design
Completed, Scheduled, Cancelled, Carry Forwarded, via `set_content_stage`), and
the content task is submitted and reviewed as a whole like any other task.
The per-piece verdict (`content_bank.status`, `content_reviews`) was dropped
in `0028`. Since `0013` every piece has a *Content for month*
(`for_month`); Scheduled carries `scheduled_on` and Carry Forwarded a later
`carry_month`, both set through `set_content_stage`. A content task is submitted
to the **Content Bank** only, with a link to each piece, and not before every
slot has a stage (extras exempt).

**Default estimates (`0031`).** A standard task's estimate follows its *piece
of content* (POC) — the Content Bank piece allotted to it, as design or reel —
until a person sets one: 1 hour with no piece, otherwise by the piece's CB type
(Static Design, Site Branding, Festival Static 20 min; Reel Editing 90 min;
Static to Motion, Festival STM and anything else 45 min). Content tasks have no
default. The table is `CB_TYPE_ESTIMATES` in [`lib/estimates.ts`](lib/estimates.ts)
and `cb_type_estimate_minutes()` in SQL — change both. The database is the
source of truth: a new task not marked `estimate_is_manual` takes the default,
allotting, moving, re-typing or deleting a piece re-works it, and an estimate
changed to anything but the default becomes manual. The forms pre-fill the
default; the task form shows it and offers *Use default*. A new task holds no
piece yet, so it starts at 1 hour, and the allot dialog's new task at the
piece's default. Estimates keep two decimals: 20 minutes is stored as 0.33 and
shown as 20 minutes.

**Content Bank.** Written by Content Writers and Social Media Marketing,
against a project they hold a task on. The library page groups entries under
their project. Writers do **not** allot: since `0025` allotting is for global
managers, the project's Leader and Team Leaders (`canAllotContent` /
`can_allot_content`, the same people who may create tasks there), and a guard
trigger stops a writer setting `allotted_to` through their own update policy.
Every allotment names one of the allottee's tasks on that project
(`content_bank.allotted_task_id`) — picked from theirs (pre-selected when there
is exactly one), or created in the same step by `AllotDialog`. Someone with no
task on the project must be given one. The piece then shows on that task; the
allottee gets a notification and can read the piece. `task_id` is still the
*writer's* task.

---

## 8. The database

`supabase/migrations/` starts with a **baseline** (`0001`–`0008`): the whole
schema as it stands, grouped by kind rather than by history. It has been
rebuilt three times, each time from the final state of the chain before it and checked
object by object (tables, columns, constraints, indexes, functions, triggers,
policies, grants, views, jobs, seed data) to build an identical database:

| Archive | What it is |
| --- | --- |
| `supabase/archive/1-original/` | The original 28-step chain, `0001_schema` … `0028_drop_content_review_legacy` |
| `supabase/archive/2-first-baseline/` | The first baseline (`0001`–`0008`, made from the chain above) and the changes run on top of it, `0009_recurring_blueprints` … `0029_series_title_month` |
| `supabase/archive/3-second-baseline/` | The second baseline (`0001`–`0008`, made from the chain above) and the changes run on top of it, `0009_crm_phone_privacy` … `0049_occurrence_now` |

From here the folder is **append-only**: never edit a shipped file — add
`0009_…` and onwards, and run it on every database. Two practical reasons:
deployed databases have already run the old file, and Postgres cannot use a new
enum value in the same transaction that adds it, so an `alter type … add value`
needs a file of its own before anything uses the value.

Since the current baseline:

| File | What it changes |
| --- | --- |
| `0009_invoices.sql` | Invoices module: `invoices`, a read-only copy of Zoho Books invoices — summary columns plus the whole invoice as Books returned it (`details`, read by `readInvoice()` in `lib/invoices.ts`) — and the one project each bills for (`project_id`). Written only by the `/api/zoho/invoices` routes, as the caller. `can_view_invoices()` (Super Admin, Admin, Accounts & Finance, BDEs), `can_manage_invoices()` (Super Admin, Accounts & Finance: sync, fetch, refetch, link, delete). `invoice_projects()` names every non-blueprint project for them, since `projects_read` shows Finance and BDEs few. Mirrors `canViewInvoices` / `canManageInvoices` |
| `0012_invoice_links.sql` | `invoice_links` replaces `invoices.project_id` (carried across, then dropped): an invoice bills for any number of projects and individual tasks, and each can be on many invoices — one row per pair, exactly one of `project_id` / `task_id`, unique per invoice. `guard_invoice_link_task` refuses a project's task (link the project). `invoice_tasks()` names every non-blueprint individual task for the invoice screens. Read by `can_view_invoices()`, written by `can_manage_invoices()`. Mirrors `setInvoiceLinks` / `useInvoiceLinkOptions` |
| `0013_invoice_customer_names.sql` | `invoices.customer_company` (Books' Company Name, read from the customer's contact record at fetch — needs `ZohoBooks.contacts.READ`; without it the import skips it and keeps what the row had) and `contact_person` (the Primary Contact from the invoice's `contact_persons_details`, backfilled here from `details`). `customer_name` stays the Display Name. Mirrors `customerCompany` in lib/zoho/books.ts and `customerSubline` in lib/invoices.ts |
| `0014_customer_contacts.sql` | `customer_contacts`: each Books customer's contact persons (name = Books' Last Name, designation, phones = Work Phone and Mobile comma separated), keyed by `invoices.zoho_customer_id` (new, backfilled from `details`) and shared by all that customer's invoices. `zoho` rows are upserted by the import route from the customer record (`customerRecord`, contacts scope) or the invoice's own list; `pms` rows are added by Accounts and never touched by a fetch. `invoice_calls.contact_id` / `phone`: who was called and on which number. Read `can_view_invoices()`, written `can_manage_invoices()`. Mirrors `CustomerContact`, `saveCustomerContact`, `contactPersonRows` / `splitPhones` |
| `0015_project_start.sql` | Start project: a task could wait on its project being started (`projects.started_on`, `tasks.waits_on_project_start`, `start_project()`). Taken out again by `0017` |
| `0016_project_files.sql` | Files to receive: `file_groups` (named sets of files a project needs from the client) and `file_items` (each ticked `received`, with `received_on` / `received_by` stamped by `stamp_file_item`). A group's `received_on` is the database's (`stamp_file_group`): set once it has files and all are in, on the day the last came in; any change to its files re-works it out (`touch_file_group`). `tasks.file_group_ids`: a standard task can wait on groups of its own project (`guard_task_file_groups`), projected from the project's start date or today until each is received; `follow_file_group` releases it that working day and tells the assignee, and re-projects it if a file is unticked. `task_is_waiting`, `guard_waiting_task`, `schedule_dependent_task`, `follow_task_dependency` and `follow_task_dependency_link` now ask about files too, the follow functions through the volatile `task_waiting_now`. A deleted group leaves its tasks (`drop_file_group_links`). Written by `can_manage_task_groups`, read by anyone who sees the project; loaded with the tasks scope. Mirrors `lib/files.ts`, `canManageProjectFiles`, `markWaiting` / `pendingFrom` and `FilesDrawer` |
| `0017_drop_project_start.sql` | Removes Start project (`0015`): its columns, `start_project()`, `can_start_project()` and their triggers. `task_is_waiting`, `task_waiting_now`, `schedule_dependent_task` and `guard_waiting_task` are `0016` without the project start. Tasks that waited on it keep their projected dates |
| `0018_file_item_dependencies.sql` | A task waits on single files, not whole groups: `tasks.file_item_ids` replaces `tasks.file_group_ids` (each task's groups carried over as all their files, triggers off, so nothing moves). `guard_task_file_items` (own project, each once); `follow_file_item` releases a task waiting on that file and nothing else the working day the file is ticked in, tells the assignee, and re-projects on untick; `drop_file_item_links` on a file's delete. A group's `received_on` is now only for show. Deleting goes through `delete_file_item` / `delete_file_group` (`can_manage_task_groups`): every non-approved task left waiting on nothing must be given a start and due date (`p_dates`, keyed by task id), set before the delete in the same transaction; `release_file_dependants` does that and is not callable directly. Also `set_project_description` / `can_edit_project_description`: the 3D Artists' Team Leader may edit a 3D project's description. Mirrors `lib/files.ts`, `markWaiting`, `canEditProjectDescription`, `FilesDrawer` (Received and delete dialogs) |
| `0019_invoice_cheque_ready.sql` | Payment follow-ups: the outcome "Cheque ready" (`invoice_calls_outcome_check` re-made with it) and `invoice_calls.cheque_collect_on`, the day the cheque is to be collected — required for that outcome (`invoice_calls_cheque_collect_check`). The browser names the column only when it is set, so other outcomes still save on a database that has not run this yet. Mirrors `INVOICE_CALL_OUTCOMES` / `CHEQUE_READY` / `InvoiceCall.chequeCollectOn` and the Log a call form |
| `0020_file_waits.sql` | Waiting on files, three rules. (1) A projection keeps up: `reproject_file_waits()` re-projects every open task still waiting on a file not yet in whose start has gone by, from today, at 00:01 IST and once on running; the chain follows as usual. It raises the transaction-local `pms.quiet_change_log` flag, which `tasks_log_change` (re-made with a `when`) skips, so no change log entry is written. (2) `guard_task_file_items`: a task may keep a file that came in while it waited, but may not newly name a received one. (3) `file_items_guard_received`: a file ticked Received cannot be ticked back out, except by a session with no user (the SQL editor), as `0041`. Mirrors `updateFileItem`, `fileChoices` in `TaskFormModal` and the Received button and dialog in `FilesDrawer` |
| `0021_drop_planning_status.sql` | `project_status` loses "Planning": every project that had it becomes Active, the column defaults to Active, and `make_project_occurrence` starts a copy of a Completed, Cancelled or Archived project as Active. The type is re-made, so no row trigger fires and nothing is written to the change log. Deploy the app first: an older one still sends "Planning", which is then refused. Mirrors `ProjectStatus` / `PROJECT_STATUSES` |
| `0022_project_completion.sql` | `follow_task_completion()` / `tasks_project_completion`: a project becomes Completed when every task in it is approved and Active again when an open task comes into it (§7). Locks the project row first, so two last approvals at once cannot miss each other. Completes the projects already finished when it runs. Mirrors `followTaskCompletion` in `lib/completion.ts` |
| `0023_project_cancel_reason.sql` | `projects.cancel_reason`, required to move a project to Cancelled and cleared on leaving it (`guard_cancel_reason`); projects cancelled before need none, and a session with no user is not asked. Deploy the app first. Mirrors `Project.cancelReason` and `ProjectFormModal` |
| `0024_admin_invoice_links.sql` | `can_link_invoices()` (`can_manage_invoices()` and Admin) writes `invoice_links`, so an Admin ties invoices to projects and individual tasks. Syncing, fetching, deleting and follow-ups stay with `can_manage_invoices()`. Mirrors `canLinkInvoices` |
| `0025_website_builds.sql` | `websites.built_with` takes any name of 1–60 characters, not just WordPress / Plain code / Other (`websites_built_with_check` re-made). The form offers WordPress, Next.js and Plain code, then every technology already on a site, and "Add a technology…" to type a new one; a typed name matching a listed one in all but case takes the listed spelling. Mirrors `WEBSITE_BUILDS` / `websiteBuildOptions` in lib/types.ts. Hosting plan got the same pick-or-add list until `0032` fixed it |
| `0026_website_providers.sql` | `websites.domain_provider` / `hosting_provider`: where a client-held domain or hosting is (GoDaddy, Hostinger, …), asked by the form when Synovative does not hold it and cleared when it does. Picked from `WEBSITE_PROVIDERS` plus any typed before (`websiteProviderOptions`). The login ID and password asked beside it are an ordinary `website_credentials` row labelled `CLIENT_DOMAIN_LOGIN` / `CLIENT_HOSTING_LOGIN`, so the password stays unselectable and only `can_see_website_passwords()` writes it: the form asks for logins only when `canSeeWebsitePasswords`. The browser names the new columns only when they carry something (insert) or change (edit), so the app runs before this does |
| `0027_website_statuses.sql` | `websites.status` gains Under development and Waiting for client response (`websites_status_check` re-made). Every status but Off-boarded is still looked after: `notify_website_renewals()` now skips only Off-boarded sites (was: chased only Active), and `websites_renewal_idx` covers the same rows. Run before anyone picks a new status. Mirrors `WebsiteStatus` / `WEBSITE_STATUSES`; the Websites list shows every status but Off-boarded by default |
| `0028_content_design_already_approved.sql` | Approval moving a piece to Design Completed (0037) now holds from the content side too. `content_design_approved(type, task, reel task)` is the rule in one place (static task approved, and the reel task for Static to Motion / Festival STM); `complete_content_design()` asks it, unchanged in effect. `settle_content_design()` / `content_bank_settle_design`: a piece that becomes Ready To Design, or whose allotment or type changes while it is, goes straight on to Design Completed when its design is already approved, under the `pms.design_by_approval` flag (0040), so the writer need not be ops. The trigger must sort after `content_bank_log_change` so the move folds into the writer's change log entry. Pieces already stuck are moved on (logged as System). Taking the approval back still reopens (0045). Mirrors `isDesignApproved` / `settleDesign` in lib/types.ts and the status confirmation in `ContentStageControl` |
| `0029_website_enquiry_sheet.sql` | `websites.enquiry_sheet_url`: the Google Sheet a site's enquiry forms deliver to, asked by the website form (optional; only a `docs.google.com/spreadsheets/d/…` link, `isGoogleSheetUrl`) and linked from the drawer. Readable by whoever sees the site; the database checks only for blank or an https address. The browser names the column only when it carries something (insert) or changes (edit), so the app runs before this does. Mirrors `Website.enquirySheetUrl` |
| `0030_website_env_files.sql` | A website's environment file (.env / .env.local), encrypted with **Supabase Vault**. `website_env_files` lists each uploaded version (name in the project, size, variable count, note, uploader); the contents are a `vault.secrets` row (`secret_id`, not granted). Uploads go through `save_website_env_file()` (a new version each time, the five newest kept per site), reads through `reveal_website_env_file(id, 'view' \| 'download')`, logged in `website_env_reveals` (read by Super Admin / Admin). A version deleted by hand, pruned, or with its site takes its secret with it (`drop_website_env_secret`). All `can_see_website_passwords()`. Ends by storing, decrypting and deleting a test secret, so a project without Vault fails the migration rather than the first upload. Without it the loader reads no files (`loadEnvFileRows`) and an upload names the migration. Mirrors `WebsiteEnvFile`, lib/env-files.ts and `EnvFiles` on the Websites page; downloads are named `<site-slug>.env.local` because browsers strip a leading dot |
| `0031_task_default_estimates.sql` | Default estimates (§7). `tasks.estimate_is_manual`; `apply_task_estimate` / `tasks_default_estimate` give a new standard task the default unless marked manual, and mark an estimate changed on the row as manual unless changed to the default; `follow_piece_estimates` / `content_bank_follow_estimates` re-work the default of each non-manual task a piece is allotted to, moved from, re-typed on or deleted from, under the transaction-local `pms.auto_estimate` flag. The rule is `cb_type_estimate_minutes` / `default_estimate_hours`; `task_poc_type` finds the piece. `make_project_occurrence` / `make_task_occurrence` re-made to copy the mark. `backfill_task_estimates(dry_run, include_approved)`, service role only, applies the rule to existing tasks in one transaction (`npm run backfill-estimates`). Run before deploying the app. Mirrors `lib/estimates.ts`, `TaskFormModal`, `AllotDialog` |
| `0032_website_hosting_plans.sql` | Hosting plan is a fixed list (`WEBSITE_HOSTING_PLANS`): Synovative's four accounts or Client owns (`CLIENT_OWNS_HOSTING`). Data only: puts the names typed before on the list, turning `synovative_hosting` off for Client owns; a name it does not know is left, and the form shows it until a listed one is picked. No check constraint. In `WebsiteFormModal` the plan and the "The hosting" tick move each other; Domain from / Hosting from are required while the client holds that one, and the hosting login ID and password for Client owns, from those who `canSeeWebsitePasswords` (a saved login's password counts as given). Form rules only. Runs before or after the app |
| `0033_content_lead_reviews_content_tasks.sql` | The Content Writers' Team Leader approves or rejects every content task (`can_review_task`), except one assigned to them, and `submit_task` tells them when one is submitted. Mirrors `canReviewTask` / `isMyReviewQueue` |
| `0010_invoice_follow_up_notification.sql` | `notification_type` gains `invoice_follow_up` (own file: run before 0011) |
| `0011_invoice_follow_ups.sql` | Payment follow-ups: `invoice_calls` (each call: date, who picked up, outcome from a fixed list, notes, any promised date and amount) and `invoices.next_call_on` / `_note` / `_by`, at most one next call per invoice. Logging a call sets or clears the next one in the same commit (`logInvoiceCalls`, which logs one call on each of several invoices of a company at once); the Zoho upsert never names these columns, so a refetch keeps them. Written by `can_manage_invoices()`; a call is deleted by whoever logged it or a Super Admin. `notify_invoice_follow_ups()` at 09:30 IST sends each caller one notification of their calls due and missed, leaving out settled invoices (no balance, paid, void). Mirrors `canLogInvoiceCalls` / `canDeleteInvoiceCall` and `isSettled` in components/invoice/follow-ups.tsx |

Folded into the current baseline (the files are in `supabase/archive/3-second-baseline/`):

| File | What it changes |
| --- | --- |
| `0009_crm_phone_privacy.sql` | `companies.phone`, `clients.mobile` and `clients.whatsapp` are left out of the column-level `select` grant; `crm_phone_numbers()` returns them to global managers only. Any new column on `companies` / `clients` must be added to that grant (and to `COMPANY_READ_COLUMNS` / `CLIENT_READ_COLUMNS` in `lib/data/db.ts`) or nobody can read it. Mirrors `canSeeCrmPhones` |
| `0010_inventory_notification.sql` | `notification_type` gains `inventory_assigned` (own file: run before 0011) |
| `0011_system_inventory.sql` | System Inventory ([Archi-inventory.md](Archi-inventory.md)): `workstations`, `inventory_items`, `inventory_events` (trigger-written history), `inventory_counters` (asset ID numbers, unreadable). Guards keep each item in one place and its status in step; moves go through `inventory_install` / `_place` / `_remove` / `_assign_workstation`. `can_manage_inventory()` (Super Admin, Admin), `can_view_inventory()` (global managers), `my_inventory_item_ids()` for a person's own desk. Mirrors `canManageInventory` / `canViewInventory` |
| `0012_content_delivery_date.sql` | `content_bank.delivery_date`, set through `set_content_delivery_date()` by the piece's writer, global managers, the Project Leader or a Content Writers Team Leader. Mirrors `canSetContentDelivery` |
| `0013_bde_crm_phones.sql` | `crm_phone_numbers()` also answers the Business Development Executives department (`is_business_exec()`); the phone columns stay unselectable. Mirrors `canSeeCrmPhones` |
| `0014_task_dependencies.sql` | `tasks.depends_on_task_id` / `duration_days` and `projects.step_by_step` (SBS). A standard project task waiting on another in its project carries projected dates (`schedule_dependent_task`) until that task is approved, when `follow_task_dependency` sets start = approval day, due = `add_working_days(start, duration_days)` and notifies the assignee. Waiting tasks cannot be timed or submitted (`guard_waiting_task`), are never overdue (`task_is_overdue`, `notify_due_and_overdue`), and recurring copies keep their links (`generate_recurring_occurrences`). Mirrors `lib/dependencies.ts` |
| `0015_project_drive_folders.sql` | `projects.drive_folder_id` / `drive_csf_folder_id` / `drive_team3d_folder_id` for a project selling "3D Walkthrough Animation", recorded once through `set_project_drive_folders()`, guarded by `can_create_project_drive()` (global managers, the Project Leader, the 3D Artists' Team Leader). Mirrors `canCreateProjectDrive`; who sees CSF / 3D Team is `canUseProjectDriveArea`, re-checked by the Drive routes |
| `0016_task_assignment.sql` | `assign_task()` / `can_assign_task()`: a Team Leader may hand any task of a project they can see to someone in its department (assignee only; the rest stays `can_edit_task`), resetting it to Not Started and closing the old assignee's timer; not while Submitted, with the client or Approved. `task_assignments`, written by the `tasks_record_assignment` trigger on every assignee change from any path, backfilled with each task's current assignee. Mirrors `canAssignTask` |
| `0017_team_leader_members.sql` | `can_see_project()` / `my_project_ids()`: a Team Leader listed in `project_members` sees the project, so they can create its tasks and assign them (0016). Membership still grants nothing to anyone else. Mirrors `canViewProject` / `myProjects` (`isTeamLeaderMember`) |
| `0018_cb_type_festival_static.sql` | `cb_type` gains `Festival Static`: one piece, allotted once. Mirrors `ContentType` / `CONTENT_TYPES` |
| `0019_task_crm.sql` | `tasks.company_id` / `property_id` / `client_ids` for individual tasks; a project task leaves them empty and shows its project's (`taskCrm`). Repeats copy them |
| `0020_client_privacy.sql` | `clients_read`: only `can_see_clients()` (global managers, Business Development, Accounts & Finance) get rows, so anything naming a client shows nothing to anyone else. `crm_phone_numbers()` gives a client's numbers to `can_see_client_details()` (the same less Managers), who also get the Clients module. Email, designation and role share the row a Manager reads, so for Managers that limit is on screen. The Drive tree for a property reads the name through the service role. Mirrors `canSeeClients` / `canSeeClientDetails` |
| `0021_task_dependency_links.sql` | `task_dependencies` replaces `tasks.depends_on_task_id`, so a task can wait on several: projected from the latest due date among those open, released the day the last is approved. Links are copied across and no dates move. `task_is_waiting`, `schedule_dependent_task`, `follow_task_dependency`, `guard_waiting_task` and `generate_recurring_occurrences` read the table. Applies to every project; only a 3D project's form offers more than one. Mirrors `lib/dependencies.ts` |
| `0022_3d_task_groups.sql` | The 3D module ([Archi-3d.md](Archi-3d.md)): `projects.is_3d`, `task_groups`, `tasks.group_id` / `group_number`, numbering and step-by-step chain triggers. The 3D Artists' Team Leader and Business Development see every 3D project (`can_see_project`, `my_project_ids`), and that Team Leader may create them. Mirrors `canViewThreeD` / `canCreateThreeDProjects` / `canManageTaskGroups` / `canViewProject` |
| `0023_3d_no_content_tasks.sql` | `guard_3d_content_task`: a 3D project refuses a new content task. An older project marked 3D keeps the ones it has, but cannot split them. Mirrors `TaskFormModal` / `ProjectFormModal` |
| `0024_3d_task_details.sql` | A 3D task's category and software (`tasks.three_d_category`, `three_d_software`, checked lists), three notes on both `tasks` and `task_groups`, and `guard_3d_task_department`: a new task in a 3D project must be in 3D Artists, while an older project marked 3D keeps what it has. Mirrors `THREE_D_CATEGORIES` / `THREE_D_SOFTWARE` and `TaskFormModal` / `ProjectFormModal` |
| `0025_3d_cam_shots.sql` | A fourth 3D category, Cam shots, and the two fields it asks for: `tasks.shots_brief` (rich text) and `camera_angles`. Mirrors `THREE_D_CATEGORIES` / `CAM_SHOTS_CATEGORY` |
| `0026_3d_task_thumbnail.sql` | `tasks.thumbnail_file_id` / `thumbnail_url`: a 3D task's image, in one master Drive folder. Served by `/api/drive/thumbnails/[id]`, which treats both columns as untrusted |
| `0027_3d_thumbnail_name.sql` | `tasks.thumbnail_name`: what someone called a task's thumbnail, which also names its file on Drive (`PATCH /api/drive/thumbnails/[id]`) |
| `0028_task_opens.sql` | `task_opens`: who opened which task when, written only by `log_task_open()` (as the caller, for a task they can see, at most once per task per ten minutes) from `TaskDetailDrawer`, read by `can_view_user_activity()` (global managers and HR Admin) for the Activity tab on a person's page, which puts opens beside the sessions, submissions, reviews, remarks and assignments already on each task (`lib/activity.ts`). Pruned after 90 days. Mirrors `canViewUserActivity` |
| `0031_task_versions.sql` | `task_versions()`: one JSON object of a 16-character fingerprint per visible task, over the task row and all its child rows (sessions, submissions, reviews, remarks, assignments, dependencies), computed as the caller. The tasks scope downloads only new, changed or locally edited tasks (`loadTasksSynced` in `lib/data/db.ts`); without the function it loads in full. Cut for Supabase egress |
| `0032_occurrence_title_property.sql` | `occurrence_name(name, day, property)`: recurring projects and individual tasks are named "<Property> \| <Title> \| <Month Year>", the property left out when there is none and `[Month]` / `[Year]` stripped from the title. `generate_recurring_occurrences` as 0021 otherwise. Mirrors `occurrenceTitle` |
| `0033_3d_sub_groups.sql` | A third level in 3D projects: `task_groups.parent_id` makes a sub-group (T1.2), numbered from its group's `next_subgroup_number`, with a rich-text `description`. Only a sub-group holds tasks (`assign_task_group_number`), and the SBS chain runs in three-level order (`task_group_place`, `place_task_in_chain`). Tasks filed straight in a group move into a new sub-group 1 named after it, keeping their numbers. Mirrors `lib/task-groups.ts` / `chainPredecessor` |
| `0034_3d_group_delete_cascade.sql` | `tasks_group_fkey` and `task_groups_parent_fkey` cascade: deleting a 3D group deletes its sub-groups, and a sub-group its tasks with their time, submissions and reviews, for whoever may manage groups (`can_manage_task_groups`). Mirrors `deleteTaskGroup` |
| `0035_3d_shorts.sql` | A 3D project's Shorts tab: `shorts_plans` (one per project: title, total frames, description, notes) and `shorts` (SH1, numbered from the plan). A cam (Cam1.2) is a task with `tasks.short_id` / `short_number` / `frames` and what it renders (`render_group_id` or `render_task_id`, same project, `guard_cam_render`); deleting a short deletes its cams. Written by `can_manage_task_groups()`. Cam shots is no longer offered as a task category. Mirrors `lib/shorts.ts` / `ShortsTab` |
| `0036_3d_cam_renders_many.sql` | A cam renders any mix of groups, sub-groups and tasks: `tasks.render_group_ids` / `render_task_ids` (lists, copied from 0035's single columns, which go). `guard_cam_render` checks each is in the project; `drop_cam_render_links` takes a deleted group or task out of every list. Mirrors `camReadiness` / `RenderPicker` |
| `0037_content_design_completed_on_approval.sql` | `complete_content_design()` on `tasks`: approving a designer's task moves the content pieces allotted to it from Ready To Design to Design Completed (`completed_at` stamped by the journey trigger). A Static to Motion / Festival STM piece moves only once its static and reel tasks are both approved. The writer's content task does not trigger it. Taking the approval back reopens it (0045). A piece marked ready, or allotted, after the approval moves too, since `0028_content_design_already_approved` in `supabase/migrations/`. Mirrors `completeContentDesign` |
| `0038_content_not_allotted_to_writers.sql` | `may_be_allotted_content()` and the `content_bank_guard_allottee` trigger: a new allotment (design or reel) to someone in Content Writers / Copywriters / Brand Strategists is refused, however it is written. A part following its task's new assignee keeps its task id and is not checked; existing allotments stay. Mirrors `canBeAllottedContent` |
| `0039_content_placement_by_managers.sql` | `set_content_placement()`: Super Admin, Admin and Managers change a piece's placement (SMM / WhatsApp Share) from its page; never cleared. Plain updates stay the writer's. Mirrors `canSetContentPlacement` |
| `0040_content_design_completed_by_ops.sql` | `content_bank_guard_design_completed`: only Super Admin, Admin and Managers move a piece to Design Completed by hand. Approving the designer's task still does it for anyone: `complete_content_design()` (0037, replaced) raises the transaction-local `pms.design_by_approval` flag around its update. Mirrors `canMarkDesignCompleted` |
| `0041_content_stage_forward_only.sql` | `content_stage_step()` and `content_bank_guard_stage_forward`: a piece's status only moves forward (Not set → Ready To Design → Design Completed → Scheduled); Cancelled and Carry Forwarded any time; coming back from them, `ready_at` / `completed_at` set the floor; Not set never again. Everyone, ops included; only a session with no user steps back. Mirrors `canMoveContentStage` |
| `0042_content_scheduled_sets_delivery.sql` | `content_bank_scheduled_delivery`: choosing Scheduled (or a new scheduled day) copies `scheduled_on` into `delivery_date`, replacing any earlier date; leaving Scheduled keeps it. Mirrors `setContentStage` |
| `0043_3d_task_many_categories.sql` | A 3D task's `three_d_category` becomes `three_d_categories text[]` and `three_d_software` becomes `text[]`: one or more of each, known values only, no repeats (`text_array_distinct()`); old single values kept as one-item lists. Mirrors `THREE_D_CATEGORIES` / `THREE_D_SOFTWARE` and `inListOrder` in lib/master-data.ts |
| `0044_content_task_placements.sql` | `tasks.content_placements content_placement[]`: a content task names each piece's placement when raised, by slot, as `content_types` does. `sync_content_slots` gives a new slot its placement, `tasks_sync_content_slots` follows changes (a blank entry never clears a piece's placement), and `generate_recurring_occurrences` (0032) copies it. Mirrors `contentPlacements` and `PieceTypesPicker` / `placementsComplete` in components/content/piece-types.tsx |
| `0045_content_design_reopened.sql` | `reopen_content_design()` on `tasks`: moving a designer's task off Approved (to any status) sends its allotted pieces at Design Completed back to Ready To Design; `completed_at` is cleared by the journey trigger. Scheduled, Cancelled and Carry Forwarded stay. The one step back past the forward-only guard (0041, replaced), through the transaction-local `pms.design_reopened` flag. Mirrors `reopenContentDesign` |
| `0046_content_scheduled_is_delivery.sql` | A scheduled piece has one date, `delivery_date`: `content_scheduled_delivery()` (0042, replaced, now also on `update of delivery_date`) still copies a newly picked scheduled day into it, and keeps `scheduled_on` equal to `delivery_date` while Scheduled (null otherwise). Pieces already apart are brought together on the delivery date. Mirrors `stageValueOf` and `setContentDeliveryDate` |
| `0047_change_log.sql` | `change_log`: the last five changes (`change_log_keep()`) on each project, task and content piece — who, when, and each column from what to what. Written only by the `log_change()` after-trigger on `projects`, `tasks` and `content_bank`; one entry per request (same `txid_current()` folds together), bookkeeping columns skipped, long text recorded as edited only. Readable by whoever can see the record (the policy asks the record's own table). A new column is logged automatically; add its label in lib/change-log.ts. Read by `loadChangeLog`, shown by `RecentChanges` |
| `0048_content_one_piece_per_task.sql` | `task_held_piece()` and the `content_bank_guard_one_per_task` trigger: a task takes one piece. A new design or reel allotment to a task that already has another piece (any status) is refused, however it is written; re-allotting a piece to its own task is not. Tasks already holding several keep them. Mirrors `heldPiece` in the allot dialog |
| `0049_occurrence_now.sql` | `create_occurrence_now(kind, source, skip_next)`: Recurrence's *Create now* makes a blueprint's project or task today. With `skip_next` the copy takes the upcoming date as its `series_date` (number and name too), so the 00:05 run finds it made and skips that date; otherwise it is an extra dated today. Copies are made by `make_project_occurrence` / `make_task_occurrence`, now shared with `generate_recurring_occurrences` (redefined to use them, behaviour unchanged); `recurrence_position` finds the next date without a copy. Mirrors `nextDate` / `CreateNowDialog` on the Recurrence page |
| `0029_overdue_rule.sql` | `task_is_overdue`: Submitted, Waiting for Client Response and Approved are judged by the latest submission (IST day) against the due date, so on-time work isn't late while reviewed or with the client, and work resubmitted after the due date stays late through approval. A rejection's new due date moves the date it is judged by. `notify_due_and_overdue` skips Approved. Mirrors `isOverdue` |
| `0030_activity_on_reports.sql` | `can_view_user_activity()`: Super Admin and Admin only (was global managers and HR Admin). The Activity view moves from a person's page to an Activity tab on Reports, where they pick the person. Mirrors `canViewUserActivity` |

Folded into the second baseline (the files are in `supabase/archive/2-first-baseline/`):

| File | What it changes |
| --- | --- |
| `0009_recurring_blueprints.sql` | Repeating projects / tasks become blueprints; every occurrence (the first included) is created on its date, named for its month |
| `0010_rls_performance.sql` | Read policies work out the caller's visible projects / tasks once per query (`my_project_ids`, `my_task_ids`) instead of once per row — same visibility, several times faster |
| `0011_company_nature.sql` | `companies.nature`: Real Estate Developer, Mandate Company, Channel Partner, or a typed name under Others |
| `0012_output_content_bank.sql` | `output_location` gains "Content Bank" (own file: a new enum value can't be used in the transaction that adds it) |
| `0013_content_schedule.sql` | Pieces carry `for_month`, `scheduled_on`, `carry_month`; `set_content_stage(id, stage, date)` requires the date for Scheduled / Carry Forwarded; `submit_task` refuses a content task whose slots lack a stage, and content tasks submit to the Content Bank with `submissions.links` |
| `0014_allotment_follows_task.sql` | `tasks_follow_assignee`: reassigning a task moves the content allotted to it (`content_bank.allotted_to`) to the new assignee; `guard_content_allotment` lets that through; repairs pieces already out of step |
| `0015_content_piece_types.sql` | `tasks.content_types cb_type[]`: the CB type of each target piece by slot; `sync_content_slots` creates slots with it, changing an entry retypes that piece, recurrence copies keep it |
| `0016_monthly_on_chosen_day.sql` | `recurrence_matches` honours `rule.monthDay` (1–31, short months use their last day); with it the start date only fires if it is that day. Mirrors `matchesRule` |
| `0017_template_content_tasks.sql` | `project_template_tasks` (and `task_templates`, same row shape) gain `kind`, `content_count`, `content_types`, so a project template can lay out content tasks |
| `0018_content_journey.sql` | `content_bank.started_at / ready_at / allotted_at / completed_at`, stamped by `stamp_content_journey` (mirrored by `stampJourney` in `lib/types.ts`) for the Content Bank's journey view |
| `0019_website_notification.sql` | `notification_type` gains `website_renewal` (own file: run before 0020) |
| `0020_websites.sql` | Websites module: `websites`, `website_credentials` (password column not granted for select; read via logged `reveal_website_password`), `website_renewals` (`mark_website_renewed`), daily `notify_website_renewals` at 09:15 IST to Super Admin, Admin, Website Developers, Accounts & Finance and BDEs. Mirrors `canViewWebsites` / `canManageWebsites` / `canSeeWebsitePasswords` / `canRenewWebsites` |
| `0021_cb_type_stm.sql` | `cb_type` gains `Static to Motion` and `Festival STM` (own file: run before 0022) |
| `0022_stm_reel_allotment.sql` | STM pieces take a second allotment, `motion_allotted_to` / `motion_allotted_task_id` (the reel editing), set with the static part by `allot_content(…, p_motion_profile_id, p_motion_task_id)`; the reel task must start on or after the static task's due date. Guard, notifications, follow-the-assignee, `set_content_stage` and the read policy cover both parts. Mirrors `isStmType` / `contentHolders` |
| `0023_content_placement.sql` | `content_bank.placement` (`SMM` / `WhatsApp Share`): required once a piece has anything written (`guard_content_placement`), and `submit_task` refuses a content task with any piece lacking one |
| `0024_content_task_sharing.sql` | `assign_content_task()` lets a Content Writers Team Leader give an unassigned content task to their team; `split_content_task()` moves picked pieces onto a new content task (managers, Project Leader, CW Team Leaders), renumbering both. Mirrors `canAssignContentTask` / `canSplitContentTask` |
| `0025_content_lead_sees_content_tasks.sql` | `my_project_ids` / `can_see_project`: a Content Writers Team Leader also sees every project with a content task, whatever department it is filed under. Mirrors `canViewProject` |
| `0026_project_clients.sql` | `projects.client_ids`: a project can name several of its company's contacts. `client_id` stays the first of them, kept in step by `sync_project_clients`; recurring copies take the blueprint's; a deleted contact leaves every project |
| `0027_start_writing.sql` | `content_bank.started_by`; `start_content_piece()` - Start Writing, only by the writer the piece's task is assigned to; `stamp_content_journey` refuses a status on a piece nobody has started. Mirrors `isContentStarted` / `canStartContent` |
| `0028_smm_content_desk.sql` | `on_content_desk` (Content Writers or Social Media Marketing): content tasks can be assigned or split to either team; `sees_every_content_task` - both desks' Team Leaders see every project with a content task; every Team Leader reads the whole Content Bank, and the name row of any project with content (`projects_read`), but not its tasks. Mirrors `onContentDesk` / `seesEveryContentTask` / `canViewContentEntry` |
| `0029_series_title_month.sql` | `projects.title_month` ('current' / 'upcoming'): a blueprint's copies are named for the month they are made in or the next (`title_day`; December -> January of the next year), and their content slots are filed for that month (`content_month`). `generate_recurring_occurrences` and `sync_content_slots` as 0015 otherwise. Mirrors `Project.titleMonth` |

`supabase/archive/` is history, not a second schema: it is what earlier
databases were built from, one step at a time, with the reasoning for each
change written out. Code comments that cite a migration number refer to those
files: `0009`–`0049` to `3-second-baseline/` (that covers most of them),
earlier content and permission numbers from `0009`–`0029` to
`2-first-baseline/`, the oldest to `1-original/`. When unsure, the table above
names each file's change. A database built from an archive needs every file of
its chain, and of every chain after it from `0009` on; after that it takes the
same new files as a fresh one.

**Scheduled jobs** (pg_cron schedules in UTC; IST = UTC+5:30):

| Job | IST | Cron |
| --- | --- | --- |
| `auto-stop-timers-2359-ist` | 23:59 | `29 18 * * *` |
| `due-and-overdue-0900-ist` | 09:00 | `30 3 * * *` |
| `reproject-file-waits-0001-ist` | 00:01 | `31 18 * * *` |
| `generate-recurring-occurrences-0005-ist` | 00:05 | `35 18 * * *` |
| `prune-old-notifications` | weekly | `0 20 * * 0` |
| `prune-old-task-opens` | weekly | `10 20 * * 0` |
| `invoice-follow-ups-0930-ist` | 09:30 | `0 4 * * *` |

**Triggers** fire notifications server-side (`notify_task_assignment`,
`notify_remark`, `notify_expense_added`, `notify_content_allotment`) and guard
invariants (`guard_profile_update`, `guard_recurrence`, `guard_obc_conversion`).
Do not duplicate a trigger's notification in `store.tsx`.

---

## 9. UI conventions

**Theme.** Only the colour palette and fonts come from the reference site
(§3). Everything is a Tailwind v4 token in [`app/globals.css`](app/globals.css)
— `bg-surface-2`, `text-ink-faint`, `border-line-soft`, `bg-st-approved`,
`text-brand-ink`, and so on. **Components never hard-code a colour.** Light and
dark are the same tokens redefined under `:root[data-theme="light"]`; an inline
script in `app/layout.tsx` applies the saved choice before first paint.

**Primitives.** [`components/ui/primitives.tsx`](components/ui/primitives.tsx)
has `Button`, `Card`, `Field`, `Input`, `Select`, `Badge`, `Tabs`, `StatTile`,
`PageHeader`, `EmptyState`, `Avatar`, `cx`. Reach for these before writing new
markup; a page that invents its own button is drifting.

**Everything that floats is portalled into `<body>`** — dropdowns through
[`components/ui/popover.tsx`](components/ui/popover.tsx), and `Modal`,
`FullScreen` and `Drawer` through `overlayPortal()` in
[`components/ui/modal.tsx`](components/ui/modal.tsx). This is not decoration:
`position: fixed` is only measured against the viewport while nothing above it
establishes a containing block, and a transform (or the compositing hint a
browser adds for an element *animating* one, as `animate-fade-up` does) creates
exactly that. A Modal written inside a Drawer was being laid out against the
drawer, so `inset-0` meant the drawer's 672px column. Do not un-portal these,
and do not replace a Popover with an absolutely positioned div.

Layering, once everything is a sibling of `<body>`: Drawer `z-40`, Modal and
FullScreen `z-50`, Popover `z-[80]`, Toaster `z-[90]`. The sidebar's `z-100`
collapse button is harmless because its `sticky` parent makes its own stacking
context.

**Loading.** One animation everywhere:
[`components/ui/loader.tsx`](components/ui/loader.tsx) — `Loader`,
`LoadingScreen`, `ButtonLoader` — over the `.pms-loader` figure in
`globals.css`. It is sized by `--loader-size` and paints in `currentColor`, so
it works in a button label or on a boot screen. The module deliberately does
**not** import from `primitives.tsx`: primitives is a `"use client"` module, and
everything it exports becomes a client reference, which would break the
server-rendered `app/(app)/loading.tsx`.

**Lists are paged.** 50 rows at a time, or 75 or 100 if the reader picks it:
[`components/ui/paged.tsx`](components/ui/paged.tsx). `Paged` takes the whole
filtered list and renders one page of it; give it the filters in force as
`resetKey` so a change starts again from page one, and `focus` when a link leads
to one row. A grouped list pages by its rows with `groupsOnPage`. Totals, counts
and "select all" stay over the whole list, not the page. `Pager` on its own is
for a list read from the database a page at a time.

**Dates and durations** always go through `formatDate` / `formatDuration` /
`DurationField`, so eight hours reads the same everywhere.

**Comment style.** Comments in this codebase explain *why*, cite the PRD
section, and are written in prose. Match that; do not add restating comments.

---

## 10. External integrations

All three are optional — the app degrades rather than breaking.

| Service | Used for | Without it |
| --- | --- | --- |
| Cloudinary | expense bill uploads | everything works except attaching bills |
| Google Drive (service account) | a property's media folder tree | "Create Directory" is disabled |
| Google Drive (agency account) | a 3D project's folder, its CSF / 3D Team areas, media uploads, 3D task thumbnails | "Create Drive folder" is refused |
| Zoho CRM | pulling quote lines onto an OBC | OBC lines are typed by hand |
| Zoho Books | the Invoices module: sync, fetch, refetch, PDF | Invoices stays empty; the routes answer 503 |

Each has a server route that checks the caller first
([`lib/supabase/route-auth.ts`](lib/supabase/route-auth.ts) → `requireCaller`)
and never lets a secret reach the browser. The Drive route reads folder names
from the database rather than the request, so a caller cannot build folders for
a property they cannot see. The Zoho route re-checks the Business Development
department server-side.

**Zoho Books invoices** are read only. A sync (`GET /api/zoho/invoices/sync`)
lists Books' Pending Approval, Partially Paid, Unpaid, Overdue and Payment
Initiated views (`SYNC_FILTERS` — Books refuses a `filter_by` for Pending
Approval and Payment Initiated, so those use the `status` parameter), keeps only invoices whose status really is one of those (a filter
Books ignores cannot pull in paid ones), and returns those not yet in the PMS;
the browser then imports them in batches through `POST /api/zoho/invoices`,
which also serves Fetch by ID and Refetch (an upsert on `zoho_invoice_id` that
names only Books' columns, so the linked project survives). Rows already in the
PMS are never changed or removed by a sync — only a refetch rewrites one, and
only a person deletes one; a deleted invoice still in those views comes back on
the next sync. The routes check `can_manage_invoices()` through RPC, so the rule
lives in SQL once. The PDF route takes the PMS id and reads the row as the
caller first, so it cannot fetch arbitrary invoices out of Books.

Project media goes through the **agency account**, not the service account: a
service account owns no storage, so Google refuses its uploads into a personal
Drive. `lib/google/agency-drive.ts` signs in with a refresh token minted once by
`npm run google-auth` (as Zoho does), and the browser PUTs each file straight
to a resumable session the server opened — media never passes through Vercel.
`lib/google/project-drive.ts` checks, for every listing and upload, that the
caller can see the project, may use that area, and that the folder really sits
under 3D Operation Work.

3D task thumbnails use the same account, in one folder, 3D Thumbnails, inside 3D
Operation Work. The browser compresses each image to a JPEG first. The files stay
private, and `/api/drive/thumbnails/[id]` serves them to anyone who can read a task
naming the file. That route reads with the agency account, so it also checks the file
is a JPEG directly in that folder: `thumbnail_file_id` is written by people, and must
not become a way to read the rest of the account.

The **service-role key** is used in exactly two places: the `/api/admin/users`
routes (after `requireCaller` has checked the caller's role and seniority) and
`scripts/create-admin.mjs`. Never import `getAdminSupabase()` anywhere else.

Supabase logins belong to the whole Supabase project. If another app shares it,
its users can sign in here only once a PMS profile exists. Deactivating or
deleting someone in PMS removes PMS access only — it never disables a login
another app may rely on.

---

## 11. Working in this repo

```bash
npm run dev         # Turbopack dev server
npm run build       # production build — run this before calling work done
npm run typecheck   # tsc --noEmit
npm run lint        # eslint (react-hooks rules are enforced, see below)
npm test            # unit tests: node:test over lib/**/*.test.ts, no dependencies
npm run create-admin -- --email you@x.in --name "You" --password "..."
npm run backfill-estimates -- --dry-run   # one-off, after 0031: see the script
```

Traps worth naming:

1. **`setState` inside `useEffect` is an eslint error here**
   (`react-hooks/set-state-in-effect`). Derive with `useMemo` or adjust state in
   the event handler instead. This bites whenever you want "keep B in sync with
   A".
2. **Permission changes need SQL too** (§5). A new migration, not an edit.
   Project / task *visibility* lives in two SQL places since `0010`:
   `can_see_project()` / `can_see_task()` (used by write rules and workflow
   functions) and `my_project_ids()` / `my_task_ids()` (used by the read
   policies, evaluated once per query). Change one, change the other. In a
   policy, wrap `auth.uid()` and role checks as `(select …)` and compare arrays
   as `= any ((select f())::uuid[])`, or Postgres runs them once per row.
3. **Don't bypass `commit()`** in `store.tsx` (§6).
4. **Working days, not calendar days** — `addWorkingDays`, not `addDays`, for
   anything a person is expected to deliver on.
5. **The OBC status enum is load-bearing.** Relabel on screen, do not rename in
   the database.
6. Line endings in the working tree are CRLF via git autocrlf; write files with
   LF and let git normalise.
7. The `AGENTS.md` Next.js block is regenerated by `next dev` — commit it with
   your work rather than trying to remove it.

---

## 12. Known discrepancies

Things the docs claim that the code does not (yet) do — do not "fix" the code
to match without asking, and do not trust these lines in `README.md`:

- **`project_overview()`, `task_totals`, `project_stats` and
  `project_expense_totals` exist in SQL but nothing in the client calls them.**
  Project statistics are computed in [`lib/analytics.ts`](lib/analytics.ts) from
  tables already in memory. The README's free-tier note still describes the
  views as collapsing the project header into one call; they do not, today.
  Either wiring them up or dropping the claim would be a real change — ask
  first.
- `README.md` lists `/obcs` as "converted into projects" language in places the
  UI now calls allotted / unallotted. Cosmetic, but if you touch OBC copy,
  make the two agree.

Not a discrepancy, though it looks like one:
[`app/(app)/individual-tasks/page.tsx`](app/(app)/individual-tasks/page.tsx) is
a deliberate redirect to `/tasks?type=individual`. Individual tasks moved under
Tasks in `0011`, and notifications written before the move still point at the
old path. Leave it.

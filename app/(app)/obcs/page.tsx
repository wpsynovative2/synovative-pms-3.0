"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { CollabPanel } from "@/components/collab/collab-panel";
import {
  PieceTypesPicker,
  piecePlacements,
  pieceTypes,
  placementsComplete,
} from "@/components/content/piece-types";
import { TaskFormModal } from "@/components/task/task-form";
import { DatePicker } from "@/components/ui/date-picker";
import { DurationField } from "@/components/ui/duration-field";
import {
  IconCrane,
  IconContact,
  IconEdit,
  IconPlus,
  IconProjects,
  IconProperty,
  IconQuote,
  IconSearch,
  IconSend,
  IconTasks,
  IconTrash,
} from "@/components/ui/icons";
import { ConfirmDialog, Drawer, FullScreen } from "@/components/ui/modal";
import { Paged } from "@/components/ui/paged";
import { ButtonLoader } from "@/components/ui/loader";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  SearchInput,
  Select,
  StatTile,
  Switch,
  Tabs,
  Textarea,
  cx,
} from "@/components/ui/primitives";
import { MultiSelect, SearchSelect } from "@/components/ui/selects";
import { RichTextEditor, isRichTextEmpty } from "@/components/ui/rich-text";
import { addDays, addWorkingDays, formatDate, todayISO } from "@/lib/calendar";
import { getDefaultEstimate } from "@/lib/estimates";
import {
  CONTENT_WRITER_DEPARTMENT,
  DEFAULT_PROJECT_COLOR,
  OBC_STATUS_LABEL,
  OBC_STATUS_STYLE,
  PRIORITIES,
  THREE_D_CATEGORIES,
  THREE_D_DEPARTMENT,
  THREE_D_SERVICE,
  THREE_D_SOFTWARE,
  WORKDAY_HOURS,
  inListOrder,
} from "@/lib/master-data";
import { canConvertObc, canDeleteCrm, canManageCrm } from "@/lib/permissions";
import { ScopeGate } from "@/components/layout/scope-gate";
import { useStore, type ObcInput } from "@/lib/store";
import { OBC_STATUSES, isAllotted, obcProgress } from "@/lib/types";
import type {
  ContentPlacement,
  ContentType,
  Obc,
  ObcItem,
  ObcService,
  ObcStatus,
  Priority,
  TaskKind,
  ThreeDCategory,
  ThreeDSoftware,
} from "@/lib/types";

/**
 * An OBC goes by the name of the quote behind it — that is what the sales team
 * calls the deal. The generated code is the fallback for one raised by hand.
 */
const obcLabel = (o: Obc) => o.zohoQuoteName.trim() || o.code;

/**
 * Module 4 — the New OBC. A Business Executive raises it against a company,
 * client and property, pulls the quoted services from Zoho, and submits it.
 * A Super Admin, Admin or Manager then turns it into a real project.
 */
export default function ObcsPage() {
  return (
    <ScopeGate scopes={["crm"]}>
      <ObcsScreen />
    </ScopeGate>
  );
}

function ObcsScreen() {
  const { db, currentUser, companyById, clientById, propertyById, deleteObc } = useStore();
  const user = currentUser!;
  const params = useSearchParams();

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<ObcStatus | "all">("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Obc | null>(null);
  const [deleting, setDeleting] = useState<Obc | null>(null);
  const [openId, setOpenId] = useState<string | null>(params.get("obc"));

  const mayManage = canManageCrm(user);
  const noCompanies = db.companies.length === 0;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return db.obcs.filter((o) => {
      if (status !== "all" && o.status !== status) return false;
      if (!q) return true;
      const company = companyById(o.companyId)?.name ?? "";
      const client = clientById(o.clientId)?.fullName ?? "";
      const property = propertyById(o.propertyId)?.name ?? "";
      return (
        obcLabel(o).toLowerCase().includes(q) ||
        o.code.toLowerCase().includes(q) ||
        company.toLowerCase().includes(q) ||
        client.toLowerCase().includes(q) ||
        property.toLowerCase().includes(q) ||
        o.zohoQuoteNumber.toLowerCase().includes(q)
      );
    });
  }, [db.obcs, query, status, companyById, clientById, propertyById]);

  const open = openId ? db.obcs.find((o) => o.id === openId) : undefined;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="New OBCs"
        icon={<IconQuote size={20} />}
        subtitle="The estimate, the services we will deliver, and the work raised from them"
        actions={
          mayManage ? (
            <Button
              variant="primary"
              disabled={noCompanies}
              title={noCompanies ? "Add a company first" : undefined}
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <IconPlus size={15} /> Raise OBC
            </Button>
          ) : null
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="OBCs raised"
          value={db.obcs.length}
          tone="brand"
          icon={<IconQuote size={17} />}
        />
        <StatTile
          label="Unallotted"
          value={db.obcs.filter((o) => o.status === "Submitted").length}
          tone="amber"
        />
        <StatTile
          label="Allotted"
          value={db.obcs.filter((o) => o.status === "Converted").length}
          tone="green"
          icon={<IconProjects size={17} />}
        />
        <StatTile
          label="Services awaiting work"
          value={db.obcs.reduce(
            (n, o) => n + (o.status === "Draft" ? 0 : obcProgress(o.services).pending),
            0,
          )}
          tone="neutral"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          className="max-w-md flex-1"
          placeholder="Search by quote name, code, company, client or property…"
          value={query}
          active={!!query.trim()}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          className="w-auto min-w-40"
          value={status}
          active={status !== "all"}
          onChange={(e) => setStatus(e.target.value as ObcStatus | "all")}
          aria-label="Status"
        >
          <option value="all">Any status</option>
          {OBC_STATUSES.map((s) => (
            <option key={s} value={s}>
              {OBC_STATUS_LABEL[s]}
            </option>
          ))}
        </Select>
      </div>

      {noCompanies ? (
        <Card>
          <EmptyState
            icon={<IconCrane size={30} />}
            title="No companies yet"
            body="An OBC starts from a company, its client and their property."
            action={
              <Link href="/companies">
                <Button variant="primary">Go to Companies</Button>
              </Link>
            }
          />
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconQuote size={30} />}
            title="No OBCs match"
            body="Raise one when a quote is accepted and the work is ready to start."
          />
        </Card>
      ) : (
        <Paged items={filtered} noun="OBCs" resetKey={`${query}|${status}`}>
          {(rows) => (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="bg-surface-2 text-[11px] tracking-wide text-ink-faint uppercase">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-medium">Quote</th>
                      <th className="px-4 py-2.5 text-left font-medium">Company / client</th>
                      <th className="px-4 py-2.5 text-left font-medium">Property</th>
                      <th className="px-4 py-2.5 text-left font-medium">Allotment</th>
                      <th className="px-4 py-2.5 text-left font-medium">Status</th>
                      <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((o) => (
                      <tr key={o.id} className="border-t border-line-soft hover:bg-surface-2/60">
                        <td className="px-4 py-2.5">
                          <button
                            onClick={() => setOpenId(o.id)}
                            className="max-w-56 truncate font-medium text-ink hover:text-brand-bright"
                          >
                            {obcLabel(o)}
                          </button>
                          <div className="text-[11px] text-ink-faint">
                            {o.code} · {formatDate(o.createdAt)}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="truncate text-ink">
                            {companyById(o.companyId)?.name ?? "—"}
                          </div>
                          <div className="truncate text-[11px] text-ink-faint">
                            {clientById(o.clientId)?.fullName ?? "No client"}
                          </div>
                        </td>
                        <td className="max-w-48 truncate px-4 py-2.5 text-ink-muted">
                          {propertyById(o.propertyId)?.name ?? "—"}
                        </td>
                        <td className="px-4 py-2.5">
                          <AllotmentCell obc={o} />
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge className={OBC_STATUS_STYLE[o.status]}>
                            {OBC_STATUS_LABEL[o.status]}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex justify-end gap-1">
                            {mayManage ? (
                              <Button
                                size="sm"
                                onClick={() => {
                                  setEditing(o);
                                  setFormOpen(true);
                                }}
                              >
                                <IconEdit size={13} />
                              </Button>
                            ) : null}
                            {canDeleteCrm(user) ? (
                              <Button size="sm" variant="danger" onClick={() => setDeleting(o)}>
                                <IconTrash size={13} />
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </Paged>
      )}

      {formOpen ? (
        <ObcFormModal
          obc={editing}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
        />
      ) : null}

      {open ? <ObcDrawer obc={open} onClose={() => setOpenId(null)} /> : null}

      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && deleteObc(deleting.id)}
        title={`Delete ${deleting ? obcLabel(deleting) : "this OBC"}?`}
        body={
          deleting && db.projects.some((p) => p.obcId === deleting.id)
            ? `This also deletes ${
                db.projects.filter((p) => p.obcId === deleting.id).length
              } project(s) raised from it, and every task, time log and expense on them. It cannot be undone.`
            : "The sales order and its quoted lines are removed."
        }
        confirmLabel="Delete OBC"
      />
    </div>
  );
}

/**
 * How much of a quote has become work, which is the question the sales team
 * actually asks of this list. Projects and tasks are counted distinctly
 * because one project usually covers several of the lines sold together, so
 * five services can read as "4 projects, 1 task" or as "1 project" — the
 * second number that matters is how many services are still waiting.
 */
function AllotmentCell({ obc }: { obc: Obc }) {
  const p = obcProgress(obc.services);

  if (p.services === 0) {
    return <span className="text-[12px] text-ink-faint">No services yet</span>;
  }

  const raised = [
    p.projects ? `${p.projects} ${p.projects === 1 ? "project" : "projects"}` : null,
    p.tasks ? `${p.tasks} ${p.tasks === 1 ? "task" : "tasks"}` : null,
  ].filter(Boolean);

  return (
    <div className="min-w-36">
      <div className="text-ink">
        {raised.length ? raised.join(" · ") : <span className="text-ink-faint">Not allotted</span>}
      </div>
      <div className="text-[11px] text-ink-faint">
        {p.allotted} of {p.services} {p.services === 1 ? "service" : "services"}
        {p.pending ? ` · ${p.pending} to go` : ""}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- drawer */

/** Quoted text becomes rich text, so anything angle-bracketed stays literal. */
const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br />");

/** A service's own words, as the rich text a brief is written in. */
const lineBrief = (x: ObcService) =>
  x.description.trim() ? `<p>${escapeHtml(x.description.trim())}</p>` : "";

/** One line of the estimate, read-only: what the client bought. */
function EstimateLine({ item }: { item: ObcItem }) {
  return (
    <li className="rounded-card border border-line-soft bg-surface-2 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-[13px] font-medium text-ink">{item.service}</span>
        <span className="shrink-0 font-mono text-[12px] text-ink-muted">x{item.quantity}</span>
      </div>
      {item.description ? (
        <p className="mt-1 text-[12px] text-ink-muted">{item.description}</p>
      ) : null}
      {item.briefDescription ? (
        <p className="mt-1.5 border-t border-line-soft pt-1.5 text-[12px] leading-relaxed whitespace-pre-wrap text-ink-faint">
          {item.briefDescription}
        </p>
      ) : null}
    </li>
  );
}

/**
 * One service we are going to deliver. Services still waiting are pickable —
 * that selection is what a project or an individual task gets raised from. One
 * already allotted says where it went instead, and cannot be picked again: the
 * counts on the list only mean something while each service is in one place.
 * Deleting the project or task frees it.
 */
function ServiceLine({
  item,
  selectable,
  selected,
  onToggle,
}: {
  item: ObcService;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  const { projectById, taskById } = useStore();
  const project = item.projectId ? projectById(item.projectId) : undefined;
  const task = item.taskId ? taskById(item.taskId) : undefined;
  const allotted = isAllotted(item);
  const pickable = selectable && !allotted;

  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-[13px] font-medium text-ink">{item.service}</span>
        <span className="shrink-0 font-mono text-[12px] text-ink-muted">x{item.quantity}</span>
      </div>
      {item.description ? (
        <p className="mt-1 text-[12px] leading-relaxed whitespace-pre-wrap text-ink-muted">
          {item.description}
        </p>
      ) : null}
    </>
  );

  return (
    <li
      className={cx(
        "rounded-card border px-3 py-2.5 transition-colors",
        selected && pickable
          ? "border-brand-bright/50 bg-brand/10"
          : "border-line-soft bg-surface-2",
      )}
    >
      <div className="flex gap-2.5">
        {pickable ? (
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            aria-label={`Include ${item.service}`}
            className="mt-1 h-4 w-4 shrink-0 accent-brand-bright"
          />
        ) : null}
        <div className="min-w-0 flex-1">{body}</div>
      </div>

      {allotted ? (
        <div className="mt-2 border-t border-line-soft pt-2 text-[11px]">
          {project ? (
            <Link
              href={`/projects/${project.id}`}
              className="inline-flex items-center gap-1.5 text-brand-bright hover:underline"
            >
              <IconProjects size={12} /> {project.name}
            </Link>
          ) : task ? (
            <Link
              href={`/tasks?type=individual&task=${task.id}`}
              className="inline-flex items-center gap-1.5 text-brand-bright hover:underline"
            >
              <IconTasks size={12} /> {task.title}
            </Link>
          ) : (
            <span className="text-ink-faint">Allotted to work you cannot see</span>
          )}
        </div>
      ) : null}
    </li>
  );
}

type Pane = "details" | "collab";

function ObcDrawer({ obc, onClose }: { obc: Obc; onClose: () => void }) {
  const { db, currentUser, companyById, clientById, propertyById, userById, submitObc } =
    useStore();
  const user = currentUser!;
  const [pane, setPane] = useState<Pane>("details");
  // Which delivery services the next project or task is being raised for. Work
  // is allotted service by service, so this is the whole selection model.
  const [picked, setPicked] = useState<string[]>([]);
  const [convertOpen, setConvertOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);

  // An order usually covers several strands of work, so an OBC can carry more
  // than one project. `obc.projectId` only names the first.
  const projects = db.projects.filter((p) => p.obcId === obc.id);
  const mayRaise = canConvertObc(user) && obc.status !== "Draft";

  const pending = obc.services.filter((x) => !isAllotted(x));
  const progress = obcProgress(obc.services);
  // A selection can go stale if the work it named was deleted in another tab.
  const selected = obc.services.filter((x) => picked.includes(x.id) && !isAllotted(x));

  const toggle = (id: string) =>
    setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <Drawer
      open
      onClose={onClose}
      title={obcLabel(obc)}
      subtitle={`${companyById(obc.companyId)?.name ?? "Unknown company"} · ${
        clientById(obc.clientId)?.fullName ?? "No client"
      }`}
      headerExtra={
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Badge className={OBC_STATUS_STYLE[obc.status]}>
            {OBC_STATUS_LABEL[obc.status]}
          </Badge>
          <Badge>{obc.code}</Badge>
          <Badge>
            {obc.services.length} {obc.services.length === 1 ? "service" : "services"}
          </Badge>
          {obc.zohoQuoteNumber ? <Badge>Quote {obc.zohoQuoteNumber}</Badge> : null}
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <Tabs<Pane>
          active={pane}
          onChange={setPane}
          tabs={[
            { id: "details", label: "Details" },
            { id: "collab", label: "Comments & MOM" },
          ]}
        />

        {pane === "details" ? (
          <div className="flex flex-col gap-5">
            <Card className="p-4">
              <dl className="grid gap-2.5 text-[12px] sm:grid-cols-2">
                <Fact
                  label="Company"
                  value={companyById(obc.companyId)?.name ?? "—"}
                  icon={<IconCrane size={13} />}
                />
                <Fact
                  label="Client"
                  value={clientById(obc.clientId)?.fullName ?? "—"}
                  icon={<IconContact size={13} />}
                />
                <Fact
                  label="Property"
                  value={propertyById(obc.propertyId)?.name ?? "—"}
                  icon={<IconProperty size={13} />}
                />
                <Fact label="Zoho quote" value={obc.zohoQuoteNumber || "Entered by hand"} />
                <Fact
                  label="Raised by"
                  value={`${userById(obc.createdBy)?.fullName ?? "Unknown"} — ${formatDate(
                    obc.createdAt,
                  )}`}
                />
                <Fact label="Submitted" value={obc.submittedAt ? formatDate(obc.submittedAt) : "—"} />
                <Fact label="Allotted" value={obc.convertedAt ? formatDate(obc.convertedAt) : "—"} />
              </dl>
              {obc.notes ? (
                <p className="mt-3 rounded-lg bg-surface-2 px-2.5 py-2 text-[12px] leading-relaxed text-ink-muted">
                  {obc.notes}
                </p>
              ) : null}
            </Card>

            {obc.items.length ? (
              <section>
                <h3 className="mb-2 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                  The estimate ({obc.items.length})
                </h3>
                <p className="mb-2 text-[11px] text-ink-faint">
                  What the client bought, straight from Zoho. Work is raised from the
                  services below, not from these lines.
                </p>
                <ul className="flex flex-col gap-2">
                  {obc.items.map((i) => (
                    <EstimateLine key={i.id} item={i} />
                  ))}
                </ul>
              </section>
            ) : null}

            <section>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h3 className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                  Services to deliver
                </h3>
                <span className="text-[11px] text-ink-faint">
                  {progress.allotted} of {progress.services} allotted
                </span>
                {mayRaise && pending.length > 1 ? (
                  <button
                    onClick={() =>
                      setPicked(
                        selected.length === pending.length ? [] : pending.map((i) => i.id),
                      )
                    }
                    className="ml-auto text-[11px] text-brand-bright hover:underline"
                  >
                    {selected.length === pending.length ? "Clear selection" : "Select all waiting"}
                  </button>
                ) : null}
              </div>

              {obc.services.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-[12px] text-ink-faint">
                  No services yet. A Business Development Executive lists what we will
                  deliver on this order before work can be raised from it.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {obc.services.map((x) => (
                    <ServiceLine
                      key={x.id}
                      item={x}
                      selectable={mayRaise}
                      selected={picked.includes(x.id)}
                      onToggle={() => toggle(x.id)}
                    />
                  ))}
                </ul>
              )}

              {/* Straight from the brief to the work that delivers it. */}
              {mayRaise ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant={selected.length ? "primary" : "secondary"}
                    disabled={!selected.length}
                    onClick={() => setConvertOpen(true)}
                  >
                    <IconProjects size={12} /> Create project
                  </Button>
                  <Button
                    size="sm"
                    disabled={!selected.length}
                    onClick={() => setTaskOpen(true)}
                  >
                    <IconPlus size={12} /> Create individual task
                  </Button>
                  <span className="text-[11px] text-ink-faint">
                    {selected.length
                      ? `${selected.length} selected`
                      : obc.services.length === 0
                        ? "List the services to deliver first"
                        : pending.length
                          ? "Pick the services this work covers"
                          : "Every service has been allotted"}
                  </span>
                </div>
              ) : null}
            </section>

            {projects.length ? (
              <section>
                <h3 className="mb-2 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                  Projects from this OBC ({projects.length})
                </h3>
                <ul className="flex flex-col gap-1.5">
                  {projects.map((p) => (
                    <li key={p.id}>
                      <Link
                        href={`/projects/${p.id}`}
                        className="flex items-center gap-2 rounded-lg border border-line-soft bg-surface-2 px-3 py-2 text-[12px] hover:border-brand-bright/40"
                      >
                        <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
                        <span className="shrink-0 text-ink-faint">{p.status}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-4">
              {obc.status === "Draft" && canManageCrm(user) ? (
                <Button variant="primary" onClick={() => submitObc(obc.id)}>
                  <IconSend size={14} /> Submit OBC
                </Button>
              ) : null}
              {obc.status !== "Draft" && !canConvertObc(user) ? (
                <p className="text-[12px] text-ink-faint">
                  {progress.pending} of {progress.services} services still waiting on a Super
                  Admin, Admin or Manager to raise the work.
                </p>
              ) : null}
            </section>
          </div>
        ) : (
          <CollabPanel entityType="obc" entityId={obc.id} />
        )}
      </div>

      {convertOpen && selected.length ? (
        <ConvertModal
          obc={obc}
          services={selected}
          onClose={() => setConvertOpen(false)}
          onDone={() => {
            setPicked([]);
            // Nothing left to allot means there is nothing more to do here.
            if (selected.length === pending.length) onClose();
          }}
        />
      ) : null}

      {taskOpen && selected.length ? (
        <ObcTaskModal
          obc={obc}
          services={selected}
          onClose={() => setTaskOpen(false)}
          onDone={() => {
            setPicked([]);
            if (selected.length === pending.length) onClose();
          }}
        />
      ) : null}
    </Drawer>
  );
}

function Fact({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon?: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-[11px] text-ink-faint">{label}</dt>
      <dd className="mt-0.5 flex items-center gap-1.5 break-words text-ink">
        {icon}
        {value}
      </dd>
    </div>
  );
}

/* -------------------------------------------------------------- convert */

type ConvertTab = "project" | "tasks";

/** A new row's estimate: the default for a task with no piece of content yet (0031). */
const blankEstimate = (kind: TaskKind) => getDefaultEstimate({ kind }) ?? WORKDAY_HOURS / 2;

/** A task typed in while converting, before the project exists to hang it on. */
interface TaskDraft {
  key: string;
  title: string;
  /** Rich text, same as a task created on its own. */
  description: string;
  department: string;
  assigneeId: string;
  priority: Priority;
  estimatedHours: number;
  startDate: string;
  dueDate: string;
  /*
   * A content task is a batch: "five reels" is one task carrying five pieces,
   * each written and given a status on its own. It is fixed once the task
   * exists - pieces hang off it - but freely changeable here, where nothing
   * has been created yet.
   */
  kind: TaskKind;
  /** Content tasks only: how many pieces were asked for. */
  contentCount: number;
  /** Content tasks only: the CB type of each piece, by slot (0015). */
  contentTypes: ContentType[];
  /** Content tasks only: where each piece goes, by slot (0044). */
  contentPlacements?: (ContentPlacement | null)[];
  /** A 3D project's tasks only, and then required (0024). */
  threeDCategories: ThreeDCategory[];
  threeDSoftware: ThreeDSoftware[];
}

/**
 * Raising a project for some of a quote's services.
 *
 * The services picked in the drawer arrive here and stay adjustable: each one
 * contributes its name to the project's services and its own brief, written
 * into a box of its own. Dropping a service here drops its brief with it —
 * which is the whole point of keeping the briefs apart rather than merged into
 * one blob of text nobody can safely unpick afterwards.
 *
 * A template may be chosen too, and contributes *only its tasks*. What the
 * project is about comes from what was sold, never from the template.
 */
function ConvertModal({
  obc,
  services: picked,
  onClose,
  onDone,
}: {
  obc: Obc;
  /** The delivery services this project is being raised for; at least one. */
  services: ObcService[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { db, companyById, clientById, propertyById, convertObc } = useStore();
  const property = propertyById(obc.propertyId);
  const company = companyById(obc.companyId);
  const client = clientById(obc.clientId);

  /** The master-list service a delivery line names, when it names one. */
  const knownService = (line: ObcService) =>
    db.services.find((x) => x.toLowerCase() === line.service.trim().toLowerCase());

  const base = property?.name ?? company?.name ?? obcLabel(obc);
  const [chosen, setChosen] = useState<string[]>(() => picked.map((x) => x.id));
  const [name, setName] = useState(
    picked.length === 1 ? `${base} — ${picked[0].service}` : base,
  );
  const [startDate, setStartDate] = useState(todayISO());
  const [deadline, setDeadline] = useState(addDays(todayISO(), 30));
  const [priority, setPriority] = useState<Priority>("Medium");
  const [leaderId, setLeaderId] = useState("");
  const [templateId, setTemplateId] = useState("");

  // Quoted lines become the project's services where their names line up with
  // the master list; anything bespoke is left for the leader to add by hand,
  // which is why this is state rather than derived outright.
  const [services, setServices] = useState<string[]>(() =>
    [...new Set(picked.map(knownService).filter((x): x is string => !!x))],
  );

  /*
   * The brief, kept one box per service. Seeded from what was quoted — not
   * re-typing it is exactly what the Zoho pull exists for — and editable,
   * because what was sold and what the team has to build are rarely word for
   * word the same. Keyed by line id, so an edit survives a service being
   * dropped and picked up again.
   */
  const [briefs, setBriefs] = useState<Record<string, string>>(() =>
    Object.fromEntries(picked.map((x) => [x.id, lineBrief(x)])),
  );
  /** Anything true of the project as a whole rather than of one service. */
  const [notes, setNotes] = useState(() =>
    obc.notes.trim() ? `<p>${escapeHtml(obc.notes.trim())}</p>` : "",
  );

  const [drafts, setDrafts] = useState<TaskDraft[]>([]);
  const [touched, setTouched] = useState(false);
  const [tab, setTab] = useState<ConvertTab>("project");

  /*
   * A 3D project (0022), as in the project form: on by itself when the order sells
   * the 3D walkthrough, and switchable either way. Its tasks are the 3D Artists'
   * standard tasks with a category and software (0023, 0024), and they arrive
   * ungrouped, to be filed into sub-groups on its 3D page.
   */
  const [threeDChoice, setThreeDChoice] = useState<boolean | null>(null);
  const is3d = threeDChoice ?? services.includes(THREE_D_SERVICE);
  const threeDArtists = db.users.filter(
    (u) => u.active && u.departments.includes(THREE_D_DEPARTMENT),
  );
  /** The rows that will be created: a 3D project takes no content tasks. */
  const rowsKept = is3d ? drafts.filter((d) => d.kind === "standard") : drafts;
  const contentLeftOut = drafts.length - rowsKept.length;

  const included = picked.filter((x) => chosen.includes(x.id));

  /**
   * Dropping a service takes its service name off the project with it, and its
   * brief stops being written into the description. Done here rather than in an
   * effect so the two can never disagree mid-render.
   */
  const toggleService = (line: ObcService) => {
    const known = knownService(line);
    if (chosen.includes(line.id)) {
      setChosen((ids) => ids.filter((x) => x !== line.id));
      // Only pull the service name if no other included line also covers it.
      if (
        known &&
        !picked.some(
          (o) => o.id !== line.id && chosen.includes(o.id) && knownService(o) === known,
        )
      ) {
        setServices((list) => list.filter((x) => x !== known));
      }
      return;
    }
    setChosen((ids) => [...ids, line.id]);
    if (known) setServices((list) => (list.includes(known) ? list : [...list, known]));
  };

  /** A template brings its tasks and nothing else (see the note above). */
  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const t = db.projectTemplates.find((x) => x.id === id);
    if (!t) {
      setDrafts([]);
      return;
    }
    setDrafts(
      t.tasks.map((item) => {
        let from = addWorkingDays(startDate, item.startOffsetDays, db.calendar);
        if (from > deadline) from = deadline;
        let to = addWorkingDays(from, item.durationDays, db.calendar);
        if (to > deadline) to = deadline;
        return {
          key: crypto.randomUUID(),
          title: item.title,
          description: item.description,
          department: item.department,
          assigneeId: "",
          priority: item.priority,
          estimatedHours: item.estimatedHours,
          startDate: from,
          dueDate: to,
          kind: item.kind,
          contentCount: item.kind === "content" ? item.contentCount : 0,
          contentTypes: item.kind === "content" ? item.contentTypes : [],
          threeDCategories: [],
          threeDSoftware: [],
        };
      }),
    );
    setTab("tasks");
  };

  /** The description as saved: the general note, then each service's brief. */
  const buildDescription = () =>
    [
      notes,
      ...included.map((i) => {
        const body = briefs[i.id] ?? "";
        return isRichTextEmpty(body)
          ? ""
          : `<p><strong>${escapeHtml(i.service)}</strong></p>${body}`;
      }),
    ]
      .filter((part) => part && !isRichTextEmpty(part))
      .join("");

  const setDraft = (key: string, patch: Partial<TaskDraft>) =>
    setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  /** A new row starts inside the project window, so its dates are always valid. */
  const addDraft = (title = "", kind: TaskKind = "standard") =>
    setDrafts((ds) => [
      ...ds,
      {
        key: crypto.randomUUID(),
        title,
        description: "",
        // A content task starts with the writers' desk.
        department: kind === "content" ? CONTENT_WRITER_DEPARTMENT : "",
        assigneeId: "",
        priority,
        estimatedHours: blankEstimate(kind),
        startDate,
        dueDate: deadline,
        kind,
        // One piece is the smallest batch that means anything; whoever raises
        // it is expected to set the count that was actually sold.
        contentCount: kind === "content" ? 1 : 0,
        contentTypes: [],
        threeDCategories: [],
        threeDSoftware: [],
      },
    ]);

  const badDraft = is3d
    ? rowsKept.some(
        (d) => !d.title.trim() || !d.threeDCategories.length || !d.threeDSoftware.length,
      )
    : drafts.some(
        (d) =>
          !d.title.trim() ||
          !d.department ||
          (d.kind === "content" &&
            (d.contentCount < 1 || !placementsComplete(d.contentCount, d.contentPlacements))),
      );
  const valid =
    name.trim() &&
    startDate &&
    deadline &&
    deadline >= startDate &&
    !badDraft &&
    included.length > 0;

  const submit = () => {
    setTouched(true);
    if (!valid) {
      // Don't leave the person staring at a valid-looking tab while the error
      // sits on the other one.
      setTab(badDraft && name.trim() ? "tasks" : "project");
      return;
    }
    // Dates are clamped to the project window so a task can never fall outside it.
    const clamp = (iso: string) =>
      iso < startDate ? startDate : iso > deadline ? deadline : iso;

    convertObc(
      obc.id,
      {
        name: name.trim(),
        color: DEFAULT_PROJECT_COLOR,
        clientName: client?.fullName ?? company?.name ?? "",
        services,
        startDate,
        deadline,
        description: buildDescription(),
        status: "Active",
        priority,
        leaderId: leaderId || null,
        memberIds: [],
        companyId: obc.companyId,
        clientId: obc.clientId,
        propertyId: obc.propertyId,
        is3d,
      },
      included.map((i) => i.id),
      rowsKept.map((d) => {
        const from = clamp(d.startDate);
        // A 3D task is the 3D Artists' (0024); anyone else picked stays off it.
        const assigneeId =
          is3d && !threeDArtists.some((u) => u.id === d.assigneeId) ? null : d.assigneeId || null;
        return {
          title: d.title.trim(),
          description: d.description,
          department: is3d ? THREE_D_DEPARTMENT : d.department,
          assigneeId,
          ...(is3d
            ? {
                threeDCategories: d.threeDCategories,
                threeDSoftware: d.threeDSoftware,
              }
            : {}),
          priority: d.priority,
          startDate: from,
          dueDate: clamp(d.dueDate < from ? from : d.dueDate),
          estimatedHours: d.estimatedHours,
          tags: [],
          kind: d.kind,
          contentCount: d.kind === "content" ? d.contentCount : 0,
          contentTypes: d.kind === "content" ? pieceTypes(d.contentCount, d.contentTypes) : [],
          contentPlacements:
            d.kind === "content" ? piecePlacements(d.contentCount, d.contentPlacements) : [],
        };
      }),
    );

    onClose();
    onDone();
  };

  return (
    /*
     * The whole window, not a dialog on top of the OBC drawer. Converting is a
     * sitting-down job — the brief is read on the right while the project and
     * its first tasks are laid out on the left — and at dialog width the two
     * columns were fighting each other for room.
     */
    <FullScreen
      open
      onClose={onClose}
      title={
        included.length === 1
          ? `Create project for ${included[0].service}`
          : `Create project for ${included.length} services`
      }
      subtitle={`${obcLabel(obc)} · ${company?.name ?? ""}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit}>
            {rowsKept.length
              ? `Create ${is3d ? "3D project" : "project"} + ${rowsKept.length} ${rowsKept.length === 1 ? "task" : "tasks"}`
              : is3d
                ? "Create 3D project"
                : "Create project"}
          </Button>
        </>
      }
    >
      <div className="mx-auto grid w-full max-w-[1500px] gap-6 px-4 py-5 sm:px-6 lg:grid-cols-[1.45fr_1fr]">
        {/* ------------------------------------------------ the project --- */}
        <div className="flex flex-col gap-4">
          <Tabs<ConvertTab>
            active={tab}
            onChange={setTab}
            tabs={[
              { id: "project", label: "Project" },
              { id: "tasks", label: "Tasks", count: rowsKept.length },
            ]}
          />

          <div className={cx("flex-col gap-4", tab === "project" ? "flex" : "hidden")}>
          <Field
            label="Project name"
            required
            error={touched && !name.trim() ? "Required." : undefined}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Start date" required>
              <DatePicker value={startDate} onChange={setStartDate} config={db.calendar} />
            </Field>
            <Field
              label="Deadline"
              required
              error={touched && deadline < startDate ? "Must fall after the start." : undefined}
            >
              <DatePicker
                value={deadline}
                onChange={setDeadline}
                config={db.calendar}
                min={startDate}
              />
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Priority">
              <Select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Project leader" hint="Can be filled in later.">
              <SearchSelect
                allowClear
                options={db.users
                  .filter((u) => u.active)
                  .map((u) => ({ value: u.id, label: u.fullName, avatarName: u.fullName }))}
                value={leaderId}
                onChange={setLeaderId}
                placeholder="Nobody yet"
              />
            </Field>
          </div>

          <Field
            label="Services this project covers"
            hint="From the order. Unticking one takes its brief off the project too."
            error={
              touched && included.length === 0 ? "Keep at least one service." : undefined
            }
          >
            <ul className="flex flex-col gap-1.5">
              {picked.map((i) => (
                <li key={i.id}>
                  <label
                    className={cx(
                      "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-[13px] transition-colors",
                      chosen.includes(i.id)
                        ? "border-brand-bright/50 bg-brand/10 text-ink"
                        : "border-line bg-surface-2 text-ink-faint",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={chosen.includes(i.id)}
                      onChange={() => toggleService(i)}
                      className="h-4 w-4 shrink-0 accent-brand-bright"
                    />
                    <span className="min-w-0 flex-1 truncate">{i.service}</span>
                    <span className="shrink-0 font-mono text-[11px] text-ink-faint">
                      x{i.quantity}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </Field>

          <Field
            label="Requirements / Services"
            hint="Matched against the master list; add anything bespoke by hand."
          >
            <MultiSelect
              options={db.services.map((s) => ({ value: s, label: s }))}
              value={services}
              onChange={setServices}
              placeholder="Search services…"
            />
          </Field>

          <div className="flex flex-col gap-1.5">
            <Switch
              on={is3d}
              onChange={setThreeDChoice}
              label="3D project"
              className="self-start"
            />
            <p className="text-[11px] leading-relaxed text-ink-faint">
              Shows in the 3D module, where its tasks are laid out in groups and sub-groups,
              with Shorts beside them. Already on when the order sells the 3D walkthrough.
              Its tasks belong to 3D Artists, and it takes no content tasks.
            </p>
          </div>

          <Field
            label="Project note"
            hint="Anything true of the whole project rather than of one service."
          >
            <RichTextEditor
              value={notes}
              onChange={setNotes}
              minHeight={90}
              placeholder="What this project is, and what done looks like…"
            />
          </Field>

          {included.map((i) => (
            <Field
              key={i.id}
              label={`Brief — ${i.service}`}
              hint="Straight from the quote. Edit it into what the team will build."
            >
              <RichTextEditor
                value={briefs[i.id] ?? ""}
                onChange={(v) => setBriefs((b) => ({ ...b, [i.id]: v }))}
                minHeight={110}
                placeholder={`What "${i.service}" has to deliver…`}
              />
            </Field>
          ))}
          </div>

          <div className={cx("flex-col gap-4", tab === "tasks" ? "flex" : "hidden")}>
          {db.projectTemplates.length ? (
            <Field
              label="Start the tasks from a template"
              hint="Only the template's tasks are used. What the project is about comes from the quote, not the template."
            >
              <SearchSelect
                allowClear
                options={db.projectTemplates.map((t) => ({
                  value: t.id,
                  label: t.name,
                  hint: `${t.tasks.length} task${t.tasks.length === 1 ? "" : "s"}`,
                }))}
                value={templateId}
                onChange={applyTemplate}
                placeholder="No template"
              />
            </Field>
          ) : null}

          <Field
            label="Tasks"
            hint={
              is3d
                ? "Optional. They arrive ungrouped, to be filed into sub-groups on the project's 3D page."
                : "Optional — lay out the first tasks now, or later from the project itself."
            }
            error={
              touched && badDraft
                ? is3d
                  ? "Every task needs a title, a task category and a software."
                  : "Every task needs a title and a department, and a content task at least one piece, each with a placement."
                : undefined
            }
          >
            <div className="flex flex-col gap-2.5">
              {contentLeftOut ? (
                <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[11px] text-ink-faint">
                  {contentLeftOut} content task{contentLeftOut === 1 ? "" : "s"} from the template{" "}
                  {contentLeftOut === 1 ? "is" : "are"} left out: a 3D project takes standard tasks
                  only.
                </p>
              ) : null}
              {rowsKept.map((d, i) => (
                <div key={d.key} className="rounded-xl border border-line bg-surface-2 p-3">
                  <div className="mb-2.5 flex items-center gap-2">
                    <span className="text-[11px] font-medium text-ink-faint">
                      {d.kind === "content" ? "Content task" : "Task"} {i + 1}
                    </span>
                    <Button
                      size="sm"
                      variant="danger"
                      className="ml-auto"
                      onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))}
                      aria-label={`Remove task ${i + 1}`}
                    >
                      <IconTrash size={13} />
                    </Button>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    <div className={is3d ? "hidden" : "grid gap-2.5 sm:grid-cols-2"}>
                      <Select
                        value={d.kind}
                        onChange={(e) => {
                          const kind = e.target.value as TaskKind;
                          setDraft(d.key, {
                            kind,
                            contentCount: kind === "content" ? Math.max(1, d.contentCount) : 0,
                            ...(kind === "content" && d.department !== CONTENT_WRITER_DEPARTMENT
                              ? { department: CONTENT_WRITER_DEPARTMENT, assigneeId: "" }
                              : {}),
                          });
                        }}
                        aria-label={`Type of task ${i + 1}`}
                      >
                        <option value="standard">Standard task</option>
                        <option value="content">Content task</option>
                      </Select>
                      {d.kind === "content" ? (
                        <Input
                          type="number"
                          min="1"
                          value={d.contentCount ? String(d.contentCount) : ""}
                          onChange={(e) =>
                            setDraft(d.key, {
                              contentCount: Math.max(0, Math.trunc(Number(e.target.value)) || 0),
                            })
                          }
                          placeholder="How many pieces? e.g. 5"
                          aria-label={`Pieces in task ${i + 1}`}
                        />
                      ) : null}
                    </div>

                    {d.kind === "content" ? (
                      <p className="-mt-1 text-[11px] text-ink-faint">
                        The writer drafts each piece in the Content Bank and sets its
                        status; the task is submitted and reviewed as a whole.
                      </p>
                    ) : null}

                    {d.kind === "content" && d.contentCount > 0 ? (
                      <div>
                        <p className="mb-1.5 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                          CB type and placement of each piece
                        </p>
                        <PieceTypesPicker
                          count={d.contentCount}
                          types={d.contentTypes}
                          onChange={(contentTypes) => setDraft(d.key, { contentTypes })}
                          placements={d.contentPlacements}
                          onPlacementsChange={(contentPlacements) =>
                            setDraft(d.key, { contentPlacements })
                          }
                        />
                      </div>
                    ) : null}

                    <Input
                      value={d.title}
                      onChange={(e) => setDraft(d.key, { title: e.target.value })}
                      placeholder="What needs doing?"
                    />

                    <RichTextEditor
                      value={d.description}
                      onChange={(v) => setDraft(d.key, { description: v })}
                      minHeight={72}
                      placeholder="Brief, references, deliverable format…"
                    />

                    {is3d ? (
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <MultiSelect
                          options={THREE_D_CATEGORIES.map((x) => ({ value: x, label: x }))}
                          value={d.threeDCategories}
                          onChange={(next) =>
                            setDraft(d.key, {
                              threeDCategories: inListOrder(THREE_D_CATEGORIES, next),
                            })
                          }
                          placeholder="Search…"
                          emptyLabel="Task categories…"
                        />
                        <MultiSelect
                          options={THREE_D_SOFTWARE.map((x) => ({ value: x, label: x }))}
                          value={d.threeDSoftware}
                          onChange={(next) =>
                            setDraft(d.key, {
                              threeDSoftware: inListOrder(THREE_D_SOFTWARE, next),
                            })
                          }
                          placeholder="Search…"
                          emptyLabel="Software…"
                        />
                        <div className="sm:col-span-2">
                          <SearchSelect
                            options={threeDArtists.map((u) => ({
                              value: u.id,
                              label: u.fullName,
                              avatarName: u.fullName,
                            }))}
                            value={
                              threeDArtists.some((u) => u.id === d.assigneeId) ? d.assigneeId : ""
                            }
                            onChange={(v) => setDraft(d.key, { assigneeId: v })}
                            placeholder="Nobody yet (3D Artists)"
                          />
                        </div>
                      </div>
                    ) : null}

                    <div className={is3d ? "hidden" : "grid gap-2.5 sm:grid-cols-2"}>
                      <SearchSelect
                        options={db.departments.map((x) => ({ value: x, label: x }))}
                        value={d.department}
                        onChange={(v) =>
                          // The assignee comes from the department, so it can't
                          // survive the department changing under it.
                          setDraft(d.key, { department: v, assigneeId: "" })
                        }
                        placeholder="Department"
                      />
                      <SearchSelect
                        options={db.users
                          .filter((u) => u.active && u.departments.includes(d.department))
                          .map((u) => ({
                            value: u.id,
                            label: u.fullName,
                            avatarName: u.fullName,
                          }))}
                        value={d.assigneeId}
                        onChange={(v) => setDraft(d.key, { assigneeId: v })}
                        placeholder="Nobody yet"
                      />
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <DatePicker
                        value={d.startDate}
                        onChange={(v) => setDraft(d.key, { startDate: v })}
                        config={db.calendar}
                        min={startDate}
                        max={deadline}
                        allowPast
                      />
                      <DatePicker
                        value={d.dueDate}
                        onChange={(v) => setDraft(d.key, { dueDate: v })}
                        config={db.calendar}
                        min={d.startDate > startDate ? d.startDate : startDate}
                        max={deadline}
                        allowPast
                      />
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <Select
                        value={d.priority}
                        onChange={(e) => setDraft(d.key, { priority: e.target.value as Priority })}
                        aria-label="Priority"
                      >
                        {PRIORITIES.map((x) => (
                          <option key={x} value={x}>
                            {x}
                          </option>
                        ))}
                      </Select>
                      <DurationField
                        valueHours={d.estimatedHours}
                        onChange={(h: number | null) =>
                          setDraft(d.key, { estimatedHours: h ?? blankEstimate(d.kind) })
                        }
                      />
                    </div>
                  </div>
                </div>
              ))}

              <div className="flex flex-wrap gap-2">
                <Button onClick={() => addDraft()}>
                  <IconPlus size={14} /> Add task
                </Button>
                {is3d ? null : (
                  <Button onClick={() => addDraft("", "content")}>
                    <IconPlus size={14} /> Add content task
                  </Button>
                )}
              </div>
            </div>
          </Field>
          </div>
        </div>

        {/* --------------------------------------------- the OBC, beside --- */}
        <aside className="flex flex-col gap-3 lg:sticky lg:top-5 lg:self-start">
          <div className="rounded-card border border-line-soft bg-surface-2 px-3 py-2.5">
            <h4 className="text-[12px] font-semibold text-ink">{obcLabel(obc)}</h4>
            <dl className="mt-2 flex flex-col gap-1 text-[12px]">
              <Provenance icon={<IconCrane size={12} />} value={company?.name} />
              <Provenance icon={<IconContact size={12} />} value={client?.fullName} />
              <Provenance icon={<IconProperty size={12} />} value={property?.name} />
              {obc.zohoQuoteNumber ? (
                <Provenance
                  icon={<IconQuote size={12} />}
                  value={`Quote ${obc.zohoQuoteNumber}`}
                />
              ) : null}
            </dl>
            <p className="mt-2 border-t border-line-soft pt-2 text-[11px] text-ink-faint">
              The project keeps its link to all of these, and back to this OBC.
            </p>
          </div>

          <h4 className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">
            Selected services ({included.length} of {obc.services.length})
          </h4>

          {/* Its own scroll, so the quoted lines stay beside the form rather
              than running the page past it. */}
          <ul className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto pr-1 lg:max-h-[calc(100vh-24rem)]">
            {included.map((i) => (
              <li
                key={i.id}
                className="rounded-card border border-line-soft bg-surface-2 px-3 py-2.5"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 text-[13px] font-medium text-ink">{i.service}</span>
                  <span className="shrink-0 font-mono text-[12px] text-ink-muted">
                    &times;{i.quantity}
                  </span>
                </div>
                {i.description ? (
                  <p className="mt-1 text-[12px] leading-relaxed whitespace-pre-wrap text-ink-muted">
                    {i.description}
                  </p>
                ) : null}
                {/* Straight from a sold service to the work that delivers it:
                    one piece of work, or a batch of content written for it. */}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    onClick={() => addDraft(i.service)}
                    title={`Add a task for ${i.service}`}
                  >
                    <IconPlus size={12} /> Task
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => addDraft(i.service, "content")}
                    title={`Add a content task for ${i.service}`}
                  >
                    <IconPlus size={12} /> Content task
                  </Button>
                </div>
              </li>
            ))}
          </ul>

          {obc.items.length ? (
            <details className="rounded-card border border-line-soft bg-surface-2 px-3 py-2.5">
              <summary className="cursor-pointer text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                The estimate ({obc.items.length})
              </summary>
              <ul className="mt-2 flex flex-col gap-2">
                {obc.items.map((i) => (
                  <EstimateLine key={i.id} item={i} />
                ))}
              </ul>
            </details>
          ) : null}

          {obc.notes ? (
            <div className="rounded-card border border-line-soft bg-surface-2 px-3 py-2.5">
              <h5 className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                Notes
              </h5>
              <p className="mt-1 text-[12px] leading-relaxed whitespace-pre-wrap text-ink-muted">
                {obc.notes}
              </p>
            </div>
          ) : null}
        </aside>
      </div>
    </FullScreen>
  );
}

/**
 * An individual task raised for some of a quote's services.
 *
 * Small pieces of a quote do not deserve a project of their own, so they go
 * straight to one person as an individual task. The work itself is the ordinary
 * task form — same fields, same task templates, and a template prefills the
 * content here exactly as it does anywhere else — it is only seeded from what
 * was sold, and the lines are allotted to it once it exists.
 */
function ObcTaskModal({
  obc,
  services,
  onClose,
  onDone,
}: {
  obc: Obc;
  services: ObcService[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { allotObcServices } = useStore();

  const title =
    services.length === 1
      ? services[0].service
      : `${services[0].service} +${services.length - 1} more`;

  const description = [
    obc.notes.trim() ? `<p>${escapeHtml(obc.notes.trim())}</p>` : "",
    ...services.map((x) => {
      const body = lineBrief(x);
      return body ? `<p><strong>${escapeHtml(x.service)}</strong></p>${body}` : "";
    }),
  ]
    .filter(Boolean)
    .join("");

  return (
    <TaskFormModal
      open
      onClose={onClose}
      project={null}
      mode="individual"
      defaultTitle={title}
      defaultDescription={description}
      onCreated={(task) => {
        allotObcServices(
          obc.id,
          services.map((x) => x.id),
          { kind: "task", taskId: task.id },
        );
        onDone();
      }}
    />
  );
}

/** One line of the OBC's provenance in the side panel. */
function Provenance({ icon, value }: { icon: React.ReactNode; value?: string }) {
  if (!value) return null;
  return (
    <div className="flex items-center gap-1.5 text-ink-muted">
      <span className="shrink-0 text-ink-faint">{icon}</span>
      <span className="min-w-0 truncate">{value}</span>
    </div>
  );
}

/* ----------------------------------------------------------------- form */

const blankItem = (): ObcItem => ({
  id: crypto.randomUUID(),
  service: "",
  quantity: 1,
  description: "",
  briefDescription: "",
});

/** A service we will deliver, not yet allotted to anything. */
const blankService = (service = "", description = ""): ObcService => ({
  id: crypto.randomUUID(),
  service,
  quantity: 1,
  description,
  projectId: null,
  taskId: null,
});

/** What the quote lookup hands back. */
interface QuoteResult {
  quote: { id: string; number: string; subject: string; total: number; stage: string };
  lines: {
    service: string;
    quantity: number;
    description: string;
    briefDescription: string;
  }[];
}

function ObcFormModal({ obc, onClose }: { obc: Obc | null; onClose: () => void }) {
  const { db, showToast, createObc, updateObc } = useStore();
  const [form, setForm] = useState<ObcInput>({
    companyId: obc?.companyId ?? "",
    clientId: obc?.clientId ?? null,
    propertyId: obc?.propertyId ?? null,
    zohoQuoteId: obc?.zohoQuoteId ?? "",
    zohoQuoteNumber: obc?.zohoQuoteNumber ?? "",
    zohoQuoteName: obc?.zohoQuoteName ?? "",
    notes: obc?.notes ?? "",
    items: obc?.items ?? [],
    services: obc?.services ?? [],
  });
  const [touched, setTouched] = useState(false);
  const [reference, setReference] = useState(obc?.zohoQuoteNumber ?? "");
  const [fetching, setFetching] = useState(false);
  const [fetched, setFetched] = useState<QuoteResult["quote"] | null>(null);

  const set = <K extends keyof ObcInput>(key: K, value: ObcInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const clientOptions = db.clients
    .filter((c) => c.companyId === form.companyId)
    .map((c) => ({ value: c.id, label: c.fullName, hint: c.designation }));

  // Properties narrow to the client where one is chosen, and to the company
  // otherwise — the deck's "filtered by client".
  const propertyOptions = db.properties
    .filter((p) =>
      form.clientId ? p.clientIds.includes(form.clientId) : p.companyId === form.companyId,
    )
    .map((p) => ({ value: p.id, label: p.name }));

  const setItem = (id: string, patch: Partial<ObcItem>) =>
    set(
      "items",
      form.items.map((i) => (i.id === id ? { ...i, ...patch } : i)),
    );

  const setService = (id: string, patch: Partial<ObcService>) =>
    set(
      "services",
      form.services.map((x) => (x.id === id ? { ...x, ...patch } : x)),
    );

  /*
   * The estimate is a starting point for the delivery list, not the list
   * itself: three sold lines routinely become ten or twelve services here. This
   * copies across the ones that are not on the list yet, so the common case is
   * one click and then adding the rest by hand.
   */
  const copyFromEstimate = () => {
    const already = new Set(
      form.services.map((x) => x.service.trim().toLowerCase()).filter(Boolean),
    );
    const extra = form.items
      .filter((i) => i.service.trim() && !already.has(i.service.trim().toLowerCase()))
      .map((i) =>
        blankService(
          i.service.trim(),
          [i.description, i.briefDescription].map((t) => t.trim()).filter(Boolean).join("\n\n"),
        ),
      );
    if (extra.length) set("services", [...form.services, ...extra]);
  };

  const loadQuote = async () => {
    const ref = reference.trim();
    if (!ref) return;
    setFetching(true);
    try {
      const res = await fetch(`/api/zoho/quotes?ref=${encodeURIComponent(ref)}`);
      const body = (await res.json()) as QuoteResult & { error?: string };
      if (!res.ok) {
        showToast(body.error ?? "Couldn't reach Zoho.");
        return;
      }
      setFetched(body.quote);
      setForm((f) => ({
        ...f,
        zohoQuoteId: body.quote.id,
        zohoQuoteNumber: body.quote.number || ref,
        zohoQuoteName: body.quote.subject,
        items: body.lines.map((l) => ({ id: crypto.randomUUID(), ...l })),
      }));
      showToast(
        `Pulled ${body.lines.length} line${body.lines.length === 1 ? "" : "s"} from ${
          body.quote.subject
        }.`,
        "success",
      );
    } catch {
      showToast("Couldn't reach Zoho.");
    } finally {
      setFetching(false);
    }
  };

  const badItem = form.items.some((i) => !i.service.trim());
  const badService = form.services.some((x) => !x.service.trim());
  // An OBC can be raised before the delivery list is written — that is the
  // Business Development Executive's next job, not a reason to block saving.
  const valid = form.companyId && form.items.length > 0 && !badItem && !badService;

  return (
    /*
     * The whole window. Two lists that are easy to confuse sit side by side
     * rather than stacked: the estimate on the left in neutral grey, the
     * delivery list on the right in the brand tint. Each scrolls on its own, so
     * reaching the services never means scrolling past the estimate first.
     */
    <FullScreen
      open
      onClose={onClose}
      title={obc ? `Edit ${obcLabel(obc)}` : "Raise a New OBC"}
      subtitle="Who it is for, what was estimated, and what we will deliver"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              setTouched(true);
              if (!valid) return;
              const payload: ObcInput = {
                ...form,
                items: form.items.map((i) => ({ ...i, service: i.service.trim() })),
                services: form.services.map((x) => ({ ...x, service: x.service.trim() })),
              };
              if (obc) updateObc(obc.id, payload);
              else createObc(payload);
              onClose();
            }}
          >
            {obc ? "Save changes" : "Save as draft"}
          </Button>
        </>
      }
    >
      <div className="mx-auto flex w-full max-w-[1700px] flex-col gap-4 px-4 py-4 sm:px-6 lg:h-full">
        {/* --------------------------------- who it is for, and the pull --- */}
        <div className="grid shrink-0 gap-4 lg:grid-cols-[1.35fr_1fr]">
          <div className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field
                label="Company"
                required
                error={touched && !form.companyId ? "Required." : undefined}
              >
                <SearchSelect
                  options={db.companies.map((c) => ({
                    value: c.id,
                    label: c.name,
                    hint: c.city,
                  }))}
                  value={form.companyId}
                  onChange={(v) =>
                    setForm((f) => ({ ...f, companyId: v, clientId: null, propertyId: null }))
                  }
                  placeholder="Select"
                />
              </Field>
              <Field label="Client" hint="Filtered by company.">
                <SearchSelect
                  allowClear
                  disabled={!form.companyId}
                  options={clientOptions}
                  value={form.clientId ?? ""}
                  onChange={(v) =>
                    setForm((f) => ({ ...f, clientId: v || null, propertyId: null }))
                  }
                  placeholder="Select"
                />
              </Field>
              <Field label="Property" hint="Filtered by client.">
                <SearchSelect
                  allowClear
                  disabled={!form.companyId}
                  options={propertyOptions}
                  value={form.propertyId ?? ""}
                  onChange={(v) => set("propertyId", v || null)}
                  placeholder="Select"
                />
              </Field>
            </div>

            <Field label="Notes">
              <Textarea
                rows={2}
                value={form.notes}
                onChange={(e) => set("notes", e.target.value)}
                placeholder="Anything the delivery team should know before the project starts…"
              />
            </Field>
          </div>

          <section className="rounded-card border border-line-soft bg-surface-2 p-3">
            <h4 className="text-[12px] font-semibold text-ink">Zoho CRM quote</h4>
            <p className="text-[11px] text-ink-faint">
              {form.zohoQuoteNumber
                ? `Pulled from quote ${form.zohoQuoteNumber}${
                    fetched?.subject ? ` — ${fetched.subject}` : ""
                  }.`
                : "Paste the quote ID or quote number to pull its lines."}
            </p>

            <div className="mt-2.5 flex flex-wrap gap-2">
              <Input
                className="min-w-48 flex-1 font-mono"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void loadQuote();
                  }
                }}
                placeholder="588860000019985003"
                aria-label="Zoho quote ID or number"
              />
              <Button disabled={!reference.trim() || fetching} onClick={loadQuote}>
                {fetching ? <ButtonLoader /> : <IconSearch size={13} />}
                {fetching ? "Fetching…" : "Fetch quote"}
              </Button>
            </div>

            <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
              The record ID or the Quote Number both work — they are different numbers and
              this accepts either. Pulling replaces the estimate on the left; the delivery
              list on the right is left alone.
            </p>
          </section>
        </div>

        {/* ------------------------------------------- the two lists, side by side --- */}
        <div className="grid min-h-0 gap-4 lg:flex-1 lg:grid-cols-2">
          {/* -------------------------------------------------- the estimate --- */}
          <section className="flex max-h-[60vh] min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface-2/40 lg:max-h-none">
            <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line-soft px-3 py-2.5">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-surface-3 text-ink-muted">
                <IconQuote size={14} />
              </span>
              <div className="min-w-0">
                <h4 className="text-[13px] font-semibold text-ink">The estimate</h4>
                <p className="text-[10px] text-ink-faint">
                  What the client bought. Reference only.
                </p>
              </div>
              <Badge className="ml-auto border-line bg-surface-3 text-ink-muted">
                {form.items.length} {form.items.length === 1 ? "line" : "lines"}
              </Badge>
              <Button size="sm" onClick={() => set("items", [...form.items, blankItem()])}>
                <IconPlus size={13} /> Add line
              </Button>
            </header>

            {touched && (form.items.length === 0 || badItem) ? (
              <p className="shrink-0 border-b border-line-soft bg-st-rejected/10 px-3 py-1.5 text-[11px] text-st-rejected">
                {form.items.length === 0
                  ? "An OBC needs at least one estimate line."
                  : "Every line needs a service."}
              </p>
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {form.items.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-faint">
                  Nothing pulled yet. Fetch the quote above, or add the lines by hand.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {form.items.map((i) => (
                    <div
                      key={i.id}
                      className="rounded-card border border-line-soft bg-surface p-2.5"
                    >
                      <div className="grid gap-2 sm:grid-cols-[2fr_0.55fr_auto]">
                        <Input
                          value={i.service}
                          onChange={(e) => setItem(i.id, { service: e.target.value })}
                          placeholder="Product / service"
                          aria-label="Service"
                          list="obc-services"
                        />
                        <Input
                          type="number"
                          min="0"
                          value={i.quantity}
                          onChange={(e) =>
                            setItem(i.id, { quantity: Number(e.target.value) || 0 })
                          }
                          placeholder="Qty"
                          aria-label="Quantity"
                        />
                        <Button
                          variant="ghost"
                          aria-label="Remove line"
                          onClick={() =>
                            set(
                              "items",
                              form.items.filter((x) => x.id !== i.id),
                            )
                          }
                        >
                          <IconTrash size={14} />
                        </Button>
                      </div>
                      <Input
                        className="mt-2"
                        value={i.description}
                        onChange={(e) => setItem(i.id, { description: e.target.value })}
                        placeholder="Short description"
                        aria-label="Short description"
                      />
                      <Textarea
                        className="mt-2"
                        rows={3}
                        value={i.briefDescription}
                        onChange={(e) => setItem(i.id, { briefDescription: e.target.value })}
                        placeholder="Brief description — what this deliverable has to contain"
                        aria-label="Brief description"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* ---------------------------------------- what we will deliver --- */}
          <section className="flex max-h-[60vh] min-h-0 flex-col overflow-hidden rounded-xl border border-brand-bright/30 bg-brand/5 lg:max-h-none">
            <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-brand-bright/20 px-3 py-2.5">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-brand/20 text-brand-ink">
                <IconProjects size={14} />
              </span>
              <div className="min-w-0">
                <h4 className="text-[13px] font-semibold text-ink">Services to deliver</h4>
                <p className="text-[10px] text-ink-faint">
                  What we will actually do. Work is raised from these.
                </p>
              </div>
              <Badge className="ml-auto border-brand-bright/30 bg-brand/15 text-brand-ink">
                {form.services.length}
              </Badge>
              {form.items.some((i) => i.service.trim()) ? (
                <Button size="sm" onClick={copyFromEstimate} title="Copy from the estimate">
                  <IconQuote size={13} /> Copy
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="primary"
                onClick={() => set("services", [...form.services, blankService()])}
              >
                <IconPlus size={13} /> Add service
              </Button>
            </header>

            {touched && badService ? (
              <p className="shrink-0 border-b border-line-soft bg-st-rejected/10 px-3 py-1.5 text-[11px] text-st-rejected">
                Every service needs a name.
              </p>
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {form.services.length === 0 ? (
                <p className="rounded-lg border border-dashed border-brand-bright/30 px-3 py-6 text-center text-[12px] text-ink-faint">
                  Nothing listed yet. An estimate line is usually several services here —
                  copy them across and add the rest.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {form.services.map((x, at) => {
                    const allotted = isAllotted(x);
                    return (
                      <div
                        key={x.id}
                        className="rounded-card border border-brand-bright/20 bg-surface p-2.5"
                      >
                        <div className="flex gap-2">
                          {/* Numbered, because ten or twelve of these are hard
                              to keep your place in otherwise. */}
                          <span className="mt-2 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand/15 text-[10px] font-semibold text-brand-ink">
                            {at + 1}
                          </span>
                          <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[2fr_0.55fr_auto]">
                            <Input
                              value={x.service}
                              onChange={(e) => setService(x.id, { service: e.target.value })}
                              placeholder="Service we will deliver"
                              aria-label="Service"
                              list="obc-services"
                            />
                            <Input
                              type="number"
                              min="0"
                              value={x.quantity}
                              onChange={(e) =>
                                setService(x.id, { quantity: Number(e.target.value) || 0 })
                              }
                              placeholder="Qty"
                              aria-label="Quantity"
                            />
                            <Button
                              variant="ghost"
                              aria-label="Remove service"
                              // Removing one that already has work behind it
                              // would strand the project or task it raised.
                              disabled={allotted}
                              title={
                                allotted ? "Work has been raised for this service" : undefined
                              }
                              onClick={() =>
                                set(
                                  "services",
                                  form.services.filter((o) => o.id !== x.id),
                                )
                              }
                            >
                              <IconTrash size={14} />
                            </Button>
                          </div>
                        </div>
                        <Textarea
                          className="mt-2"
                          rows={2}
                          value={x.description}
                          onChange={(e) => setService(x.id, { description: e.target.value })}
                          placeholder="What this service has to deliver"
                          aria-label="Service description"
                        />
                        {allotted ? (
                          <p className="mt-1.5 text-[11px] text-ink-faint">
                            Already allotted — renaming it here does not rename the work
                            raised from it.
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        <datalist id="obc-services">
          {db.services.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
      </div>
    </FullScreen>
  );
}

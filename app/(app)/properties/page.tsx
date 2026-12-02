"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CollabPanel } from "@/components/collab/collab-panel";
import {
  PropertyWorkToggle,
  propertyWork,
  type ProjectFilter,
} from "@/components/crm/property-work";
import {
  QuickCompanyFields,
  blankQuickCompany,
  quickCompanyInput,
  quickCompanyValid,
  type QuickCompany,
} from "@/components/crm/quick-company";
import {
  IconCrane,
  IconChevronDown,
  IconChevronRight,
  IconComment,
  IconContact,
  IconEdit,
  IconExternal,
  IconFilter,
  IconFolder,
  IconMinutes,
  IconPlus,
  IconInvoice,
  IconProperty,
  IconTrash,
} from "@/components/ui/icons";
import { ConfirmDialog, Drawer, Modal } from "@/components/ui/modal";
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
  Tabs,
  Textarea,
} from "@/components/ui/primitives";
import { MultiSelect, SearchSelect } from "@/components/ui/selects";
import { formatINR } from "@/lib/analytics";
import {
  CONFIG_STATUS_STYLE,
  PROJECT_STATUSES,
  PROPERTY_MEDIA_FOLDERS,
} from "@/lib/master-data";
import {
  canDeleteCrm,
  canManageCrm,
  canSeeClients,
  canSeeNotInvoicedProperties,
} from "@/lib/permissions";
import { addMonths, formatDate, formatMonth, monthOf, todayISO } from "@/lib/calendar";
import { ScopeGate } from "@/components/layout/scope-gate";
import { useStore, type DriveResult, type PropertyInput } from "@/lib/store";
import {
  CONFIG_STATUSES,
  type ConfigStatus,
  type ProjectStatus,
  type Property,
  type PropertyConfig,
} from "@/lib/types";

/** "an Active", "a Completed". */
const withArticle = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

type DriveFilter = "" | "made" | "missing";

/**
 * Module 3 — a real-estate property, its unit mix, and the Google Drive
 * folders its media lives in. It always carries both its company and its
 * client, which is the "Acc:" line on the workflow deck.
 */
export default function PropertiesPage() {
  const { currentUser } = useStore();
  return (
    <ScopeGate scopes={canSeeNotInvoicedProperties(currentUser!) ? ["crm", "invoices"] : ["crm"]}>
      <PropertiesScreen />
    </ScopeGate>
  );
}

function PropertiesScreen() {
  const { db, currentUser, companyById, clientById, deleteProperty } = useStore();
  const user = currentUser!;
  const params = useSearchParams();

  const [query, setQuery] = useState("");
  const [companyId, setCompanyId] = useState(params.get("company") ?? "");
  const [clientId, setClientId] = useState("");
  const [startMonth, setStartMonth] = useState("");
  const [projectStatus, setProjectStatus] = useState<ProjectStatus | "">("");
  const [drive, setDrive] = useState<DriveFilter>("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Property | null>(null);
  const [deleting, setDeleting] = useState<Property | null>(null);
  const [openId, setOpenId] = useState<string | null>(params.get("property"));
  // Not invoiced: properties with work no invoice bills yet (needs invoices to tell).
  const mayTrackBilling = canSeeNotInvoicedProperties(user);
  const [view, setView] = useState<"all" | "uninvoiced">("all");

  const mayManage = canManageCrm(user);
  const noCompanies = db.companies.length === 0;

  const uninvoiced = useMemo(() => {
    const ids = new Set<string>();
    if (!mayTrackBilling) return ids;
    for (const p of db.properties) {
      const w = propertyWork(db, p.id, true);
      if (w.projects.length || w.tasks.length) ids.add(p.id);
    }
    return ids;
  }, [db, mayTrackBilling]);
  const notInvoicedView = mayTrackBilling && view === "uninvoiced";

  // Month and status test the same project: Active + December 2026 is an
  // active project that starts in December, not one of each.
  const projectFilter = useMemo<ProjectFilter | undefined>(
    () => (startMonth || projectStatus ? { startMonth, status: projectStatus } : undefined),
    [startMonth, projectStatus],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return db.properties.filter((p) => {
      if (companyId && p.companyId !== companyId) return false;
      if (clientId && !p.clientIds.includes(clientId)) return false;
      if (drive === "made" && !p.driveFolderId) return false;
      if (drive === "missing" && p.driveFolderId) return false;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.address.toLowerCase().includes(q) &&
        !p.maharera.toLowerCase().includes(q)
      )
        return false;
      if (projectFilter) {
        const w = propertyWork(db, p.id, notInvoicedView, projectFilter);
        return w.projects.length > 0;
      }
      return !notInvoicedView || uninvoiced.has(p.id);
    });
  }, [db, query, companyId, clientId, drive, projectFilter, notInvoicedView, uninvoiced]);

  // The months some property's project starts in, plus this month and next so
  // the near term is always offered, newest first. Each carries how many
  // properties have a project starting then.
  const monthOptions = useMemo(() => {
    const byMonth = new Map<string, Set<string>>();
    for (const p of db.projects) {
      if (!p.propertyId || !p.startDate) continue;
      const m = monthOf(p.startDate);
      const set = byMonth.get(m) ?? new Set<string>();
      set.add(p.propertyId);
      byMonth.set(m, set);
    }
    const thisMonth = monthOf(todayISO());
    const months = new Set([thisMonth, addMonths(thisMonth, 1), ...byMonth.keys()]);
    return [...months]
      .sort()
      .reverse()
      .map((m) => ({ value: m, count: byMonth.get(m)?.size ?? 0 }));
  }, [db.projects]);

  // Only contacts linked to some property, narrowed to the company if one is picked.
  const clientOptions = useMemo(() => {
    const linked = new Set(
      db.properties
        .filter((p) => !companyId || p.companyId === companyId)
        .flatMap((p) => p.clientIds),
    );
    const companyName = new Map(db.companies.map((c) => [c.id, c.name]));
    return db.clients
      .filter((c) => linked.has(c.id))
      .sort((a, b) => a.fullName.localeCompare(b.fullName))
      .map((c) => ({ value: c.id, label: c.fullName, hint: companyName.get(c.companyId) }));
  }, [db.properties, db.clients, db.companies, companyId]);

  /** A client belongs to one company, so changing it drops a mismatch. */
  const pickCompany = (id: string) => {
    setCompanyId(id);
    const client = db.clients.find((c) => c.id === clientId);
    if (id && client && client.companyId !== id) setClientId("");
  };

  const filtering =
    !!query.trim() || !!companyId || !!clientId || !!startMonth || !!projectStatus || !!drive;

  const clearFilters = () => {
    setQuery("");
    setCompanyId("");
    setClientId("");
    setStartMonth("");
    setProjectStatus("");
    setDrive("");
  };

  // "an Active project starting in December 2026", for the line under the filters.
  const projectPhrase = projectFilter
    ? `${withArticle(projectStatus ? `${projectStatus} project` : "project")}${
        startMonth ? ` starting in ${formatMonth(startMonth)}` : ""
      }`
    : "";

  const open = openId ? db.properties.find((p) => p.id === openId) : undefined;
  const withDrive = db.properties.filter((p) => p.driveFolderId).length;
  const tabTotal = notInvoicedView ? uninvoiced.size : db.properties.length;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Real Estate Properties"
        icon={<IconProperty size={20} />}
        subtitle="Projects on the ground — their unit mix, their RERA number and their media folders"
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
              <IconPlus size={15} /> Add property
            </Button>
          ) : null
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Properties"
          value={db.properties.length}
          tone="brand"
          icon={<IconProperty size={17} />}
        />
        <StatTile
          label="Unit configurations"
          value={db.properties.reduce((s, p) => s + p.configs.length, 0)}
          tone="blue"
        />
        <StatTile
          label="Open inventory"
          value={db.properties.reduce(
            (s, p) => s + p.configs.filter((c) => c.status === "Open").length,
            0,
          )}
          tone="green"
        />
        <StatTile
          label="Drive folders made"
          value={`${withDrive}/${db.properties.length}`}
          tone="neutral"
          icon={<IconFolder size={17} />}
        />
      </div>

      {mayTrackBilling ? (
        <Tabs<"all" | "uninvoiced">
          active={view}
          onChange={setView}
          tabs={[
            {
              id: "all",
              label: "All properties",
              icon: <IconProperty size={14} />,
              count: db.properties.length,
            },
            {
              id: "uninvoiced",
              label: "Not invoiced",
              icon: <IconInvoice size={14} />,
              count: uninvoiced.size,
            },
          ]}
        />
      ) : null}

      {notInvoicedView ? (
        <p className="-mt-2 text-[12px] text-ink-faint">
          Properties with a project or individual task that no invoice is linked to yet (cancelled
          projects left out). Open a card to see which.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          className="max-w-md flex-1"
          placeholder="Search by name, address or MahaRERA…"
          value={query}
          active={!!query.trim()}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="w-60">
          <SearchSelect
            allowClear
            options={db.companies.map((c) => ({ value: c.id, label: c.name }))}
            value={companyId}
            active={!!companyId}
            onChange={pickCompany}
            placeholder="Any company"
          />
        </div>
        <Select
          className="w-auto min-w-52"
          value={startMonth}
          active={!!startMonth}
          onChange={(e) => setStartMonth(e.target.value)}
          aria-label="Project start month"
        >
          <option value="">Any project start month</option>
          {monthOptions.map((m) => (
            <option key={m.value} value={m.value}>
              Starts {formatMonth(m.value)} ({m.count})
            </option>
          ))}
        </Select>
        <Select
          className="w-auto min-w-52"
          value={projectStatus}
          active={!!projectStatus}
          onChange={(e) => setProjectStatus(e.target.value as ProjectStatus | "")}
          aria-label="Project status"
        >
          <option value="">Any project status</option>
          {PROJECT_STATUSES.map((s) => (
            <option key={s} value={s}>
              Has {withArticle(s)} project
            </option>
          ))}
        </Select>
        {canSeeClients(user) ? (
          <div className="w-56">
            <SearchSelect
              allowClear
              options={clientOptions}
              value={clientId}
              active={!!clientId}
              onChange={setClientId}
              placeholder="Any client"
            />
          </div>
        ) : null}
        <Select
          className="w-auto min-w-44"
          value={drive}
          active={!!drive}
          onChange={(e) => setDrive(e.target.value as DriveFilter)}
          aria-label="Drive folder"
        >
          <option value="">Any Drive folder</option>
          <option value="made">Drive folder made</option>
          <option value="missing">No Drive folder yet</option>
        </Select>
        {filtering ? (
          <>
            <button
              onClick={clearFilters}
              className="inline-flex h-9.5 items-center gap-1.5 rounded-[10px] border border-line bg-surface-2 px-3 text-[12px] text-ink-muted hover:text-ink"
            >
              <IconFilter size={13} /> Clear
            </button>
            <span className="text-[12px] text-ink-faint">
              {filtered.length} of {tabTotal}
            </span>
          </>
        ) : null}
      </div>

      {projectFilter ? (
        <p className="-mt-2 text-[12px] text-ink-faint">
          Properties with {projectPhrase}
          {notInvoicedView ? " that no invoice is linked to yet" : ""}. Each card lists only
          those projects.
        </p>
      ) : null}

      {noCompanies ? (
        <Card>
          <EmptyState
            icon={<IconCrane size={30} />}
            title="No companies yet"
            body="A property belongs to a company and a client, so start with the company."
            action={
              <Link href="/companies">
                <Button variant="primary">Go to Companies</Button>
              </Link>
            }
          />
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          {filtering ? (
            <EmptyState
              icon={<IconProperty size={30} />}
              title="No properties match"
              body="Nothing fits these filters. Try another month or status, or clear them."
              action={<Button onClick={clearFilters}>Clear filters</Button>}
            />
          ) : (
            <EmptyState
              icon={<IconProperty size={30} />}
              title={notInvoicedView ? "Everything is invoiced" : "No properties match"}
              body={
                notInvoicedView
                  ? "Every project and individual task on these properties has an invoice linked."
                  : "Add the towers, plots and townships you are marketing."
              }
            />
          )}
        </Card>
      ) : (
        <Paged
          items={filtered}
          noun="properties"
          resetKey={[view, query, companyId, clientId, startMonth, projectStatus, drive].join("|")}
        >
          {(rows) => (
            <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
              {rows.map((p) => {
                const company = companyById(p.companyId);
                const contacts = contactNames(p, clientById);
                const open = p.configs.filter((c) => c.status === "Open").length;
                return (
                  <Card key={p.id} className="flex flex-col p-4">
                    <div className="flex items-start gap-2.5">
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-brand/15 text-brand-ink">
                        <IconProperty size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <button
                          onClick={() => setOpenId(p.id)}
                          className="block max-w-full truncate text-left text-[14px] font-semibold text-ink hover:text-brand-bright"
                        >
                          {p.name}
                        </button>
                        <p className="truncate text-[11px] text-ink-faint">
                          {company?.name ?? "Unknown company"}
                        </p>
                      </div>
                      {p.driveFolderId ? (
                        <a
                          href={p.driveFolderUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Open the Drive folder"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface-2 text-ink-muted hover:text-ink"
                        >
                          <IconFolder size={14} />
                        </a>
                      ) : null}
                    </div>

                    {canSeeClients(currentUser!) ? (
                      <p
                        className="mt-3 flex items-center gap-1.5 text-[12px] text-ink-muted"
                        title={contacts.join(", ")}
                      >
                        <IconContact size={13} className="shrink-0" />
                        <span className="truncate">
                          {contacts.length ? contacts.join(", ") : "No client linked"}
                        </span>
                      </p>
                    ) : null}

                    {p.configs.length ? (
                      <ul className="mt-2.5 flex flex-wrap gap-1.5">
                        {p.configs.slice(0, 4).map((c) => (
                          <Badge key={c.id} className={CONFIG_STATUS_STYLE[c.status]}>
                            {c.config}
                          </Badge>
                        ))}
                        {p.configs.length > 4 ? (
                          <Badge>+{p.configs.length - 4} more</Badge>
                        ) : null}
                      </ul>
                    ) : (
                      <p className="mt-2.5 text-[12px] text-ink-faint">No unit mix entered.</p>
                    )}

                    {/* Opening it grows this card only: the grid aligns cards to the top. */}
                    <div className="mt-3 border-t border-line-soft pt-3">
                      <PropertyWorkToggle
                        propertyId={p.id}
                        onlyUninvoiced={notInvoicedView}
                        projectFilter={projectFilter}
                      />
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-soft pt-3">
                      <Badge>{open} open</Badge>
                      {p.maharera ? <Badge>RERA {p.maharera}</Badge> : null}
                      <div className="ml-auto flex gap-1">
                        {mayManage ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setEditing(p);
                              setFormOpen(true);
                            }}
                          >
                            <IconEdit size={13} />
                          </Button>
                        ) : null}
                        {canDeleteCrm(user) ? (
                          <Button size="sm" variant="danger" onClick={() => setDeleting(p)}>
                            <IconTrash size={13} />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </Paged>
      )}

      {formOpen ? (
        <PropertyFormModal
          property={editing}
          defaultCompanyId={companyId}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
        />
      ) : null}

      {open ? <PropertyDrawer property={open} onClose={() => setOpenId(null)} /> : null}

      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && deleteProperty(deleting.id)}
        title={`Delete ${deleting?.name ?? "this property"}?`}
        body="The record and its unit mix go. Files already on Google Drive are left untouched."
        confirmLabel="Delete property"
      />
    </div>
  );
}

/** A property's contacts by name, in the order they were listed. */
function contactNames(
  property: Property,
  clientById: (id: string | null | undefined) => { fullName: string } | undefined,
) {
  return property.clientIds
    .map((id) => clientById(id)?.fullName)
    .filter((n): n is string => !!n);
}

/* --------------------------------------------------------------- drawer */

type Pane = "details" | "collab";

function PropertyDrawer({
  property,
  onClose,
}: {
  property: Property;
  onClose: () => void;
}) {
  const { currentUser, companyById, clientById, userById, showToast, saveDriveFolders } =
    useStore();
  const user = currentUser!;
  const [pane, setPane] = useState<Pane>("details");
  const [creating, setCreating] = useState(false);

  const company = companyById(property.companyId);
  const client = clientById(property.clientId);
  const contacts = contactNames(property, clientById);
  const made = !!property.driveFolderId;

  const createDirectory = async () => {
    setCreating(true);
    try {
      const res = await fetch("/api/drive/property-folders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ propertyId: property.id }),
      });
      const body = (await res.json()) as DriveResult & { error?: string };
      if (!res.ok) {
        showToast(body.error ?? "Couldn't create the folders.");
        return;
      }
      saveDriveFolders(property.id, body);
      showToast("Drive folders ready.", "success");
    } catch {
      showToast("Couldn't reach Google Drive.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={property.name}
      subtitle={
        canSeeClients(user)
          ? `${company?.name ?? "Unknown company"} · ${
              contacts.length ? contacts.join(", ") : "No client linked"
            }`
          : (company?.name ?? "Unknown company")
      }
      headerExtra={
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Badge>{property.configs.length} configurations</Badge>
          {property.maharera ? <Badge>MahaRERA {property.maharera}</Badge> : null}
          {made ? (
            <Badge className="border-st-approved/30 bg-st-approved/15 text-st-approved">
              Drive ready
            </Badge>
          ) : null}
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
            {property.description ? (
              <p className="text-[13px] leading-relaxed text-ink-muted">
                {property.description}
              </p>
            ) : null}

            <Card className="p-4">
              <dl className="grid gap-2.5 text-[12px] sm:grid-cols-2">
                <div>
                  <dt className="text-[11px] text-ink-faint">Address</dt>
                  <dd className="mt-0.5 break-words text-ink">{property.address || "—"}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-faint">Map</dt>
                  <dd className="mt-0.5">
                    {property.mapsUrl ? (
                      <a
                        href={property.mapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-brand-bright hover:underline"
                      >
                        Open in Google Maps <IconExternal size={12} />
                      </a>
                    ) : (
                      <span className="text-ink">—</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-faint">Added by</dt>
                  <dd className="mt-0.5 break-words text-ink">
                    {userById(property.createdBy)?.fullName ?? "Unknown"} —{" "}
                    {formatDate(property.createdAt)}
                  </dd>
                </div>
              </dl>
            </Card>

            <section>
              <h3 className="mb-2 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                Project configuration
              </h3>
              {property.configs.length === 0 ? (
                <p className="text-[12px] text-ink-faint">No unit mix entered yet.</p>
              ) : (
                <div className="overflow-hidden rounded-card border border-line">
                  <table className="w-full text-[12px]">
                    <thead className="bg-surface-2 text-ink-faint">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">Config</th>
                        <th className="px-3 py-2 text-right font-medium">Sq.ft</th>
                        <th className="px-3 py-2 text-right font-medium">Price</th>
                        <th className="px-3 py-2 text-left font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {property.configs.map((c) => (
                        <tr key={c.id} className="border-t border-line-soft">
                          <td className="px-3 py-2 text-ink">{c.config}</td>
                          <td className="px-3 py-2 text-right font-mono text-ink-muted">
                            {c.sqFt ? c.sqFt.toLocaleString("en-IN") : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-ink-muted">
                            {c.price ? formatINR(c.price) : "—"}
                          </td>
                          <td className="px-3 py-2">
                            <Badge className={CONFIG_STATUS_STYLE[c.status]}>{c.status}</Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                  Media on Google Drive
                </h3>
                {canManageCrm(user) ? (
                  <Button
                    size="sm"
                    variant={made ? "secondary" : "primary"}
                    disabled={creating}
                    onClick={createDirectory}
                  >
                    {creating ? <ButtonLoader /> : <IconFolder size={13} />}
                    {creating
                      ? "Creating…"
                      : made
                        ? "Re-check folders"
                        : "Create Directory"}
                  </Button>
                ) : null}
              </div>

              {made ? (
                <ul className="flex flex-col gap-1.5">
                  <li>
                    <a
                      href={property.driveFolderUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-2 rounded-lg border border-line-soft bg-surface-2 px-3 py-2 text-[12px] font-medium text-ink hover:border-brand-bright/40"
                    >
                      <IconFolder size={14} /> {property.name}
                      <IconExternal size={12} className="ml-auto text-ink-faint" />
                    </a>
                  </li>
                  {property.folders.map((f) => (
                    <li key={f.id} className="pl-5">
                      <a
                        href={f.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 rounded-lg border border-line-soft bg-surface-2 px-3 py-2 text-[12px] text-ink-muted hover:border-brand-bright/40 hover:text-ink"
                      >
                        <IconFolder size={14} /> {f.name}
                        <IconExternal size={12} className="ml-auto text-ink-faint" />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="rounded-card border border-dashed border-line bg-surface-2 px-3 py-4 text-[12px] text-ink-faint">
                  Nothing on Drive yet. Creating the directory makes
                  <span className="text-ink-muted">
                    {" "}
                    Clients / {company?.name ?? "Company"} /{" "}
                    {canSeeClients(user) ? (client?.fullName ?? "Unassigned client") : "Client"} /{" "}
                    {property.name}{" "}
                  </span>
                  with {PROPERTY_MEDIA_FOLDERS.join(", ")} inside, then everyone uploads
                  straight into it.
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            <CollabPanel entityType="property" entityId={property.id} />
            <PropertyProjectsLog propertyId={property.id} />
          </div>
        )}
      </div>
    </Drawer>
  );
}

/**
 * The projects running on this property, each with its own comments and
 * minutes, so the property's tab reads as the whole conversation about it.
 * Only projects the viewer can see are in the store, so nobody is shown a
 * thread they could not open on the project itself.
 */
function PropertyProjectsLog({ propertyId }: { propertyId: string }) {
  const { db, watchCollab } = useStore();
  const [openIds, setOpenIds] = useState<string[]>([]);

  const projects = useMemo(
    () =>
      db.projects
        .filter((p) => p.propertyId === propertyId)
        .sort((a, b) => b.startDate.localeCompare(a.startDate)),
    [db.projects, propertyId],
  );

  // The counts beside each project; comments are only read for records on screen.
  const projectIds = projects.map((p) => p.id).join(",");
  useEffect(
    () => watchCollab(projectIds ? projectIds.split(",") : []),
    [watchCollab, projectIds],
  );

  const counts = useMemo(() => {
    const comments = new Map<string, number>();
    const minutes = new Map<string, number>();
    for (const c of db.comments) {
      if (c.entityType === "project") comments.set(c.entityId, (comments.get(c.entityId) ?? 0) + 1);
    }
    for (const m of db.minutes) {
      if (m.entityType === "project") minutes.set(m.entityId, (minutes.get(m.entityId) ?? 0) + 1);
    }
    return { comments, minutes };
  }, [db.comments, db.minutes]);

  const toggle = (id: string) =>
    setOpenIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <section className="border-t border-line-soft pt-5">
      <h3 className="mb-2 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
        Projects on this property ({projects.length})
      </h3>
      {projects.length === 0 ? (
        <p className="text-[12px] text-ink-faint">
          No project you can see is linked to this property yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {projects.map((p) => {
            const open = openIds.includes(p.id);
            return (
              <li key={p.id} className="rounded-card border border-line-soft bg-surface-2">
                <div className="flex items-center gap-2 px-3 py-2.5">
                  <button
                    onClick={() => toggle(p.id)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {open ? (
                      <IconChevronDown size={14} className="shrink-0 text-ink-faint" />
                    ) : (
                      <IconChevronRight size={14} className="shrink-0 text-ink-faint" />
                    )}
                    <span className="truncate text-[13px] font-medium text-ink">{p.name}</span>
                  </button>
                  <span
                    className="inline-flex items-center gap-1 text-[11px] text-ink-faint"
                    title="Comments"
                  >
                    <IconComment size={12} /> {counts.comments.get(p.id) ?? 0}
                  </span>
                  <span
                    className="inline-flex items-center gap-1 text-[11px] text-ink-faint"
                    title="Minutes of Meeting"
                  >
                    <IconMinutes size={12} /> {counts.minutes.get(p.id) ?? 0}
                  </span>
                  <Link
                    href={`/projects/${p.id}`}
                    title="Open the project"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:text-ink"
                  >
                    <IconExternal size={12} />
                  </Link>
                </div>
                {open ? (
                  <div className="border-t border-line-soft px-3 py-3">
                    <CollabPanel entityType="project" entityId={p.id} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ----------------------------------------------------------------- form */

const blankConfig = (): PropertyConfig => ({
  id: crypto.randomUUID(),
  config: "",
  sqFt: 0,
  price: 0,
  status: "Open",
});

/**
 * A contact typed into the property form instead of picked. Created under the
 * property's company on save, then linked to the property after any picked
 * ones. The rest of their record is filled in from Clients.
 */
interface NewContact {
  key: string;
  fullName: string;
  designation: string;
  mobile: string;
  email: string;
}

const blankContact = (): NewContact => ({
  key: crypto.randomUUID(),
  fullName: "",
  designation: "",
  mobile: "",
  email: "",
});

function PropertyFormModal({
  property,
  defaultCompanyId,
  onClose,
}: {
  property: Property | null;
  defaultCompanyId: string;
  onClose: () => void;
}) {
  const { db, createProperty, updateProperty, createCompany, createClient } = useStore();
  const [newCompany, setNewCompany] = useState<QuickCompany | null>(null);
  const [newContacts, setNewContacts] = useState<NewContact[]>([]);
  const [form, setForm] = useState<PropertyInput>({
    companyId: property?.companyId ?? defaultCompanyId ?? "",
    clientId: property?.clientId ?? null,
    clientIds: property?.clientIds ?? [],
    name: property?.name ?? "",
    description: property?.description ?? "",
    address: property?.address ?? "",
    mapsUrl: property?.mapsUrl ?? "",
    maharera: property?.maharera ?? "",
    configs: property?.configs ?? [],
  });
  const [touched, setTouched] = useState(false);

  const set = <K extends keyof PropertyInput>(key: K, value: PropertyInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  // The client list narrows to the chosen company, as the deck shows.
  const clientOptions = db.clients
    .filter((c) => c.companyId === form.companyId)
    .map((c) => ({ value: c.id, label: c.fullName, hint: c.designation }));

  const setConfig = (id: string, patch: Partial<PropertyConfig>) =>
    set(
      "configs",
      form.configs.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    );

  const setContact = (key: string, patch: Partial<NewContact>) =>
    setNewContacts((list) => list.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  const badConfig = form.configs.some((c) => !c.config.trim());
  const contactMissingName = newContacts.some((c) => !c.fullName.trim());
  const companyOk = newCompany
    ? quickCompanyValid(newCompany, db.companies)
    : !!form.companyId;
  const hasCompany = !!newCompany || !!form.companyId;
  const valid = companyOk && form.name.trim() && !badConfig && !contactMissingName;

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={property ? "Edit property" : "Add property"}
      subtitle="Linked to a company and its contacts, with its unit mix as line items"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              setTouched(true);
              if (!valid) return;
              // commit() runs these in order: company, then its new contacts,
              // then the property that points at both.
              const companyId = newCompany
                ? createCompany(quickCompanyInput(newCompany)).id
                : form.companyId;
              const added = newContacts.map(
                (c) =>
                  createClient({
                    companyId,
                    fullName: c.fullName.trim(),
                    designation: c.designation.trim(),
                    mobile: c.mobile.trim(),
                    whatsapp: "",
                    email: c.email.trim(),
                    role: null,
                    status: "active",
                  }).id,
              );
              const payload: PropertyInput = {
                ...form,
                companyId,
                clientIds: [...form.clientIds, ...added],
                name: form.name.trim(),
                configs: form.configs.map((c) => ({ ...c, config: c.config.trim() })),
              };
              if (property) updateProperty(property.id, payload);
              else createProperty(payload);
              onClose();
            }}
          >
            {property ? "Save changes" : "Add property"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {newCompany ? (
          <QuickCompanyFields
            value={newCompany}
            onChange={setNewCompany}
            onCancel={() => setNewCompany(null)}
            companies={db.companies}
            touched={touched}
          />
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          {newCompany ? null : (
            <Field
              label="Company"
              required
              error={touched && !form.companyId ? "Pick the developer." : undefined}
            >
              <SearchSelect
                options={db.companies.map((c) => ({ value: c.id, label: c.name, hint: c.city }))}
                value={form.companyId}
                onChange={(v) =>
                  setForm((f) => ({
                    ...f,
                    companyId: v,
                    // The old contacts belong to the old company.
                    clientId: null,
                    clientIds: [],
                  }))
                }
                placeholder="Select a company"
              />
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setNewCompany(blankQuickCompany());
                    // A new company has no contacts on record yet.
                    setForm((f) => ({ ...f, clientId: null, clientIds: [] }));
                  }}
                >
                  <IconPlus size={13} /> New company
                </Button>
              </div>
            </Field>
          )}
          <Field
            label="Clients"
            className={newCompany ? "sm:col-span-2" : undefined}
            error={
              touched && contactMissingName ? "Every new client needs a full name." : undefined
            }
            hint={
              newCompany
                ? "A new company has no contacts yet. Add them below."
                : form.companyId
                  ? "Only this company's contacts are listed. The first one names the Drive folder."
                  : "Pick a company first."
            }
          >
            {newCompany ? null : (
              <MultiSelect
                disabled={!form.companyId}
                options={clientOptions}
                value={form.clientIds}
                onChange={(v) => set("clientIds", v)}
                placeholder="Search contacts…"
                emptyLabel="Nobody linked yet"
              />
            )}
            {newContacts.map((c) => (
              <div
                key={c.key}
                className="flex items-start gap-2 rounded-card border border-line-soft bg-surface-2 p-2.5"
              >
                <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                  <Input
                    autoFocus
                    value={c.fullName}
                    onChange={(e) => setContact(c.key, { fullName: e.target.value })}
                    placeholder="Full name *"
                    aria-label="Full name"
                  />
                  <Input
                    value={c.designation}
                    onChange={(e) => setContact(c.key, { designation: e.target.value })}
                    placeholder="Designation"
                    aria-label="Designation"
                  />
                  <Input
                    value={c.mobile}
                    onChange={(e) => setContact(c.key, { mobile: e.target.value })}
                    placeholder="Mobile"
                    aria-label="Mobile"
                  />
                  <Input
                    type="email"
                    value={c.email}
                    onChange={(e) => setContact(c.key, { email: e.target.value })}
                    placeholder="Email"
                    aria-label="Email"
                  />
                </div>
                <Button
                  variant="ghost"
                  aria-label="Remove client"
                  onClick={() =>
                    setNewContacts((list) => list.filter((x) => x.key !== c.key))
                  }
                >
                  <IconTrash size={14} />
                </Button>
              </div>
            ))}
            <div>
              <Button
                size="sm"
                variant="ghost"
                disabled={!hasCompany}
                onClick={() => setNewContacts((list) => [...list, blankContact()])}
              >
                <IconPlus size={13} /> New client
              </Button>
            </div>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Property name"
            required
            error={touched && !form.name.trim() ? "Required." : undefined}
          >
            <Input
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. Anant Skyline, Phase 2"
            />
          </Field>
          <Field label="MahaRERA number">
            <Input
              value={form.maharera}
              onChange={(e) => set("maharera", e.target.value)}
              placeholder="P51700012345"
            />
          </Field>
        </div>

        <Field label="Description">
          <Textarea
            rows={2}
            value={form.description}
            onChange={(e) => set("description", e.target.value)}
            placeholder="Positioning, USPs, anything the creative team should know…"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Address">
            <Textarea
              rows={2}
              value={form.address}
              onChange={(e) => set("address", e.target.value)}
              placeholder="Site address as written on the hoarding"
            />
          </Field>
          <Field label="Google Maps URL">
            <Input
              value={form.mapsUrl}
              onChange={(e) => set("mapsUrl", e.target.value)}
              placeholder="https://maps.app.goo.gl/…"
            />
          </Field>
        </div>

        <Field
          label="Project configuration"
          hint="One row per unit type. Status marks whether inventory is still open."
          error={touched && badConfig ? "Every row needs a configuration name." : undefined}
        >
          <div className="flex flex-col gap-2">
            {form.configs.map((c) => (
              <div
                key={c.id}
                className="grid gap-2 rounded-card border border-line-soft bg-surface-2 p-2.5 sm:grid-cols-[1.4fr_1fr_1.2fr_1fr_auto]"
              >
                <Input
                  value={c.config}
                  onChange={(e) => setConfig(c.id, { config: e.target.value })}
                  placeholder="2 BHK"
                  aria-label="Configuration"
                />
                <Input
                  type="number"
                  min="0"
                  value={c.sqFt || ""}
                  onChange={(e) => setConfig(c.id, { sqFt: Number(e.target.value) || 0 })}
                  placeholder="Sq.ft"
                  aria-label="Square feet"
                />
                <Input
                  type="number"
                  min="0"
                  value={c.price || ""}
                  onChange={(e) => setConfig(c.id, { price: Number(e.target.value) || 0 })}
                  placeholder="Price ₹"
                  aria-label="Price"
                />
                <Select
                  value={c.status}
                  onChange={(e) =>
                    setConfig(c.id, { status: e.target.value as ConfigStatus })
                  }
                  aria-label="Status"
                >
                  {CONFIG_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="ghost"
                  aria-label="Remove row"
                  onClick={() =>
                    set(
                      "configs",
                      form.configs.filter((x) => x.id !== c.id),
                    )
                  }
                >
                  <IconTrash size={14} />
                </Button>
              </div>
            ))}
            <div>
              <Button size="sm" onClick={() => set("configs", [...form.configs, blankConfig()])}>
                <IconPlus size={14} /> Add row
              </Button>
            </div>
          </div>
        </Field>
      </div>
    </Modal>
  );
}

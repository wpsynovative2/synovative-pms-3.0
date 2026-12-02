"use client";

import { useRef, useState } from "react";
import { LEVEL_STYLE } from "@/components/three-d/task-group-card";
import { IconCheck, IconChevronDown, IconChevronRight } from "@/components/ui/icons";
import { Paged } from "@/components/ui/paged";
import { Popover } from "@/components/ui/popover";
import { Button, CONTROL_ACTIVE, Card, ProgressBar, Select, cx } from "@/components/ui/primitives";
import {
  INVOICE_GROUP_BY,
  formatMoney,
  invoiceStatusLabel,
  type InvoiceGroup,
  type InvoiceGroupBy,
  type InvoiceGroupKey,
} from "@/lib/invoices";
import type { Invoice } from "@/lib/types";

/*
 * Grouping a list of invoices, shared by the Invoices tab and the four lists
 * under Follow-ups: the two controls, which groups are open, and the cards.
 */

export function useInvoiceGrouping() {
  const [groupBy, setGroupBy] = useState<InvoiceGroupBy>("none");
  // The statuses to group by. One grouping at a time: picking these clears
  // Group by, and the other way round.
  const [statuses, setStatuses] = useState<string[]>([]);
  // Groups start closed, so a long list reads as its groups first (as 3D does).
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const by: InvoiceGroupKey | null = statuses.length ? "status" : groupBy !== "none" ? groupBy : null;

  return {
    /** Which grouping is on, if any. */
    by,
    groupBy,
    statuses,
    open,
    setOpen: (keys: string[]) => setOpen(new Set(keys)),
    toggle: (key: string) =>
      setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    pickGroupBy: (next: InvoiceGroupBy) => {
      setGroupBy(next);
      setStatuses([]);
      setOpen(new Set());
    },
    pickStatuses: (next: string[]) => {
      setStatuses(next);
      if (next.length) setGroupBy("none");
      setOpen(new Set());
    },
    /** Grouped by status, only the ticked statuses are shown. */
    keeps: (i: { status: string }) => !statuses.length || statuses.includes(i.status),
  };
}

export type InvoiceGrouping = ReturnType<typeof useInvoiceGrouping>;

/** The two grouping controls, to sit among a list's filters. */
export function GroupingControls({
  grouping,
  statuses,
  counts,
}: {
  grouping: InvoiceGrouping;
  /** The statuses that can be grouped by, and how many on the list have each. */
  statuses: string[];
  counts: Map<string, number>;
}) {
  return (
    <>
      <div className="w-full sm:w-56">
        <Select
          value={grouping.groupBy}
          active={grouping.groupBy !== "none"}
          onChange={(e) => grouping.pickGroupBy(e.target.value as InvoiceGroupBy)}
          aria-label="Group by"
        >
          {INVOICE_GROUP_BY.map((g) => (
            <option key={g.id} value={g.id}>
              {g.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="w-full sm:w-56">
        <StatusGroupPicker
          statuses={statuses}
          counts={counts}
          value={grouping.statuses}
          onChange={grouping.pickStatuses}
        />
      </div>
    </>
  );
}

/* --------------------------------------------------------- group cards */

const GROUP_LEVEL_LABEL: Record<InvoiceGroupKey, string> = {
  display: "Display name",
  company: "Company",
  contact: "Primary contact",
  status: "Status",
};

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * Every group of a grouped list, each opening onto `children(rows)`. The groups
 * are paged, and so are the entries inside each.
 */
export function InvoiceGroups<T extends Invoice>({
  groups,
  grouping,
  entry = "invoice",
  resetKey = "",
  children,
}: {
  groups: InvoiceGroup<T>[];
  grouping: InvoiceGrouping;
  /** The filters in force: a change starts again from the first page. */
  resetKey?: string;
  /** What each entry is. Calls carry their invoice, so one can come up twice. */
  entry?: "invoice" | "call";
  children: (rows: T[]) => React.ReactNode;
}) {
  const { by } = grouping;
  if (!by) return null;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex justify-end gap-1.5">
        <Button size="sm" onClick={() => grouping.setOpen(groups.map((g) => g.key))}>
          Expand all
        </Button>
        <Button size="sm" onClick={() => grouping.setOpen([])}>
          Collapse all
        </Button>
      </div>
      <Paged
        items={groups}
        noun="groups"
        resetKey={`${resetKey}|${by}|${grouping.statuses.join()}`}
        className="gap-2.5"
      >
        {(shown) =>
          shown.map((g) => (
            <InvoiceGroupCard
              key={g.key}
              group={g}
              groupBy={by}
              entry={entry}
              open={grouping.open.has(g.key)}
              onToggle={() => grouping.toggle(g.key)}
            >
              <Paged
                items={g.invoices}
                noun={entry === "call" ? "calls" : "invoices"}
                resetKey={resetKey}
                pagerClassName="px-4 pb-3"
              >
                {children}
              </Paged>
            </InvoiceGroupCard>
          ))
        }
      </Paged>
    </div>
  );
}

/**
 * One group of invoices, laid out as a 3D project lays out its groups
 * (LEVEL_STYLE): a violet-edged card whose header names the group and carries
 * its sums, opening onto the group's own list. How much of the group's total
 * has come in is its progress bar.
 */
function InvoiceGroupCard({
  group,
  groupBy,
  entry,
  open,
  onToggle,
  children,
}: {
  group: InvoiceGroup<Invoice>;
  groupBy: InvoiceGroupKey;
  entry: "invoice" | "call";
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  // Each invoice counts once in the sums, however many calls it has here.
  const invoices = [...new Map(group.invoices.map((i) => [i.id, i])).values()];
  const billed = invoices.filter((i) => i.status !== "void");
  const total = billed.reduce((sum, i) => sum + i.total, 0);
  const due = billed.reduce((sum, i) => sum + i.balance, 0);
  const collected = total > 0 ? Math.round(((total - due) / total) * 100) : 0;
  const overdue = invoices.filter((i) => i.status === "overdue").length;
  const style = LEVEL_STYLE.group;

  return (
    <Card className={style.card}>
      <div className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3", style.header)}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-48 flex-1 items-center gap-2 text-left"
        >
          {open ? (
            <IconChevronDown size={15} className="shrink-0 text-ink-faint" />
          ) : (
            <IconChevronRight size={15} className="shrink-0 text-ink-faint" />
          )}
          <span className="flex shrink-0 items-center gap-1.5">
            <span className={cx("rounded-md px-1.5 py-0.5 text-[12px] font-semibold", style.chip)}>
              {group.invoices.length}
            </span>
            <span className={cx("text-[10px] font-semibold tracking-wide uppercase", style.label)}>
              {GROUP_LEVEL_LABEL[groupBy]}
            </span>
          </span>
          <span className="truncate text-sm font-semibold text-ink">{group.label}</span>
          <span className="shrink-0 text-[11px] text-ink-faint">
            {entry === "call"
              ? `${plural(group.invoices.length, "call")} on ${plural(invoices.length, "invoice")}`
              : plural(invoices.length, "invoice")}
            {overdue ? ` · ${overdue} overdue` : ""}
          </span>
        </button>

        <div className="flex w-36 flex-col gap-1">
          <ProgressBar value={collected} barClassName="bg-st-approved" />
          <span className="text-[10px] text-ink-faint">{collected}% collected</span>
        </div>

        {/* A fixed width, so the bars and figures line up from group to group. */}
        <dl className="grid w-40 grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-0.5 text-[10px]">
          <dt className="text-ink-faint">Total</dt>
          <dd className="text-right font-mono text-[11px] whitespace-nowrap text-ink-muted">
            {formatMoney(total)}
          </dd>
          <dt className="text-ink-faint">Due</dt>
          <dd
            className={cx(
              "text-right font-mono text-[11px] whitespace-nowrap",
              due > 0 ? "font-medium text-ink" : "text-ink-faint",
            )}
          >
            {formatMoney(due)}
          </dd>
        </dl>
      </div>

      {open ? <div className="border-t border-line-soft">{children}</div> : null}
    </Card>
  );
}

/* --------------------------------------------------- group by status */

/**
 * Group by status: tick the statuses to group by, and the list shows one
 * group per ticked status, holding only those invoices. None ticked means
 * no status grouping. One grouping applies at a time (useInvoiceGrouping).
 */
function StatusGroupPicker({
  statuses,
  counts,
  value,
  onChange,
}: {
  statuses: string[];
  counts: Map<string, number>;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLButtonElement>(null);
  const label =
    value.length === 0
      ? "Group by status"
      : value.length === 1
        ? `By status: ${invoiceStatusLabel(value[0])}`
        : `By status: ${value.length} statuses`;
  const toggle = (s: string) => onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s]);

  return (
    <>
      <button
        ref={boxRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cx(
          "flex h-9.5 w-full items-center justify-between gap-2 rounded-[10px] border px-3 text-left text-[13px] text-ink",
          "focus:border-brand-bright focus:ring-2 focus:ring-brand-bright/25 focus:outline-none",
          value.length ? CONTROL_ACTIVE : "border-line bg-surface-2",
        )}
      >
        <span className="truncate">{label}</span>
        <IconChevronDown size={14} className="shrink-0 text-ink-faint" />
      </button>
      <Popover anchorRef={boxRef} open={open} onClose={() => setOpen(false)} maxHeight={340} className="w-60 rounded-[10px] p-1">
        <div role="listbox" aria-multiselectable="true">
          {statuses.map((s) => {
            const on = value.includes(s);
            return (
              <button
                key={s}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => toggle(s)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-surface-2"
              >
                <span
                  className={cx(
                    "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                    on ? "border-brand-bright bg-brand text-on-brand" : "border-line bg-surface",
                  )}
                >
                  {on ? <IconCheck size={11} /> : null}
                </span>
                <span className="flex-1">{invoiceStatusLabel(s)}</span>
                <span className="text-[11px] text-ink-faint">{counts.get(s) ?? 0}</span>
              </button>
            );
          })}
        </div>
        {value.length ? (
          <button
            type="button"
            onClick={() => onChange([])}
            className="mt-1 w-full border-t border-line-soft px-2.5 pt-2 pb-1 text-left text-[12px] text-ink-faint hover:text-ink"
          >
            Clear — no status grouping
          </button>
        ) : null}
      </Popover>
    </>
  );
}

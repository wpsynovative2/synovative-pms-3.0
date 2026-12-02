"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  IconBell,
  IconCheck,
  IconClock,
  IconSend,
  IconChip,
  IconInvoice,
  IconGlobe,
  IconSparkle,
  IconTasks,
  IconWallet,
  IconWarning,
} from "@/components/ui/icons";
import { Loader } from "@/components/ui/loader";
import { DEFAULT_PAGE_SIZE, Pager, type PageSize } from "@/components/ui/paged";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Select,
  StatTile,
  cx,
} from "@/components/ui/primitives";
import { formatDateTime, relativeTime } from "@/lib/calendar";
import { useStore } from "@/lib/store";
import type { AppNotification, NotificationType } from "@/lib/types";

const TYPE_LABEL: Record<NotificationType, string> = {
  task_assigned: "Task assigned",
  task_submitted: "Task submitted",
  review_decision: "Review decision",
  remark_added: "Remark added",
  expense_added: "Expense added",
  expense_reviewed: "Expense reviewed",
  due_soon: "Due soon",
  overdue: "Overdue",
  timer_autostop: "Timer auto-stopped",
  content_allotted: "Content allotted",
  website_renewal: "Website renewal",
  inventory_assigned: "Workstation",
  invoice_follow_up: "Payment follow-up",
};

const TYPE_ICON: Record<NotificationType, React.ReactNode> = {
  task_assigned: <IconTasks size={15} />,
  task_submitted: <IconSend size={15} />,
  review_decision: <IconCheck size={15} />,
  remark_added: <IconBell size={15} />,
  expense_added: <IconWallet size={15} />,
  expense_reviewed: <IconWallet size={15} />,
  due_soon: <IconClock size={15} />,
  overdue: <IconWarning size={15} />,
  timer_autostop: <IconClock size={15} />,
  content_allotted: <IconSparkle size={15} />,
  website_renewal: <IconGlobe size={15} />,
  inventory_assigned: <IconChip size={15} />,
  invoice_follow_up: <IconInvoice size={15} />,
};

const TYPE_TONE: Record<NotificationType, string> = {
  task_assigned: "bg-brand/15 text-brand-ink",
  task_submitted: "bg-st-submitted/15 text-st-submitted",
  review_decision: "bg-st-approved/15 text-st-approved",
  remark_added: "bg-st-inprogress/15 text-st-inprogress",
  expense_added: "bg-st-submitted/15 text-st-submitted",
  expense_reviewed: "bg-st-approved/15 text-st-approved",
  due_soon: "bg-st-submitted/15 text-st-submitted",
  overdue: "bg-st-rejected/15 text-st-rejected",
  timer_autostop: "bg-st-changes/15 text-st-changes",
  content_allotted: "bg-brand/15 text-brand-ink",
  website_renewal: "bg-st-submitted/15 text-st-submitted",
  inventory_assigned: "bg-brand/15 text-brand-ink",
  invoice_follow_up: "bg-st-submitted/15 text-st-submitted",
};

const TYPES = Object.keys(TYPE_LABEL) as NotificationType[];

interface Inbox {
  rows: AppNotification[];
  /** How many match the filters, and how many there are in all. */
  total: number;
  everything: number;
}

/**
 * §17 — in-app only: list, filter, mark as read. The list is read from the
 * database a page at a time; the store only holds the newest, for the bell.
 */
export default function NotificationsPage() {
  const { db, markNotificationRead, markAllNotificationsRead, notificationPage } = useStore();
  const router = useRouter();

  const [readFilter, setReadFilter] = useState<"all" | "unread" | "read">("all");
  const [typeFilter, setTypeFilter] = useState<NotificationType | "all">("all");

  const [page, setPage] = useState(0);
  const [size, setSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [failed, setFailed] = useState(false);

  // Read again when one arrives, or is marked read from the bell.
  const newest = db.notifications[0]?.id;
  const unread = db.unreadNotifications;
  useEffect(() => {
    let live = true;
    const unfiltered = readFilter === "all" && typeFilter === "all";
    Promise.all([
      notificationPage({ page, size, read: readFilter, type: typeFilter }),
      unfiltered ? null : notificationPage({ page: 0, size: 1, read: "all", type: "all" }),
    ])
      .then(([list, all]) => {
        if (!live) return;
        // The page has gone, along with the notifications that were on it.
        if (list.rows.length === 0 && page > 0) return setPage(0);
        setInbox({ ...list, everything: (all ?? list).total });
        setFailed(false);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [notificationPage, page, size, readFilter, typeFilter, newest, unread]);

  const total = inbox?.everything ?? 0;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Notifications"
        icon={<IconBell size={20} />}
        subtitle="In-app only — everything that needs your attention"
        actions={
          unread > 0 ? (
            <Button onClick={markAllNotificationsRead}>
              <IconCheck size={14} /> Mark all read
            </Button>
          ) : null
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Total" value={inbox ? total : "—"} tone="neutral" icon={<IconBell size={17} />} />
        <StatTile
          label="Unread"
          value={unread}
          tone={unread ? "brand" : "green"}
          hint={unread ? "Waiting on you" : "You're all caught up"}
        />
        <StatTile label="Read" value={inbox ? Math.max(0, total - unread) : "—"} tone="blue" />
      </div>

      <Card className="flex flex-wrap items-end gap-2.5 p-3.5">
        <Select
          className="w-auto min-w-32"
          value={readFilter}
          active={readFilter !== "all"}
          onChange={(e) => {
            setReadFilter(e.target.value as typeof readFilter);
            setPage(0);
          }}
          aria-label="Read state"
        >
          <option value="all">All</option>
          <option value="unread">Unread</option>
          <option value="read">Read</option>
        </Select>
        <Select
          className="w-auto min-w-44"
          value={typeFilter}
          active={typeFilter !== "all"}
          onChange={(e) => {
            setTypeFilter(e.target.value as typeof typeFilter);
            setPage(0);
          }}
          aria-label="Type"
        >
          <option value="all">All types</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </Select>
      </Card>

      {failed ? (
        <Card>
          <EmptyState
            icon={<IconWarning size={30} />}
            title="Couldn't load your notifications"
            body="Check your connection and reload the page."
          />
        </Card>
      ) : !inbox ? (
        <Loader className="self-center text-brand-ink" />
      ) : inbox.rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconBell size={30} />}
            title={total === 0 ? "No notifications yet" : "Nothing matches these filters"}
            body={
              total === 0
                ? "Assignments, submissions, reviews and expense decisions land here."
                : undefined
            }
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          {inbox.rows.map((n) => (
            <button
              key={n.id}
              onClick={() => {
                markNotificationRead(n);
                router.push(n.href);
              }}
              className={cx(
                "flex w-full gap-3 border-b border-line-soft px-4 py-3.5 text-left transition-colors last:border-0 hover:bg-surface-2",
                !n.read && "bg-brand/6",
              )}
            >
              <span
                className={cx(
                  "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]",
                  TYPE_TONE[n.type],
                )}
              >
                {TYPE_ICON[n.type]}
              </span>

              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-ink">{n.title}</span>
                  <Badge>{TYPE_LABEL[n.type]}</Badge>
                  {!n.read ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-brand-bright" />
                  ) : null}
                </span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-muted">
                  {n.body}
                </span>
                <span className="mt-1 block text-[10px] text-ink-faint">
                  {relativeTime(n.createdAt)} · {formatDateTime(n.createdAt)}
                </span>
              </span>
            </button>
          ))}
        </Card>
      )}

      {inbox && !failed ? (
        <Pager
          total={inbox.total}
          page={page}
          size={size}
          noun="notifications"
          onPage={(next) => {
            setPage(next);
            window.scrollTo({ top: 0 });
          }}
          onSize={(next) => {
            setSize(next);
            setPage(Math.floor((page * size) / next));
          }}
        />
      ) : null}

      <Card className="px-4 py-3 text-[11px] leading-relaxed text-ink-faint">
        Notifications are in-app only. In production, only the signed-in user&apos;s own
        notification stream uses a Supabase Realtime subscription — everything else is
        fetched on demand to stay inside the free tier.
      </Card>
    </div>
  );
}

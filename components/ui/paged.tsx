"use client";

import { useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight } from "./icons";
import { Button, Select, cx } from "./primitives";

/*
 * Every list shows 50 rows at a time, or 75 or 100 if asked (§19). `Paged`
 * pages a list already in memory; a list read from the database a page at a
 * time (notifications) uses `Pager` on its own.
 */

export const PAGE_SIZES = [50, 75, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 50;

/** "1–50 of 312 tasks", how many to show, and the way to the next ones. */
export function Pager({
  total,
  page,
  size,
  noun = "entries",
  onPage,
  onSize,
  className,
}: {
  total: number;
  /** Counted from 0. */
  page: number;
  size: PageSize;
  /** Plural: what the list is of. */
  noun?: string;
  onPage: (page: number) => void;
  onSize: (size: PageSize) => void;
  className?: string;
}) {
  // Nothing to page and nothing to choose: every size would show the same list.
  if (total <= PAGE_SIZES[0]) return null;
  const pages = Math.ceil(total / size);
  const from = page * size + 1;
  const to = Math.min(total, (page + 1) * size);

  return (
    <nav
      aria-label={`Pages of ${noun}`}
      className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-ink-faint", className)}
    >
      <span>
        {from}–{to} of {total} {noun}
      </span>
      <label className="flex items-center gap-2">
        Show
        <Select
          className="w-auto min-w-20"
          value={size}
          onChange={(e) => onSize(Number(e.target.value) as PageSize)}
          aria-label={`How many ${noun} to show at a time`}
        >
          {PAGE_SIZES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </label>
      <span className="ml-auto flex items-center gap-2">
        <Button size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>
          <IconChevronLeft size={13} /> Previous
        </Button>
        <span>
          Page {page + 1} of {pages}
        </span>
        <Button size="sm" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
          Next <IconChevronRight size={13} />
        </Button>
      </span>
    </nav>
  );
}

export function Paged<T>({
  items,
  children,
  resetKey = "",
  noun,
  focus,
  className = "gap-4",
  pagerClassName,
}: {
  /** The whole list, filtered and in order. */
  items: T[];
  /** Renders the rows of the current page. */
  children: (rows: T[]) => React.ReactNode;
  /** The filters in force: a change starts again from the first page. */
  resetKey?: string;
  noun?: string;
  /** The row a link leads to; the list opens on its page. */
  focus?: (item: T) => boolean;
  /** Spacing of the rows and the pager under them. */
  className?: string;
  pagerClassName?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(() =>
    focus ? Math.max(0, Math.floor(items.findIndex(focus) / DEFAULT_PAGE_SIZE)) : 0,
  );
  const [seen, setSeen] = useState(resetKey);
  // Render-time, not in an effect (React docs: "storing information from
  // previous renders").
  if (seen !== resetKey) {
    setSeen(resetKey);
    setPage(0);
  }

  // Rows deleted elsewhere can leave the page past the end.
  const at = Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1));
  const rows = items.slice(at * size, (at + 1) * size);

  return (
    <div ref={box} className={cx("flex min-w-0 scroll-mt-20 flex-col", className)}>
      {children(rows)}
      <Pager
        total={items.length}
        page={at}
        size={size}
        noun={noun}
        className={pagerClassName}
        onPage={(next) => {
          setPage(next);
          box.current?.scrollIntoView({ block: "start" });
        }}
        onSize={(next) => {
          setSize(next);
          // Stay where the reader was: on the page holding the current first row.
          setPage(Math.floor((at * size) / next));
        }}
      />
    </div>
  );
}

/**
 * A grouped list, paged by its rows rather than its groups: what of each group
 * falls on this page, with groups that have nothing on it left out.
 */
export function groupsOnPage<G, T>(
  groups: G[],
  itemsOf: (group: G) => T[],
  rows: T[],
): { group: G; rows: T[] }[] {
  const onPage = new Set(rows);
  return groups
    .map((group) => ({ group, rows: itemsOf(group).filter((x) => onPage.has(x)) }))
    .filter((g) => g.rows.length > 0);
}

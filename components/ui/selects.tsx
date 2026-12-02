"use client";

import { useMemo, useRef, useState } from "react";
import { IconChevronDown, IconClose, IconSearch } from "./icons";
import { Popover } from "./popover";
import { Avatar, CONTROL_ACTIVE, cx } from "./primitives";

export interface Option {
  value: string;
  label: string;
  hint?: string;
  /** Renders an avatar chip instead of a plain label — used for people. */
  avatarName?: string;
  disabled?: boolean;
}

/** The box in front of an option that can be ticked. */
function TickBox({ on }: { on: boolean }) {
  return (
    <span
      className={cx(
        "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
        on ? "border-brand-bright bg-brand-bright" : "border-line-soft",
      )}
    >
      {on ? (
        <svg viewBox="0 0 12 12" className="h-3 w-3 text-on-brand">
          <path
            d="m2.5 6.2 2.2 2.3L9.5 3.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </span>
  );
}

/* ---------------------------------------------------------- MultiSelect */

/** Chips above a searchable dropdown — the pattern from the reference design. */
export function MultiSelect({
  options,
  value,
  onChange,
  placeholder = "Search…",
  emptyLabel = "Nothing selected",
  maxVisibleChips,
  disabled,
}: {
  options: Option[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  emptyLabel?: string;
  maxVisibleChips?: number;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLDivElement>(null);

  const byValue = useMemo(
    () => new Map(options.map((o) => [o.value, o])),
    [options],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.filter(
      (o) => !q || o.label.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q),
    );
  }, [options, query]);

  const selected = value.map((v) => byValue.get(v)).filter(Boolean) as Option[];
  const shown = maxVisibleChips ? selected.slice(0, maxVisibleChips) : selected;
  const overflow = selected.length - shown.length;

  const toggle = (v: string) =>
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);

  return (
    <div className="flex flex-col gap-2">
      <div className="min-h-11 rounded-[10px] border border-line bg-surface-2 px-2.5 py-2">
        {selected.length === 0 ? (
          <span className="text-[13px] text-ink-faint">{emptyLabel}</span>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {shown.map((o) => (
              <span
                key={o.value}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-3 py-1 pr-1.5 pl-1.5 text-[12px] text-ink"
              >
                {o.avatarName ? <Avatar name={o.avatarName} size={20} /> : null}
                <span className="max-w-52 truncate">{o.label}</span>
                {!disabled ? (
                  <button
                    type="button"
                    onClick={() => toggle(o.value)}
                    aria-label={`Remove ${o.label}`}
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-faint hover:bg-surface hover:text-ink"
                  >
                    <IconClose size={11} />
                  </button>
                ) : null}
              </span>
            ))}
            {overflow > 0 ? (
              <span className="inline-flex items-center rounded-full border border-line bg-surface-3 px-2 py-1 text-[12px] text-ink-muted">
                +{overflow} more
              </span>
            ) : null}
          </div>
        )}
      </div>

      {!disabled ? (
        <div>
          <div ref={searchRef} className="relative">
            <IconSearch
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-faint"
            />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              placeholder={placeholder}
              className="h-9.5 w-full rounded-[10px] border border-line bg-surface-2 pr-9 pl-9 text-[13px] text-ink placeholder:text-ink-faint focus:border-brand-bright focus:ring-2 focus:ring-brand-bright/25 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-label="Toggle list"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-ink-faint hover:text-ink"
            >
              <IconChevronDown size={15} />
            </button>
          </div>

          <Popover
            anchorRef={searchRef}
            open={open}
            onClose={() => setOpen(false)}
            matchWidth
            maxHeight={256}
            className="rounded-[10px] p-1"
          >
              {filtered.length === 0 ? (
                <p className="px-3 py-3 text-center text-xs text-ink-faint">No matches</p>
              ) : (
                filtered.map((o) => {
                  const on = value.includes(o.value);
                  return (
                    <button
                      key={o.value}
                      type="button"
                      disabled={o.disabled}
                      onClick={() => toggle(o.value)}
                      className={cx(
                        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                        o.disabled
                          ? "cursor-not-allowed opacity-40"
                          : on
                            ? "bg-brand/25 text-ink"
                            : "text-ink-muted hover:bg-surface-3 hover:text-ink",
                      )}
                    >
                      <TickBox on={on} />
                      {o.avatarName ? <Avatar name={o.avatarName} size={22} /> : null}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{o.label}</span>
                        {o.hint ? (
                          <span className="block truncate text-[11px] text-ink-faint">
                            {o.hint}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
          </Popover>
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------- MultiFilter */

/**
 * A list filter that takes several choices, looking like the single-choice
 * Selects beside it. Nothing ticked means everything.
 */
export function MultiFilter({
  options,
  value,
  onChange,
  allLabel,
  noun,
  className,
  "aria-label": ariaLabel,
}: {
  options: Option[];
  value: string[];
  onChange: (next: string[]) => void;
  /** What it reads with nothing ticked, and the option that clears it. */
  allLabel: string;
  /** Plural, for "3 statuses". */
  noun: string;
  className?: string;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const label =
    value.length === 0
      ? allLabel
      : value.length === 1
        ? (options.find((o) => o.value === value[0])?.label ?? allLabel)
        : `${value.length} ${noun}`;

  const row = (key: string, text: string, on: boolean, onClick: () => void) => (
    <button
      key={key}
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      onClick={onClick}
      className={cx(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
        on ? "bg-brand/25 text-ink" : "text-ink-muted hover:bg-surface-3 hover:text-ink",
      )}
    >
      <TickBox on={on} />
      <span className="min-w-0 flex-1 truncate">{text}</span>
    </button>
  );

  return (
    <div ref={boxRef} className={className}>
      <button
        type="button"
        aria-label={ariaLabel ? `${ariaLabel}: ${label}` : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "flex h-9.5 w-full items-center gap-2 rounded-[10px] border px-3 text-left text-[13px] text-ink transition-colors",
          value.length ? CONTROL_ACTIVE : "border-line bg-surface-2",
          "focus:border-brand-bright focus:ring-2 focus:ring-brand-bright/25 focus:outline-none",
        )}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <IconChevronDown size={15} className="shrink-0 text-ink-faint" />
      </button>

      <Popover
        anchorRef={boxRef}
        open={open}
        onClose={() => setOpen(false)}
        className="min-w-56 rounded-[10px] p-1"
      >
        <div role="menu" aria-label={ariaLabel}>
          {row("", allLabel, value.length === 0, () => onChange([]))}
          {options.map((o) =>
            row(o.value, o.label, value.includes(o.value), () =>
              onChange(
                value.includes(o.value)
                  ? value.filter((x) => x !== o.value)
                  : [...value, o.value],
              ),
            ),
          )}
        </div>
      </Popover>
    </div>
  );
}

/* --------------------------------------------------------- SearchSelect */

/** Single-choice searchable dropdown (project leader, assignee, vendor…). */
export function SearchSelect({
  options,
  value,
  onChange,
  placeholder = "Select…",
  disabled,
  allowClear,
  active,
}: {
  options: Option[];
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  /** A filter set to something other than its default; tinted blue. */
  active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);

  const current = options.find((o) => o.value === value);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.filter(
      (o) => !q || o.label.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q),
    );
  }, [options, query]);

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((o) => !o);
          setQuery("");
        }}
        className={cx(
          "flex h-9.5 w-full items-center gap-2 rounded-[10px] border px-3 text-left text-[13px] transition-colors",
          active ? CONTROL_ACTIVE : "border-line bg-surface-2",
          "focus:border-brand-bright focus:ring-2 focus:ring-brand-bright/25 focus:outline-none",
          disabled && "cursor-not-allowed opacity-50",
        )}
      >
        {current?.avatarName ? <Avatar name={current.avatarName} size={20} /> : null}
        <span className={cx("min-w-0 flex-1 truncate", current ? "text-ink" : "text-ink-faint")}>
          {current?.label ?? placeholder}
        </span>
        {allowClear && current && !disabled ? (
          <span
            role="button"
            tabIndex={0}
            aria-label="Clear"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.stopPropagation();
                onChange("");
              }
            }}
            className="rounded p-0.5 text-ink-faint hover:text-ink"
          >
            <IconClose size={13} />
          </span>
        ) : null}
        <IconChevronDown size={15} className="shrink-0 text-ink-faint" />
      </button>

      <Popover
        anchorRef={boxRef}
        open={open && !disabled}
        onClose={() => setOpen(false)}
        matchWidth
        className="rounded-[10px] p-1"
      >
          {options.length > 6 ? (
            <div className="relative p-1">
              <IconSearch
                size={14}
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-faint"
              />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search…"
                className="h-8 w-full rounded-lg border border-line bg-surface px-2 pl-8 text-[12px] text-ink placeholder:text-ink-faint focus:outline-none"
              />
            </div>
          ) : null}
          <div className="max-h-60 overflow-y-auto">
            {filtered.length === 0 ? (
              <p className="px-3 py-3 text-center text-xs text-ink-faint">No matches</p>
            ) : (
              filtered.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  disabled={o.disabled}
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  className={cx(
                    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                    o.disabled
                      ? "cursor-not-allowed opacity-40"
                      : o.value === value
                        ? "bg-brand/25 text-ink"
                        : "text-ink-muted hover:bg-surface-3 hover:text-ink",
                  )}
                >
                  {o.avatarName ? <Avatar name={o.avatarName} size={22} /> : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.label}</span>
                    {o.hint ? (
                      <span className="block text-[11px] break-words text-ink-faint">{o.hint}</span>
                    ) : null}
                  </span>
                </button>
              ))
            )}
          </div>
      </Popover>
    </div>
  );
}

/* ------------------------------------------------------------ TagsInput */

export function TagsInput({
  value,
  onChange,
  placeholder = "Type a tag and press Enter",
}: {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");

  const commit = () => {
    const parts = draft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    onChange(Array.from(new Set([...value, ...parts])));
    setDraft("");
  };

  return (
    <div className="rounded-[10px] border border-line bg-surface-2 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((t) => (
          <span
            key={t}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-3 py-0.5 pr-1 pl-2 text-[12px] text-ink"
          >
            {t}
            <button
              type="button"
              onClick={() => onChange(value.filter((x) => x !== t))}
              aria-label={`Remove ${t}`}
              className="inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-faint hover:bg-surface hover:text-ink"
            >
              <IconClose size={11} />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commit();
            } else if (e.key === "Backspace" && !draft && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={commit}
          placeholder={value.length ? "" : placeholder}
          className="min-w-40 flex-1 bg-transparent py-1 text-[13px] text-ink placeholder:text-ink-faint outline-none"
        />
      </div>
    </div>
  );
}

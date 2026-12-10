"use client";

import { useState } from "react";
import { DatePicker } from "@/components/ui/date-picker";
import { Modal } from "@/components/ui/modal";
import { Badge, Button, Field, Select } from "@/components/ui/primitives";
import { addMonths, formatDate, formatMonth, monthOf } from "@/lib/calendar";
import { CONTENT_STAGE_STYLE } from "@/lib/master-data";
import { useStore } from "@/lib/store";
import {
  CONTENT_STAGES,
  canMoveContentStage,
  type ContentEntry,
  type ContentStage,
  type ContentStageFrom,
} from "@/lib/types";

/*
 * A piece's status, with the date two of them need (0013): Scheduled asks for
 * the day it goes out, Carry Forwarded for the month it moves to. Choosing one
 * of those opens a small prompt; cancelling it leaves the status as it was.
 * The picker only reports a choice - the caller saves it now (a piece on a
 * task) or with the rest of the form (the editor).
 */

export interface StageValue {
  stage: ContentStage | null;
  /** Scheduled: the day. Carry Forwarded: the month, first of the month. */
  date: string | null;
}

/**
 * A piece's stage and the date that goes with it, as the picker reads them. A
 * scheduled piece's day is its delivery date (0046).
 */
export const stageValueOf = (entry: ContentEntry): StageValue => ({
  stage: entry.stage,
  date:
    entry.stage === "Scheduled"
      ? (entry.deliveryDate ?? entry.scheduledOn)
      : entry.stage === "Carry Forwarded"
        ? entry.carryMonth
        : null,
});

/** "Scheduled · 12 Oct 2026", "Carry Forwarded → December 2026". */
export function stageDetail(v: StageValue): string {
  if (v.stage === "Scheduled" && v.date) return `on ${formatDate(v.date)}`;
  if (v.stage === "Carry Forwarded" && v.date) return `to ${formatMonth(v.date)}`;
  return "";
}

export function StagePicker({
  value,
  forMonth,
  onChange,
  disabled,
  allowDesignCompleted = true,
  from = null,
}: {
  value: StageValue;
  /** The month the piece is for; carrying forward must go past it. */
  forMonth: string;
  onChange: (next: StageValue) => void;
  disabled?: boolean;
  /** Off for anyone but ops (0040): Design Completed is shown but not offered. */
  allowDesignCompleted?: boolean;
  /**
   * The piece as saved. Status only moves forward from it (0041), so earlier
   * stages are shown but not offered. Null for a piece not saved yet.
   */
  from?: ContentStageFrom | null;
}) {
  const [asking, setAsking] = useState<ContentStage | null>(null);
  const detail = stageDetail(value);
  const behind = (s: ContentStage | null) => !!from && !canMoveContentStage(from, s);
  const opsOnly = (s: ContentStage) =>
    !allowDesignCompleted && s === "Design Completed" && from?.stage !== s;

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        aria-label="Status"
        disabled={disabled}
        value={value.stage ?? ""}
        onChange={(e) => {
          const stage = (e.target.value || null) as ContentStage | null;
          if (stage === "Scheduled" || stage === "Carry Forwarded") setAsking(stage);
          else onChange({ stage, date: null });
        }}
      >
        <option value="" disabled={behind(null)}>
          Not set
        </option>
        {CONTENT_STAGES.map((s) => (
          <option key={s} value={s} disabled={behind(s) || opsOnly(s)}>
            {opsOnly(s) && !behind(s) ? `${s} (ops only)` : s}
          </option>
        ))}
      </Select>
      {detail ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => value.stage && setAsking(value.stage)}
          className="truncate text-left text-[11px] text-ink-faint hover:text-ink"
          title="Change"
        >
          {detail}
        </button>
      ) : null}

      {asking ? (
        <StageDatePrompt
          stage={asking}
          initial={value.stage === asking ? value.date : null}
          forMonth={forMonth}
          onCancel={() => setAsking(null)}
          onConfirm={(date) => {
            setAsking(null);
            onChange({ stage: asking, date });
          }}
        />
      ) : null}
    </div>
  );
}

/** Read-only form of the same thing, for people who may not move the piece. */
export function StageBadge({ value }: { value: StageValue }) {
  if (!value.stage) return <span className="text-[13px] text-ink-faint">Not set</span>;
  const detail = stageDetail(value);
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <Badge className={CONTENT_STAGE_STYLE[value.stage]}>{value.stage}</Badge>
      {detail ? <span className="text-[11px] text-ink-faint">{detail}</span> : null}
    </span>
  );
}

function StageDatePrompt({
  stage,
  initial,
  forMonth,
  onCancel,
  onConfirm,
}: {
  stage: ContentStage;
  initial: string | null;
  forMonth: string;
  onCancel: () => void;
  onConfirm: (date: string) => void;
}) {
  const { db } = useStore();
  const scheduling = stage === "Scheduled";
  // Carrying forward means a later month than the one the piece is for.
  const months = Array.from({ length: 12 }, (_, i) => addMonths(monthOf(forMonth), i + 1));
  const [date, setDate] = useState<string>(
    initial ?? (scheduling ? "" : months[0]),
  );

  return (
    <Modal
      open
      onClose={onCancel}
      size="sm"
      title={scheduling ? "Scheduled for which date?" : "Carried forward to which month?"}
      subtitle={
        scheduling
          ? "The day this piece goes out. It becomes the piece's delivery date, and the status cannot be set back to an earlier one later."
          : `It is for ${formatMonth(forMonth)}; pick a later month.`
      }
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" disabled={!date} onClick={() => date && onConfirm(date)}>
            Set {stage}
          </Button>
        </>
      }
    >
      {scheduling ? (
        <Field label="Date" required>
          {/* Posts go out on Sundays and holidays too. */}
          <DatePicker
            value={date}
            onChange={setDate}
            config={db.calendar}
            ignoreWorkingRules
            allowPast
            placeholder="Pick the day"
          />
        </Field>
      ) : (
        <Field label="Month" required>
          <Select value={date} onChange={(e) => setDate(e.target.value)}>
            {months.map((m) => (
              <option key={m} value={m}>
                {formatMonth(m)}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </Modal>
  );
}

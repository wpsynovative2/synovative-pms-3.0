import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ContentEntry, Task } from "./types.ts";
import {
  CB_TYPE_ESTIMATES,
  cbTypeEstimateMinutes,
  followPocEstimates,
  getDefaultEstimate,
  minutesToHours,
  newTaskEstimate,
  taskDefaultEstimate,
  taskPoc,
} from "./estimates.ts";

/* Run with `npm test`. Every branch of the rule in lib/estimates.ts. */

const piece = (over: Partial<ContentEntry>): ContentEntry =>
  ({
    id: "piece",
    type: "Static Design",
    allottedTaskId: null,
    motionAllottedTaskId: null,
    createdAt: "2026-12-01T10:00:00Z",
    ...over,
  }) as ContentEntry;

const task = (over: Partial<Task>): Task =>
  ({
    id: "task",
    kind: "standard",
    estimatedHours: 1,
    estimateIsManual: false,
    ...over,
  }) as Task;

describe("getDefaultEstimate", () => {
  it("gives a task with no piece of content one hour", () => {
    assert.equal(getDefaultEstimate({ kind: "standard", poc: null }), 1);
    assert.equal(getDefaultEstimate({ kind: "standard" }), 1);
    assert.equal(getDefaultEstimate({}), 1);
  });

  it("gives each listed CB type its own estimate", () => {
    const cases: [string, number][] = [
      ["Static Design", 0.33],
      ["Reel Editing", 1.5],
      ["Site Branding", 0.33],
      ["Static to Motion", 0.75],
      ["Festival STM", 0.75],
      ["Festival Static", 0.33],
    ];
    for (const [type, hours] of cases) {
      assert.equal(getDefaultEstimate({ kind: "standard", poc: { type } }), hours, type);
    }
  });

  it("accepts the team's codes for the listed types", () => {
    const cases: [string, number][] = [
      ["SD", 0.33],
      ["RE", 1.5],
      ["SB", 0.33],
      ["STM", 0.75],
      ["FSTM", 0.75],
      ["Festival Std", 0.33],
    ];
    for (const [type, hours] of cases) {
      assert.equal(getDefaultEstimate({ poc: { type } }), hours, type);
    }
  });

  it("matches CB types trimmed and in any case", () => {
    assert.equal(getDefaultEstimate({ poc: { type: "  reel editing " } }), 1.5);
    assert.equal(getDefaultEstimate({ poc: { type: "REEL EDITING" } }), 1.5);
    assert.equal(getDefaultEstimate({ poc: { type: "static   to\tmotion" } }), 0.75);
    assert.equal(getDefaultEstimate({ poc: { type: " sd" } }), 0.33);
    assert.equal(getDefaultEstimate({ poc: { type: "festival std " } }), 0.33);
  });

  it("gives any other CB type 45 minutes", () => {
    for (const type of ["Influencer Script", "Drone Script", "OOH", "Website Content", "Brochure Content", "Something new"]) {
      assert.equal(getDefaultEstimate({ poc: { type } }), 0.75, type);
    }
  });

  it("gives a piece with no CB type 45 minutes", () => {
    assert.equal(getDefaultEstimate({ poc: {} }), 0.75);
    assert.equal(getDefaultEstimate({ poc: { type: null } }), 0.75);
    assert.equal(getDefaultEstimate({ poc: { type: "   " } }), 0.75);
  });

  it("gives a content task no default", () => {
    assert.equal(getDefaultEstimate({ kind: "content" }), null);
    assert.equal(getDefaultEstimate({ kind: "content", poc: { type: "Reel Editing" } }), null);
  });
});

describe("the estimate table", () => {
  it("keeps every listed type in whole minutes that store as two decimals", () => {
    for (const e of CB_TYPE_ESTIMATES) {
      assert.ok(Number.isInteger(e.minutes) && e.minutes > 0, e.type);
      assert.equal(cbTypeEstimateMinutes(e.type), e.minutes);
    }
    assert.equal(minutesToHours(20), 0.33);
    assert.equal(minutesToHours(45), 0.75);
    assert.equal(minutesToHours(90), 1.5);
  });
});

describe("taskPoc", () => {
  it("finds a piece allotted to the task as its design or its reel", () => {
    const design = piece({ id: "a", allottedTaskId: "t1" });
    const reel = piece({ id: "b", motionAllottedTaskId: "t2" });
    assert.equal(taskPoc("t1", [design, reel]), design);
    assert.equal(taskPoc("t2", [design, reel]), reel);
    assert.equal(taskPoc("t3", [design, reel]), undefined);
  });

  it("takes the first created when an older task holds several", () => {
    const later = piece({ id: "a", allottedTaskId: "t1", createdAt: "2026-12-02T00:00:00Z" });
    const first = piece({ id: "b", allottedTaskId: "t1", createdAt: "2026-12-01T00:00:00Z" });
    assert.equal(taskPoc("t1", [later, first]), first);
  });

  it("feeds the default through the task's kind and piece", () => {
    const entries = [piece({ allottedTaskId: "t1", type: "Reel Editing" })];
    assert.equal(taskDefaultEstimate({ id: "t1", kind: "standard" }, entries), 1.5);
    assert.equal(taskDefaultEstimate({ id: "t2", kind: "standard" }, entries), 1);
    assert.equal(taskDefaultEstimate({ id: "t1", kind: "content" }, entries), null);
  });
});

describe("newTaskEstimate", () => {
  it("keeps the default on a new standard task left at it", () => {
    assert.deepEqual(newTaskEstimate("standard", 1), { estimatedHours: 1, estimateIsManual: false });
  });

  it("counts anything else as set by hand", () => {
    assert.deepEqual(newTaskEstimate("standard", 4), { estimatedHours: 4, estimateIsManual: true });
  });

  it("takes the caller's word when it has one", () => {
    // The allot dialog pre-fills the piece's default; the database then follows the piece.
    assert.deepEqual(newTaskEstimate("standard", 0.33, false), {
      estimatedHours: 1,
      estimateIsManual: false,
    });
    assert.deepEqual(newTaskEstimate("standard", 1, true), { estimatedHours: 1, estimateIsManual: true });
  });

  it("leaves a content task as given", () => {
    assert.deepEqual(newTaskEstimate("content", 4), { estimatedHours: 4, estimateIsManual: false });
  });
});

describe("followPocEstimates", () => {
  it("moves an automatic estimate to its piece's default", () => {
    const tasks = [task({ id: "t1", estimatedHours: 1 })];
    const entries = [piece({ allottedTaskId: "t1", type: "Reel Editing" })];
    const next = followPocEstimates(tasks, entries, ["t1"]);
    assert.equal(next[0].estimatedHours, 1.5);
    assert.notEqual(next[0], tasks[0]);
  });

  it("goes back to one hour when the piece leaves", () => {
    const tasks = [task({ id: "t1", estimatedHours: 1.5 })];
    assert.equal(followPocEstimates(tasks, [], ["t1"])[0].estimatedHours, 1);
  });

  it("never touches an estimate a person set", () => {
    const tasks = [task({ id: "t1", estimatedHours: 3, estimateIsManual: true })];
    const entries = [piece({ allottedTaskId: "t1", type: "Reel Editing" })];
    assert.equal(followPocEstimates(tasks, entries, ["t1"]), tasks);
  });

  it("leaves content tasks, unnamed tasks and unchanged estimates alone", () => {
    const tasks = [
      task({ id: "t1", kind: "content", estimatedHours: 4 }),
      task({ id: "t2", estimatedHours: 1 }),
      task({ id: "t3", estimatedHours: 0.33 }),
    ];
    const entries = [
      piece({ id: "a", allottedTaskId: "t1", type: "Reel Editing" }),
      piece({ id: "b", allottedTaskId: "t2", type: "Reel Editing" }),
      piece({ id: "c", allottedTaskId: "t3", type: "Static Design" }),
    ];
    assert.equal(followPocEstimates(tasks, entries, ["t1", "t3", null, undefined]), tasks);
    assert.equal(followPocEstimates(tasks, entries, []), tasks);
  });
});

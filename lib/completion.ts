import type { Database, ProjectStatus } from "./types";

/*
 * A project completes itself (0022): Active becomes Completed once every task
 * in it is approved, and Completed goes back to Active when an open task comes
 * into it. Only a task being approved, reopened, added, removed or moved does
 * this, so a status picked by hand stays until the next of those.
 *
 * Mirrors follow_task_completion(), which is what actually decides.
 */
export function followTaskCompletion(
  before: Database,
  after: Database,
): { db: Database; touched: boolean } {
  if (before.tasks === after.tasks) return { db: after, touched: false };

  // Projects an open task came into, and projects an open task left.
  const reopened = new Set<string>();
  const finishing = new Set<string>();
  const was = new Map(before.tasks.map((t) => [t.id, t]));
  for (const t of after.tasks) {
    const old = was.get(t.id);
    was.delete(t.id);
    if (old === t) continue;
    const moved = !!old && old.projectId !== t.projectId;
    if (t.projectId && t.status !== "Approved" && (!old || moved || old.status === "Approved")) {
      reopened.add(t.projectId);
    }
    if (old?.projectId && old.status !== "Approved" && (moved || t.status === "Approved")) {
      finishing.add(old.projectId);
    }
  }
  for (const gone of was.values()) {
    if (gone.projectId && gone.status !== "Approved") finishing.add(gone.projectId);
  }

  // `touched`: someone else's change may not be on this screen yet, so the
  // database can complete a project this would not. Reload them either way.
  let touched = false;
  const statuses = new Map<string, ProjectStatus>();
  for (const p of after.projects) {
    if (p.recurrence) continue;
    if (p.status === "Completed" && reopened.has(p.id)) {
      touched = true;
      statuses.set(p.id, "Active");
    } else if (p.status === "Active" && finishing.has(p.id)) {
      touched = true;
      const own = after.tasks.filter((t) => t.projectId === p.id);
      if (own.length && own.every((t) => t.status === "Approved")) {
        statuses.set(p.id, "Completed");
      }
    }
  }
  if (!statuses.size) return { db: after, touched };
  return {
    db: {
      ...after,
      projects: after.projects.map((p) => {
        const status = statuses.get(p.id);
        return status ? { ...p, status } : p;
      }),
    },
    touched,
  };
}

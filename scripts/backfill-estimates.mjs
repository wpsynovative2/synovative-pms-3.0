#!/usr/bin/env node
/**
 * One-off: gives the tasks already in the database their default estimates
 * (supabase/migrations/0031_task_default_estimates.sql). Run that migration first.
 *
 *   npm run backfill-estimates -- --dry-run     report what would change, write nothing
 *   npm run backfill-estimates                  apply it
 *
 * Options
 *   --dry-run            Report only.
 *   --include-approved   Also re-estimate Approved tasks. Left out by default,
 *                        because Reports measure finished work against them.
 *
 * Every standard task whose estimate is not marked as set by hand takes the
 * default for its piece of content; content tasks and manual estimates are left
 * alone. The work is one call to backfill_task_estimates(), so it is a single
 * transaction - all of it or none - and a second run changes nothing.
 *
 * Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local.
 * For another database, point at its env file instead:
 *   node --env-file=.env.staging scripts/backfill-estimates.mjs --dry-run
 */
import { createClient } from "@supabase/supabase-js";

const KNOWN = new Set(["--dry-run", "--include-approved"]);

function die(message) {
  console.error(`\n  ✖ ${message}\n`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const unknown = argv.filter((a) => !KNOWN.has(a));
if (unknown.length) die(`Unknown option ${unknown.join(", ")}. Use --dry-run and/or --include-approved.`);
const dryRun = argv.includes("--dry-run");
const includeApproved = argv.includes("--include-approved");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  die("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.local).");
}

const sb = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

console.log(`\n  Database: ${new URL(url).host}`);
console.log(`  Mode:     ${dryRun ? "dry run (nothing is written)" : "APPLY"}`);
console.log(`  Approved: ${includeApproved ? "included" : "left alone"}\n`);

const { data, error } = await sb.rpc("backfill_task_estimates", {
  p_dry_run: dryRun,
  p_include_approved: includeApproved,
});
if (error) {
  die(
    error.code === "PGRST202"
      ? "backfill_task_estimates() is not there. Run 0031_task_default_estimates.sql first."
      : `${error.message}${error.code ? ` (${error.code})` : ""}`,
  );
}

const hours = (h) => `${Number(h)}h`;
const line = (label, value) => console.log(`  ${`${label}:`.padEnd(22)} ${value}`);
line("Tasks checked", data.checked);
line(dryRun ? "Would change" : "To change", data.to_change);
if (!includeApproved) line("Approved, left alone", data.approved_left_alone);

const groups = Object.entries(data.by_cb_type).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
if (groups.length) {
  console.log(`\n  By CB type`);
  for (const [type, n] of groups) console.log(`    ${type.padEnd(20)} ${String(n).padStart(6)}`);
}

if (data.sample.length) {
  console.log(`\n  Sample (up to 3 per CB type)`);
  for (const r of data.sample) {
    console.log(
      `    ${r.cb_type.padEnd(18)} ${hours(r.old_hours).padStart(7)} → ${hours(r.new_hours).padEnd(6)} ${r.status.padEnd(16)} ${r.title}`,
    );
  }
}

console.log(
  dryRun
    ? `\n  Dry run: nothing was written. Run again without --dry-run to apply.\n`
    : `\n  ✔ Updated ${data.updated} task${data.updated === 1 ? "" : "s"}.\n`,
);

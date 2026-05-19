#!/usr/bin/env node
//
// Aggregate N subms-diff.json artifacts (one per matrix-entry) into a single
// regression report. Emits:
//   - subms-diff-aggregate.json: machine-readable rollup
//   - subms-diff-aggregate.md:   markdown body for the sticky PR comment
//                                and the Actions job summary
//   - $GITHUB_STEP_SUMMARY:      same body, inline in the run log
//
// Config (env, set by action.yml):
//   DIFF_GLOB           glob to subms-diff.json files (default subms-diffs/*)
//   TOP_N               worst-N regressions to list (default 10)
//   FAIL_ON_REGRESSION  "true"|"false" (default "true")
//   COMMENT_MARKER      sticky-comment tag

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const env = process.env;
const DIFF_GLOB = env.DIFF_GLOB || "subms-diffs/*";
const TOP_N = Math.max(1, Number.parseInt(env.TOP_N || "10", 10));
const FAIL_ON_REGRESSION = (env.FAIL_ON_REGRESSION || "true") === "true";
const COMMENT_MARKER = env.COMMENT_MARKER || "subms-diff-aggregate";

/** Tiny glob: only supports a single trailing `*` segment so the action
 *  doesn't pull in a glob dep. `subms-diffs/*` matches every direct child of
 *  `subms-diffs/`. Each match is recursed into looking for `subms-diff.json`. */
function expandGlob(glob) {
  const star = glob.indexOf("*");
  if (star < 0) return [glob];
  const root = glob.slice(0, star).replace(/[/\\]+$/, "");
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() || d.isFile())
    .map((d) => path.join(root, d.name));
}

/** Locate subms-diff.json inside an artifact directory (it can be at the root
 *  of the downloaded artifact dir or one level deep). */
function findDiffJson(entry) {
  if (fs.statSync(entry).isFile() && entry.endsWith(".json")) return entry;
  const candidate = path.join(entry, "subms-diff.json");
  if (fs.existsSync(candidate)) return candidate;
  // walk one level for cases where the artifact extracted into a subdir
  try {
    for (const child of fs.readdirSync(entry, { withFileTypes: true })) {
      if (child.isFile() && child.name === "subms-diff.json") {
        return path.join(entry, child.name);
      }
    }
  } catch (_) { /* not a dir */ }
  return null;
}

/** Pull a (component, lang) label out of the artifact directory name. The
 *  canonical convention is `subms-diff-<component>-<lang>` (matches what
 *  `subms-action-diff` writes when its `artifact-name` is set that way), but if the
 *  dir name doesn't match, fall back to the diff's own workload + lang fields. */
function deriveLabel(dir, diff) {
  const base = path.basename(dir);
  // Two-segment trailing match: greedy first group, anything-but-dash second.
  const m = base.match(/^subms-diff-(.+)-([^-]+)$/);
  if (m) return `${m[1]} (${m[2]})`;
  return `${diff.candidate_workload || "unknown"} (${diff.lang || "?"})`;
}

// ----- collect ----------------------------------------------------------

const entries = expandGlob(DIFF_GLOB);
const diffs = [];
for (const entry of entries) {
  const diffPath = findDiffJson(entry);
  if (!diffPath) {
    console.error(`subms-diff-aggregate: no subms-diff.json under ${entry}`);
    continue;
  }
  const diff = JSON.parse(fs.readFileSync(diffPath, "utf8"));
  diff._label = deriveLabel(entry, diff);
  diffs.push(diff);
}

if (diffs.length === 0) {
  console.error(`subms-diff-aggregate: no diffs found via glob "${DIFF_GLOB}".`);
  process.exit(2);
}

// ----- analyse ----------------------------------------------------------

function thresholdForStageOf(diff, stage) {
  if (diff.per_stage_thresholds && Object.prototype.hasOwnProperty.call(diff.per_stage_thresholds, stage)) {
    const v = Number.parseFloat(diff.per_stage_thresholds[stage]);
    if (Number.isFinite(v)) return v;
  }
  return diff.regression_threshold_pct;
}

const flat = [];
for (const diff of diffs) {
  for (const stage of diff.stages || []) {
    const threshold = thresholdForStageOf(diff, stage.stage);
    flat.push({
      component: diff._label,
      stage: stage.stage,
      worst_regression_pct: stage.worst_regression_pct,
      threshold,
      lang: diff.lang,
      workload: diff.candidate_workload,
      regressed: stage.worst_regression_pct > threshold,
    });
  }
}

flat.sort((a, b) => b.worst_regression_pct - a.worst_regression_pct);

const regressedComponents = new Map();
for (const f of flat) {
  if (f.regressed && !regressedComponents.has(f.component)) {
    regressedComponents.set(f.component, f);
  }
}

const hasRegression = regressedComponents.size > 0;
const top = flat.slice(0, TOP_N);

// ----- emit -------------------------------------------------------------

function formatPct(p) {
  return Number.isFinite(p) ? `${p >= 0 ? "+" : ""}${p.toFixed(1)}%` : "+inf%";
}

function markdown() {
  const emoji = hasRegression ? ":red_circle:" : ":large_green_circle:";
  const out = [];
  out.push(`<!-- ${COMMENT_MARKER} -->`);
  out.push(`## ${emoji} subms perf diff - rollup`);
  out.push("");
  out.push(
    `**Components diffed:** ${diffs.length}. **Regressed:** ${regressedComponents.size}. **Verdict:** ${
      hasRegression ? "REGRESSED" : "all green"
    }.`,
  );
  out.push("");
  if (hasRegression) {
    out.push("### Components over threshold");
    out.push("");
    out.push("| component | stage | worst %delta | threshold |");
    out.push("|---|---|---:|---:|");
    for (const f of regressedComponents.values()) {
      out.push(
        `| ${f.component} | ${f.stage} | \`${formatPct(f.worst_regression_pct)}\` | +${f.threshold.toFixed(1)}% |`,
      );
    }
    out.push("");
  }
  out.push(`### Worst ${Math.min(TOP_N, flat.length)} stages overall`);
  out.push("");
  out.push("| component | stage | worst %delta | threshold | verdict |");
  out.push("|---|---|---:|---:|---|");
  for (const f of top) {
    out.push(
      `| ${f.component} | ${f.stage} | \`${formatPct(f.worst_regression_pct)}\` | +${f.threshold.toFixed(1)}% | ${
        f.regressed ? "**REGRESSED**" : "ok"
      } |`,
    );
  }
  out.push("");
  out.push(
    "<sub>Aggregated from individual `subms-action-diff` runs. Drill-down JSON artifacts are uploaded per matrix entry.</sub>",
  );
  return out.join("\n");
}

const md = markdown();
fs.writeFileSync("subms-diff-aggregate.md", md);
fs.writeFileSync(
  "subms-diff-aggregate.json",
  JSON.stringify(
    {
      comment_marker: COMMENT_MARKER,
      has_regression: hasRegression,
      component_count: diffs.length,
      regressed_component_count: regressedComponents.size,
      top: top.map((f) => ({
        component: f.component,
        stage: f.stage,
        worst_regression_pct: f.worst_regression_pct,
        threshold: f.threshold,
        regressed: f.regressed,
      })),
    },
    null,
    2,
  ),
);

const summary = process.env.GITHUB_STEP_SUMMARY;
if (summary) fs.appendFileSync(summary, md + "\n");

function setOutput(name, value) {
  const out = process.env.GITHUB_OUTPUT;
  if (out) fs.appendFileSync(out, `${name}=${value}\n`);
}

const worst = top[0] || { component: "", stage: "", worst_regression_pct: 0 };
setOutput("has-regression", hasRegression ? "true" : "false");
setOutput("worst-component", worst.regressed ? `${worst.component} ${worst.stage}` : "");
setOutput("worst-pct", (worst.worst_regression_pct || 0).toFixed(2));

process.stdout.write(md + "\n");

if (hasRegression && FAIL_ON_REGRESSION) {
  process.stderr.write(
    `subms-diff-aggregate: ${regressedComponents.size}/${diffs.length} components regressed. Failing the check.\n`,
  );
  process.exit(1);
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decideRerun, neverStarted } from "./Find-StarvedJobs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ran = (name, conclusion = "success") => ({
  name,
  status: "completed",
  conclusion,
  runner_id: 1000000860,
  runner_name: "GitHub Actions 1000000860",
  steps: [{ name: "Set up job", status: "completed", conclusion, number: 1 }],
});
const skipped = (name) => ({
  name,
  status: "completed",
  conclusion: "skipped",
  runner_id: null,
  runner_name: null,
  steps: [],
});
// As the API returned it for the macOS arm64 job of the v2.1.0 release.
const starved = (name) => ({
  name,
  status: "completed",
  conclusion: "cancelled",
  runner_id: 0,
  runner_name: "",
  steps: [],
});
const response = (jobs) => ({ total_count: jobs.length, jobs });

// The jobs of the first v2.1.0 release attempt, which a manual re-run fixed.
const v210FirstAttempt = [
  ran("Verify release source"),
  ran("Create draft release"),
  ran("Windows"),
  starved("macOS (arm64)"),
  ran("macOS (x64)"),
  skipped("Linux"),
  skipped("Android (arm64)"),
  skipped("Publish completed release"),
];

test("re-runs the v2.1.0 attempt that lost a macOS job to runner starvation", () => {
  assert.deepEqual(decideRerun(response(v210FirstAttempt)), {
    rerun: true,
    reason: "Jobs that never got a runner: macOS (arm64)",
  });
});

test("leaves a run in which a job ran and failed", () => {
  const jobs = [...v210FirstAttempt, ran("Linux", "failure")].filter(
    (job) => job.conclusion !== "skipped",
  );
  const decision = decideRerun(response(jobs));
  assert.equal(decision.rerun, false);
  assert.match(decision.reason, /Linux \(failure\)/);
});

test("leaves a job that was cancelled after it started", () => {
  // A timeout or a cancellation by hand while the job was running.
  assert.equal(neverStarted(ran("Windows", "cancelled")), false);
  assert.equal(decideRerun(response([ran("Verify"), ran("Windows", "cancelled")])).rerun, false);
});

test("treats only a cancelled job with no runner and no steps as never started", () => {
  assert.equal(neverStarted(starved("macOS (x64)")), true);
  assert.equal(neverStarted({ ...starved("a"), conclusion: "failure" }), false);
  assert.equal(neverStarted({ ...starved("a"), runner_id: 7 }), false);
  assert.equal(neverStarted({ ...starved("a"), runner_name: "GitHub Actions 7" }), false);
  assert.equal(neverStarted({ ...starved("a"), steps: undefined }), false);
  assert.equal(neverStarted({ ...starved("a"), status: "queued", conclusion: null }), false);
});

test("leaves a run with nothing to re-run", () => {
  assert.deepEqual(decideRerun(response([ran("Verify"), skipped("Android")])), {
    rerun: false,
    reason: "No job failed",
  });
});

test("refuses an incomplete jobs list", () => {
  assert.throws(() => decideRerun({ total_count: 9, jobs: v210FirstAttempt }), /missing jobs/);
  assert.throws(() => decideRerun({}), /missing jobs/);
});

test("the command line prints the decision", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "landrop-starved-"));
  try {
    const file = path.join(dir, "jobs.json");
    fs.writeFileSync(file, JSON.stringify(response(v210FirstAttempt)));
    const output = execFileSync(process.execPath, [path.join(here, "Find-StarvedJobs.mjs"), file], {
      stdio: "pipe",
      encoding: "utf8",
    });
    assert.equal(output, "rerun\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

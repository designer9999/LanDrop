#!/usr/bin/env node
// Decides whether .github/workflows/release-rerun.yml may re-run a failed
// Release run without a person.
//
// When no hosted runner picks a job up within 15 minutes, GitHub cancels the
// job and fails the run. The first attempt of the v2.1.0 release lost its
// macOS arm64 job this way: conclusion "cancelled", runner_id 0, runner_name
// "", no steps, and the annotation "The job was not acquired by Runner of type
// hosted even after multiple attempts". Nothing of such a job ran, so running
// it again is safe.
//
// Input: the response of
// GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs.
// Output on stdout: "rerun" only when at least one job did not succeed and
// every such job never started; otherwise "leave", because a job that ran and
// failed needs a person. The reason goes to stderr.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export function neverStarted(job) {
  return (
    job.status === "completed" &&
    job.conclusion === "cancelled" &&
    !job.runner_id &&
    !job.runner_name &&
    Array.isArray(job.steps) &&
    job.steps.length === 0
  );
}

export function decideRerun(response) {
  const jobs = response?.jobs;
  if (!Array.isArray(jobs) || response.total_count !== jobs.length) {
    throw new Error("The jobs response is missing jobs; request it with per_page=100");
  }
  const unsuccessful = jobs.filter((job) => !["success", "skipped"].includes(job.conclusion));
  if (unsuccessful.length === 0) return { rerun: false, reason: "No job failed" };
  const ran = unsuccessful.filter((job) => !neverStarted(job));
  if (ran.length > 0) {
    const names = ran.map((job) => `${job.name} (${job.conclusion ?? job.status})`);
    return { rerun: false, reason: `Jobs that did not succeed: ${names.join(", ")}` };
  }
  const names = unsuccessful.map((job) => job.name);
  return { rerun: true, reason: `Jobs that never got a runner: ${names.join(", ")}` };
}

function main(args) {
  if (args.length !== 1) throw new Error("Usage: node Find-StarvedJobs.mjs JOBS.json");
  const decision = decideRerun(JSON.parse(fs.readFileSync(args[0], "utf8")));
  console.error(decision.reason);
  process.stdout.write(decision.rerun ? "rerun\n" : "leave\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Could not decide: ${error.message}`);
    process.exitCode = 1;
  }
}

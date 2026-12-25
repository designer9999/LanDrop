import assert from "node:assert/strict";
import test from "node:test";
import { overBudget, percentile, SCENARIOS, summarise, table } from "./Measure-ViewSpeed.mjs";

const sample = (name, clear, first = false) => ({ name, first, shown: clear - 1, clear, cpu: 5 });

test("a percentile is a value that was measured, and the slowest when there are few", () => {
  assert.equal(percentile([30, 10, 20], 0.5), 20);
  assert.equal(percentile([10, 20], 0.95), 20);
  const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.equal(percentile(hundred, 0.95), 95);
  assert.ok(Number.isNaN(percentile([], 0.5)));
});

test("the first opening after a start is not averaged with later ones", () => {
  const [page] = summarise([
    sample("Settings", 90, true),
    sample("Settings", 20),
    sample("Settings", 22),
  ]);
  assert.deepEqual([page.first.count, page.first.clear95], [1, 90]);
  assert.deepEqual([page.again.count, page.again.clear50, page.again.clear95], [2, 20, 22]);
});

test("a page is over budget when either its first or its later openings are", () => {
  const samples = [
    ...[sample("quick", 40, true), sample("quick", 30)],
    ...[sample("slow to start", 140, true), sample("slow to start", 30)],
    ...[sample("slow after", 40, true), sample("slow after", 101)],
  ];
  assert.deepEqual(overBudget(samples, 100), ["slow to start", "slow after"]);
  assert.deepEqual(overBudget(samples, 140), []);
});

test("one slow click among several does not fail the middle of them", () => {
  const samples = [30, 32, 190].flatMap((clear) => [
    sample("Settings", clear, true),
    sample("Settings", 20),
  ]);
  assert.deepEqual(overBudget(samples, 100, 0.5), []);
  assert.deepEqual(overBudget(samples, 100), ["Settings"]);
});

test("a page that was never opened again does not pass for quick", () => {
  assert.deepEqual(overBudget([sample("once", 10, true)], 100), ["once"]);
});

test("the table has a line for every page", () => {
  const lines = table(summarise([sample("Settings", 20, true), sample("Drawer", 30)])).split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[2], /^Settings .*20/);
  assert.match(lines[3], /–.*30/);
});

test("what the scenarios look for in the page are valid expressions", () => {
  const steps = SCENARIOS.flatMap((scenario) => scenario.steps);
  assert.ok(steps.filter((step) => step.name).length >= 20);
  for (const step of steps) {
    // Only parsed, not run: there is no page here.
    assert.doesNotThrow(() => new Function(`return (${step.click})`), step.name);
    assert.doesNotThrow(() => new Function(`return (${step.ready})`), step.name);
  }
});

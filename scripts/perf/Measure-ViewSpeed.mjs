#!/usr/bin/env node
// Times how long the app takes to show a page after a click.
//
//   pnpm exec vite build --mode demo --outDir <folder>
//   node scripts/perf/Measure-ViewSpeed.mjs <folder> [--budget 100 [--share 0.95]]
//        [--rounds 5] [--repeats 3] [--cpu 1] [--compare <other folder>] [--json <file>] [--only <text>]
//
// It opens the demo (the real app on seeded data, ten thousand messages in
// one conversation) and clicks through it with real mouse input. For every
// click it reports the time from the click itself:
//
//   shown    to the first frame on screen that has the new page's content in it
//   clear    to the first frame on screen in which that content is also readable:
//            at least 90% opaque, within 10% of where it comes to rest and not
//            behind a layer that is still leaving. An animation that hides the
//            page counts against this one.
//   cpu      main-thread work in between, which other programs do not distort
//
// `first` is the first time a page is opened after the app starts, `again`
// every later time. With --budget the exit code says whether `clear`, first and
// again, is within it for every page at the 95th percentile, or at --share.
//
// --compare runs a second build in the same browser, round by round in turn, so
// that whatever else the machine is doing falls on both alike.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { launchChrome, serve, wait } from "./chrome.mjs";

/** Runs in the page before anything of the app does. */
function installProbe() {
  const probe = { result: null, armed: null, presented: new Map() };
  window.__probe = probe;

  /** What is left of an entering animation: how opaque it is, how far from its place. */
  function readable(element) {
    for (let node = element; node instanceof Element; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.translate !== "none") {
        const [x = 0, y = 0] = style.translate.split(" ").map((part) => parseFloat(part));
        const percent = style.translate.includes("%");
        const box = node.getBoundingClientRect();
        const dx = percent ? Math.abs(x) / 100 : Math.abs(x) / (box.width || 1);
        const dy = percent ? Math.abs(y) / 100 : Math.abs(y) / (box.height || 1);
        if (Math.max(dx, dy) > 0.1) return false;
      }
      // While it is animated a side is a sum: calc(35% - 31px).
      const clipped = [...style.clipPath.matchAll(/(-?[\d.]+)%/g)].map((side) => Number(side[1]));
      if (Math.max(0, ...clipped) > 10) return false;
    }
    return opacityOf(element) >= 0.9 && !covered(element);
  }

  function opacityOf(element) {
    let opacity = 1;
    for (let node = element; node instanceof Element; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
    }
    return opacity;
  }

  /** Another layer, on its way out, still hides more than a tenth of the element's page. */
  function covered(element) {
    const page = (
      element.closest("section, [data-settings], [data-modal-layer]") ?? element
    ).getBoundingClientRect();
    return [...document.querySelectorAll("[data-modal-layer] > *, [role='menu']")].some((layer) => {
      const surface = layer.closest("[data-modal-layer]");
      if (surface?.contains(element) || layer.classList.contains("overlay-scrim")) return false;
      if (opacityOf(layer) <= 0.1) return false;
      const box = layer.getBoundingClientRect();
      const width = Math.min(box.right, page.right) - Math.max(box.left, page.left);
      const height = Math.min(box.bottom, page.bottom) - Math.max(box.top, page.top);
      return width > 0 && height > 0 && width * height > 0.1 * page.width * page.height;
    });
  }

  const afterPaint = (then) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => then(performance.now());
    channel.port2.postMessage(null);
  };

  // The browser's own record of when the first frame after a click was on screen.
  new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries()) {
      probe.presented.set(startTime, Math.max(duration, probe.presented.get(startTime) ?? 0));
    }
  }).observe({ type: "event", durationThreshold: 16 });

  const start = (event) => {
    const run = probe.armed;
    if (!run || run.clicked !== null) return;
    run.clicked = event.timeStamp;
    let frames = 0;
    const frame = () => {
      if (probe.armed !== run) return;
      frames += 1;
      const element = run.ready();
      const clear = element && readable(element);
      if (element && !run.shown) {
        const shown = (run.shown = { frame: frames });
        afterPaint((now) => (shown.at = now - run.clicked));
      }
      if (!clear) return void requestAnimationFrame(frame);
      const frameOfClear = frames;
      afterPaint((now) => {
        probe.result = { ...run, clear: { frame: frameOfClear, at: now - run.clicked } };
      });
    };
    requestAnimationFrame(frame);
  };
  addEventListener("click", start, true);
  addEventListener("contextmenu", start, true);

  probe.arm = (ready) => {
    probe.result = null;
    probe.armed = { ready, clicked: null, shown: null };
  };
  probe.measured = () => {
    const { clicked, shown, clear } = probe.result;
    const time = ({ frame, at }) =>
      frame === 1 ? Math.max(at, probe.presented.get(clicked) ?? 0) : at;
    return { shown: time(shown), clear: time(clear) };
  };
  /** Skip to the end of what is still moving, all but endless animations such as a progress ring. */
  probe.settle = async () => {
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
    }
    await new Promise((done) => requestIdleCallback(done, { timeout: 500 }));
    await new Promise(requestAnimationFrame);
  };
}

// Expressions that find something in the page. JSON quotes a text for the
// script, and once more for a CSS attribute, so names may hold any character.
const one = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const all = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})]`;
const withText = (selector, text) =>
  `${all(selector)}.find((e) => e.textContent.includes(${JSON.stringify(text)}))`;
const withExactText = (selector, text) =>
  `${all(selector)}.find((e) => e.textContent.trim() === ${JSON.stringify(text)})`;
const button = (label) => one(`button[aria-label^=${JSON.stringify(label)}]`);
const row = (name) =>
  withText('[aria-label="Devices and conversations"] button.conversation', name);
/** The newest message of an open conversation, once it is inside the view. */
const conversation = (name) => `(() => {
  const list = ${one(`section[aria-label=${JSON.stringify(`Conversation with ${name}`)}] [role="log"]`)};
  const last = list && [...list.querySelectorAll("[data-message-id]")].at(-1);
  if (!last) return null;
  const view = list.parentElement.getBoundingClientRect(), box = last.getBoundingClientRect();
  return box.height > 0 && box.top < view.bottom && box.bottom > view.top ? last : null;
})()`;
const category = (title) => withText('nav[aria-label="Settings categories"] button', title);
const section = (id) => one(`#settings-${id} h2`);
const menuItem = (label) => withExactText('[role="menuitem"] .menu-label', label);
const messages = 'section[aria-label^="Conversation with"] [role="log"]';
/** The newest message that has something of this kind in it. */
const newest = (selector) => `${all(`${messages} ${selector}`)}.at(-1)`;
const starredCount = one(
  'section[aria-label^="Conversation with"] button[aria-label^="Device settings"] [role="status"]',
);
const picture = `(() => {
  const image = ${one(".viewer img")};
  return image?.complete && image.naturalWidth ? image : null;
})()`;
const drawer = one('[data-modal-layer] [role="dialog"][aria-label="Devices and conversations"]');
const deviceDialog = one('[data-modal-layer] [role="dialog"]:not(.nav-drawer)');
const emojiMenu = one('[role="menu"][aria-label="Emoji"] button');
const writingField = one("section[aria-label^='Conversation with'] textarea");
const gone = (expression) => `(${expression} ? null : document.body)`;

const noMenu = gone(one('[role="menu"]'));

/**
 * What is clicked, in the order it is clicked. `click` finds what to press and
 * `ready` the content that makes the page "there"; both run in the page. A
 * step without a name only gets the app to where the next one starts.
 */
export const SCENARIOS = [
  {
    window: { width: 1100, height: 760 },
    query: "?demo&scene=large&theme=dark",
    steps: [
      { click: row("Anna"), ready: conversation("Anna's MacBook") },
      {
        name: "Conversation, 10,000 messages",
        click: row("Pixel 9"),
        ready: conversation("Pixel 9"),
      },
      {
        name: "Photo viewer",
        click: newest('button[aria-label^="Open picture"]'),
        ready: picture,
      },
      {
        name: "Photo viewer closed",
        click: one('.viewer button[aria-label="Close"]'),
        ready: newest('button[aria-label^="Open picture"]'),
      },
      {
        name: "Search in the conversation",
        click: one("button[data-start-search]"),
        ready: one('section[aria-label^="Conversation with"] input[type="search"]'),
      },
      { click: button("Close search"), ready: one("button[data-start-search]") },
      {
        name: "Starred messages",
        click: button("Starred messages"),
        ready: `${starredCount} && ${newest("[data-message-id]")}`,
      },
      {
        name: "All 10,000 messages again",
        click: button("Starred messages"),
        ready: `${starredCount} ? null : ${conversation("Pixel 9")}`,
      },
      {
        name: "Conversation, a few messages",
        click: row("Anna"),
        ready: conversation("Anna's MacBook"),
      },
      { name: "Settings", click: button("Settings"), ready: section("device") },
      ...[
        ["Receiving", "receive"],
        ["Notifications", "notifications"],
        ["Appearance", "appearance"],
        ["Tailscale", "network"],
        ["Keyboard shortcuts", "shortcuts"],
        ["About", "about"],
        ["Troubleshooting", "log"],
      ].map(([title, id]) => ({
        name: `Settings: ${title}`,
        click: category(title),
        ready: section(id),
      })),
      { name: "Back from Settings", click: button("Back"), ready: conversation("Anna's MacBook") },
    ],
  },
  {
    window: { width: 520, height: 720 },
    query: "?demo&scene=large&theme=dark",
    steps: [
      { name: "Device drawer", click: button("Conversations"), ready: drawer },
      {
        name: "Device drawer closed",
        click: button("Close device list"),
        ready: conversation("Pixel 9"),
      },
      { click: button("Conversations"), ready: drawer },
      { click: row("Anna"), ready: conversation("Anna's MacBook") },
      { click: button("Conversations"), ready: drawer },
      {
        name: "Conversation from the drawer",
        click: row("Pixel 9"),
        ready: conversation("Pixel 9"),
      },
      { name: "Device settings", click: button("Device settings"), ready: deviceDialog },
      {
        name: "Device settings closed",
        click: withExactText('[role="dialog"] button', "Cancel"),
        ready: conversation("Pixel 9"),
      },
      {
        name: "Conversation menu",
        click: button("Conversation options"),
        ready: menuItem("Settings"),
      },
      {
        name: "Settings from the menu",
        click: menuItem("Settings"),
        ready: one("[data-settings] nav button"),
      },
      {
        name: "Back to 10,000 messages",
        click: button("Back"),
        ready: conversation("Pixel 9"),
      },
      { name: "Emoji picker", click: button("Animated emoji"), ready: emojiMenu },
      { click: writingField, ready: noMenu },
      { name: "Attach menu", click: one('button[aria-label="Attach"]'), ready: menuItem("Files") },
      { click: writingField, ready: noMenu },
      {
        name: "Message menu",
        press: "right",
        click: newest("[data-bubble]"),
        ready: one('[role="menu"][aria-label="Actions"] button'),
      },
      { click: writingField, ready: noMenu },
    ],
  },
];

export function percentile(values, share) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
}

/** One line per page: percentiles of what was measured, first opening and later ones apart. */
export function summarise(samples) {
  const names = [...new Set(samples.map((sample) => sample.name))];
  const of = (rows, key, share) =>
    percentile(
      rows.map((sample) => sample[key]),
      share,
    );
  const figures = (rows) => ({
    count: rows.length,
    shown50: of(rows, "shown", 0.5),
    shown95: of(rows, "shown", 0.95),
    clear50: of(rows, "clear", 0.5),
    clear95: of(rows, "clear", 0.95),
    cpu50: of(rows, "cpu", 0.5),
  });
  return names.map((name) => {
    const rows = samples.filter((sample) => sample.name === name);
    return {
      name,
      first: figures(rows.filter((sample) => sample.first)),
      again: figures(rows.filter((sample) => !sample.first)),
    };
  });
}

/** The pages that, first or again, take longer than the budget at this percentile. */
export function overBudget(samples, budget, share = 0.95) {
  const names = [...new Set(samples.map((sample) => sample.name))];
  return names.filter((name) =>
    [true, false].some((first) => {
      const rows = samples.filter((sample) => sample.name === name && sample.first === first);
      return !(
        percentile(
          rows.map((sample) => sample.clear),
          share,
        ) <= budget
      );
    }),
  );
}

export function table(summary) {
  const cell = (value, width = 7) => (Number.isNaN(value) ? "–" : value.toFixed(0)).padStart(width);
  const width = Math.max(...summary.map(({ name }) => name.length)) + 2;
  const group = (title) => title.padEnd(37);
  return [
    `${" ".repeat(width)}${group("  first opening (ms)")}${group("  again (ms)")}`,
    `${"page".padEnd(width)}${"shown50  shown95 clear50 clear95  cpu ".padEnd(37)}shown50  shown95 clear50 clear95  cpu`,
    ...summary.map(({ name, first, again }) =>
      [
        name.padEnd(width),
        ...[first, again].map(
          (row) =>
            `${cell(row.shown50)}${cell(row.shown95, 9)}${cell(row.clear50, 8)}${cell(row.clear95, 8)}${cell(row.cpu50, 5)}`,
        ),
      ].join(""),
    ),
  ].join("\n");
}

async function evaluate(page, expression) {
  const { result, exceptionDetails } = await page.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) {
    const reason = exceptionDetails.exception?.description ?? exceptionDetails.text;
    throw new Error(`${reason.split("\n")[0]} in: ${expression.slice(0, 200)}`);
  }
  return result.value;
}

/** Wait until `expression` is true in the page. */
async function until(page, expression, what, timeout = 20_000) {
  const deadline = performance.now() + timeout;
  while (!(await evaluate(page, `!!(${expression})`))) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await wait(15);
  }
}

async function taskSeconds(page) {
  const { metrics } = await page.send("Performance.getMetrics");
  return metrics.find((metric) => metric.name === "TaskDuration").value;
}

/** Press something with the mouse, and time what follows. */
async function measure(page, step) {
  // Not while a layer that was just closed still keeps clicks from the page.
  const clickable = `${step.click} && !(${step.click}).closest("[inert]")`;
  await until(page, clickable, `something to click: ${step.click}`);
  const point = await evaluate(
    page,
    `(async () => {
      const element = ${step.click};
      // A conversation holds on to its newest message until the reader scrolls.
      element.closest('[role="log"]')?.parentElement?.dispatchEvent(new WheelEvent("wheel"));
      element.scrollIntoView({ block: "nearest" });
      const frame = () => new Promise(requestAnimationFrame);
      let box = element.getBoundingClientRect();
      for (let still = 0; still < 3; ) {
        await frame();
        const now = element.getBoundingClientRect();
        still = now.top === box.top && now.left === box.left ? still + 1 : 0;
        box = now;
      }
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`,
  );
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await wait(30);
  await evaluate(page, `window.__probe.arm(() => ${step.ready})`);
  const before = await taskSeconds(page);
  const press = { ...point, button: step.press ?? "left", clickCount: 1 };
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...press });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...press });
  await until(page, "window.__probe.result", `the page after ${step.name ?? step.click}`);
  const cpu = ((await taskSeconds(page)) - before) * 1000;
  // Let what follows the page (rows added above it, a layer leaving) finish before the next click.
  await evaluate(page, "window.__probe.settle()");
  return { ...(await evaluate(page, "window.__probe.measured()")), cpu };
}

async function openApp(page, url, scenario, cpu) {
  await page.send("Emulation.setDeviceMetricsOverride", {
    ...scenario.window,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  await page.send("Page.navigate", { url: url + scenario.query });
  await until(
    page,
    'document.documentElement?.hasAttribute("data-demo-ready")',
    "the demo",
    60_000,
  );
  await evaluate(page, "document.fonts.ready.then(() => true)");
  await wait(200);
}

/** One start of the app per scenario, with every step clicked `repeats` times. */
async function round(page, url, { repeats, cpu, only }) {
  const samples = [];
  for (const scenario of SCENARIOS) {
    await openApp(page, url, scenario, cpu);
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      for (const step of scenario.steps) {
        const result = await measure(page, step);
        if (step.name && (!only || step.name.includes(only))) {
          samples.push({ name: step.name, first: repeat === 0, ...result });
        }
      }
    }
  }
  return samples;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      budget: { type: "string" },
      share: { type: "string", default: "0.95" },
      rounds: { type: "string", default: "5" },
      repeats: { type: "string", default: "3" },
      cpu: { type: "string", default: "1" },
      compare: { type: "string" },
      json: { type: "string" },
      only: { type: "string" },
    },
  });
  if (positionals.length !== 1) {
    throw new Error(
      "Usage: node Measure-ViewSpeed.mjs <demo build> [--budget ms] [--compare <build>]",
    );
  }
  const folders = [positionals[0], ...(values.compare ? [values.compare] : [])];
  const builds = [];
  const chrome = await launchChrome();
  try {
    for (const folder of folders) builds.push({ folder, server: await serve(folder), samples: [] });
    const { page } = chrome;
    await page.send("Page.enable");
    await page.send("Performance.enable", { timeDomain: "threadTicks" });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${installProbe})()` });
    const options = {
      repeats: Number(values.repeats),
      cpu: Number(values.cpu),
      only: values.only,
    };
    for (let index = 0; index < Number(values.rounds); index += 1) {
      // Take turns at going first, so neither build always gets the warmer browser.
      const order = index % 2 === 0 ? builds : [...builds].reverse();
      for (const build of order)
        build.samples.push(...(await round(page, build.server.url, options)));
    }
  } finally {
    await chrome.close();
    for (const { server } of builds) server.close();
  }

  const results = builds.map(({ folder, samples }) => ({
    folder,
    summary: summarise(samples),
    samples,
  }));
  for (const { folder, summary } of results) console.log(`\n${folder}\n${table(summary)}`);
  if (values.json) fs.writeFileSync(values.json, JSON.stringify(results));

  if (values.budget) {
    const budget = Number(values.budget);
    const share = Number(values.share);
    const slow = overBudget(results[0].samples, budget, share);
    const at = `at the ${share * 100}th percentile`;
    if (slow.length > 0) {
      report(`Not readable within ${budget} ms of the click ${at}: ${slow.join(", ")}`);
      process.exitCode = 1;
    } else {
      console.log(`\nEvery page is readable within ${budget} ms of the click ${at}.`);
    }
  }
}

/** GitHub shows a line that starts like this on the page of the run. */
function report(problem) {
  console.error(`${process.env.GITHUB_ACTIONS ? "::error::" : ""}${problem}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    report(`Could not measure: ${error.message}`);
    process.exitCode = 2;
  }
}

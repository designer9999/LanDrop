/**
 * The demo: the real app, mounted in a browser on a backend that is made up
 * (backend.ts) and a world that is seeded (seed.ts). Development only; open
 * the dev server with `?demo`. scene.ts lists the URL parameters.
 *
 * A scene is reached the way a person would reach it: by the app's own
 * startup, its own state methods and clicks on its own controls, so that what
 * a screenshot shows is what the app really does.
 */
import { mount, tick } from "svelte";
import { getUpdaterState } from "$lib/state/updater-state.svelte";
import { getAppState } from "$lib/state/app-state.svelte";
import { notify } from "$lib/state/snackbar.svelte";
import { getThemeState } from "$lib/theme/theme-store.svelte";
import App from "../../App.svelte";
import { DEMO_CLIP, DEMO_PICTURES } from "./assets";
import { installDemoBackend, type DemoBackend } from "./backend";
import { withLargeHistory } from "./large";
import { parseScene, unframed, type Openable, type Scene } from "./scene";
import { buildDemoWorld, demoFileInfo, MESSAGES, PEERS, voiceNote, type DemoWorld } from "./seed";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Wait for an element to exist: the app renders it a moment after the state changes. */
async function find(selector: string, text?: string): Promise<HTMLElement | null> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const match = [...document.querySelectorAll<HTMLElement>(selector)].find(
      (element) => !text || element.textContent?.includes(text),
    );
    if (match) return match;
    await wait(50);
  }
  console.warn(`demo: nothing matches ${selector}${text ? ` with "${text}"` : ""}`);
  return null;
}

async function click(selector: string, text?: string) {
  (await find(selector, text))?.click();
  await wait(120);
}

/** Scroll a part of a page to the top of its scroller. */
async function reveal(selector: string) {
  (await find(selector))?.scrollIntoView({ block: "start" });
  await wait(100);
}

function message(key: keyof typeof MESSAGES): string {
  return `[data-message-id="${MESSAGES[key]}"]`;
}

/** Show the frame around the demo instead of the demo itself. */
function showFrame(target: HTMLElement, frame: NonNullable<Scene["frame"]>) {
  const page = document.createElement("iframe");
  page.src = `${window.location.pathname}${unframed(window.location.search)}`;
  page.title = `LanDrop at ${frame.width} × ${frame.height}`;
  page.width = String(frame.width);
  page.height = String(frame.height);
  page.style.cssText = "border:0;box-shadow:var(--app-shadow-level3);";
  target.style.cssText =
    "display:grid;place-items:center;min-height:100%;background:var(--md-sys-color-surface-container-highest);";
  target.append(page);
}

function applyTheme(scene: Scene) {
  const theme = getThemeState();
  theme.isDark = scene.theme
    ? scene.theme === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  if (scene.seed) theme.seedColor = scene.seed;
  if (scene.variant) theme.variant = scene.variant;
  theme.mica = scene.mica !== null && theme.isDark;
  if (scene.mica !== null) theme.micaOpacity = scene.mica;
  if (theme.mica) {
    // A browser has no translucent window: paint something to see through to.
    const backdrop = document.createElement("div");
    backdrop.style.cssText =
      "position:fixed;inset:0;z-index:-1;background:linear-gradient(135deg,#1b4965,#5e548e 45%,#9f86c0 70%,#e0b1cb);";
    document.body.append(backdrop);
  }
}

/** What is in flight when the demo opens: one send, one receive, a draft. */
async function seedLiveState(world: DemoWorld, backend: DemoBackend, scene: Scene) {
  const app = getAppState();
  app.messages.setStatus(world.sending.id, "sending");
  for (const step of world.sending.steps) {
    await backend.emit("lan_transfer_progress", step);
    // The rate is sampled no more often than every 400ms.
    await wait(450);
  }
  for (const step of world.receiving) await backend.emit("lan_transfer_progress", step);
  for (const [key, text] of Object.entries(world.drafts)) {
    app.drafts.update(PEERS[key as keyof typeof PEERS], (draft) => ({ ...draft, text }));
  }
  if (scene.legacy) {
    await backend.emit("lan_transfer_progress", {
      direction: "receive",
      phase: "transferring",
      total_bytes: 92_274_688,
      received_bytes: 57_671_680,
      current_file: "drivers/chipset-setup.exe",
    });
  }
}

async function open(name: Openable, backend: DemoBackend) {
  const app = getAppState();
  const peer = app.activeDeviceId;
  const section =
    name === "theme"
      ? "Appearance"
      : name === "log"
        ? "Troubleshooting"
        : name === "about"
          ? "About"
          : null;
  if (section) await click('nav[aria-label="Settings categories"] button', section);
  switch (name) {
    case "drawer":
      return click('button[aria-label^="Conversations"]');
    case "device":
      return click('button[aria-label^="Device settings"]');
    case "more":
      return click('button[aria-label="Conversation options"]');
    case "attach":
      return click('button[aria-label="Attach"]');
    case "menu": {
      const bubble = await find(`${message("question")} [role="article"]`);
      const box = bubble?.getBoundingClientRect();
      bubble?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: (box?.left ?? 0) + 24,
          clientY: (box?.top ?? 0) + 12,
        }),
      );
      return wait(200);
    }
    case "react":
      (await find(`${message("question")} [role="article"]`))?.focus();
      return click(`${message("question")} button[aria-label="React"]`);
    case "viewer":
      return click(`${message("grid")} button[aria-label^="Open"]`);
    case "video":
      return click(`${message("video")} button[aria-label^="Open"]`);
    case "preview":
      return click(`${message("folder")} button`, "tokens.ts");
    case "search": {
      await click('button[aria-label="Search"]');
      app.messageSearch = "helper";
      return tick();
    }
    case "starred":
      if (!document.querySelector('button[aria-label="Starred messages"]')) {
        await open("more", backend);
        return click('[role="menuitem"]', "Starred messages");
      }
      return click('button[aria-label="Starred messages"]');
    case "reply":
      app.draft.setReplyTo(MESSAGES.grid);
      return tick();
    case "edit":
      app.draft.startEditing("p10");
      return tick();
    case "files":
      for (const path of [
        DEMO_PICTURES[1],
        DEMO_CLIP,
        "C:\\Users\\Sam\\Documents\\meeting-notes.md",
        "C:\\Users\\Sam\\Projects\\brand-assets",
      ]) {
        app.drafts.addFile(peer, path, demoFileInfo(path));
      }
      app.draft.text = "Here are the files from today";
      return tick();
    case "clear":
      await open("more", backend);
      return click('[role="menuitem"]', "Clear chat");
    case "delete":
      await open("more", backend);
      return click('[role="menuitem"]', "Delete conversation");
    case "forget":
      await open("device", backend);
      return click("button", "Forget this device");
    case "drop":
      return backend.emit("tauri://drag-over", { position: { x: 200, y: 300 } });
    case "snackbar":
      notify("Image copied");
      return tick();
    case "jump": {
      const list = await find('[role="log"]');
      list?.parentElement?.scrollTo({ top: 0 });
      await wait(100);
      await backend.emit("lan_text_received", {
        peer_id: peer,
        text: "One more thing…",
        id: crypto.randomUUID(),
      });
      return wait(100);
    }
    case "theme":
      return reveal("#settings-appearance");
    case "about":
      await getUpdaterState().check();
      return reveal("#settings-about");
    case "log":
      await click("button[aria-controls]", "Debug log");
      return reveal("#settings-log");
    case "play":
      (await find(message("voiceIn")))?.scrollIntoView({ block: "center" });
      await click(`${message("voiceIn")} button[aria-label^="Play"]`);
      return wait(1500);
    case "record":
      await click('button[aria-label="Record voice message"]');
      return wait(2600);
    case "voicedraft": {
      const note = voiceNote("draft", "48.0 KB");
      app.drafts.addFile(peer, note.path, demoFileInfo(note.path), note.voice);
      return tick();
    }
  }
}

async function showScene(scene: Scene, backend: DemoBackend) {
  const app = getAppState();
  if (scene.screen === "settings") app.activeView = "settings";
  else if (scene.screen === "pick" || scene.screen === "nodevices") app.setActiveDevice(null);
  else if (scene.screen === "empty") app.openConversation(PEERS.mira);
  else if (scene.screen === "offline") app.openConversation(PEERS.nas);
  if (scene.peer) app.openConversation(PEERS[scene.peer]);
  await tick();
  await wait(150);

  // Simulated reading takes over from the initial bottom pin, just like a wheel gesture.
  const at = scene.at ?? (scene.open.includes("play") ? "voiceIn" : null);
  if (at) {
    const scroller = (await find('[role="log"]'))?.parentElement;
    scroller?.dispatchEvent(new WheelEvent("wheel"));
    if (at === "top") scroller?.scrollTo({ top: 0 });
    else if (at === "bottom") scroller?.scrollTo({ top: scroller.scrollHeight });
    else {
      (await find(message(at as keyof typeof MESSAGES)))?.scrollIntoView({ block: "start" });
    }
    await wait(100);
  }
  for (const name of scene.open) await open(name, backend);
}

export function startDemo(target: HTMLElement) {
  const scene = parseScene(window.location.search);
  if (scene.frame) {
    showFrame(target, scene.frame);
    return;
  }
  applyTheme(scene);

  const world = withLargeHistory(buildDemoWorld(), window.location.search);
  const backend = installDemoBackend({
    world,
    empty: scene.screen === "welcome" || scene.screen === "error",
    nobodyOnline: scene.screen === "nodevices" || scene.screen === "offline",
    discoveryFails: scene.screen === "error",
    update:
      scene.update === "available"
        ? {
            version: "2.2.0",
            notes:
              "Voice notes.\nFaster discovery on large networks.\nFixes for interrupted transfers.",
          }
        : null,
  });

  mount(App, { target });

  void backend.started
    .then(async () => {
      const seeded = scene.screen !== "welcome" && scene.screen !== "error";
      if (seeded && scene.screen !== "nodevices" && scene.screen !== "offline") {
        await seedLiveState(world, backend, scene);
      }
      await showScene(scene, backend);
    })
    .finally(() => {
      // For a screenshot script: the scene is on screen.
      document.documentElement.setAttribute("data-demo-ready", "");
    });
  // A failed start never announces: the error scene is ready when the app says so.
  if (scene.screen === "error") {
    setTimeout(() => document.documentElement.setAttribute("data-demo-ready", ""), 600);
  }
}

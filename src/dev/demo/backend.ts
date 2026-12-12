/**
 * A stand-in for the Rust backend, for running the app in a browser: every
 * command the frontend invokes is answered here from the demo's world, and
 * the events a real backend would emit are emitted through the same (mocked)
 * event system, so the app runs its real startup and its real handlers.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
  DeviceIdentity,
  FilePreview,
  FirewallStatus,
  PlatformInfo,
  ReceiveFolderSettings,
  SendOutcome,
  StatusResponse,
  TailscaleStatus,
  TransferProgress,
} from "$lib/platform/types";
import { IS_MOBILE } from "$lib/platform/platform";
import { fileExtension } from "$lib/utils/file-utils";
import { DEMO_AUDIO, DEMO_MEDIA, DEMO_PICTURES } from "./assets";
import { demoFileInfo, type DemoWorld } from "./seed";

export interface DemoBackendOptions {
  world: DemoWorld;
  /** First run: nothing saved and nobody on the network. */
  empty?: boolean;
  /** Saved history, but discovery finds nobody. */
  nobodyOnline?: boolean;
  /** Discovery itself fails to start. */
  discoveryFails?: boolean;
  /** What an update check finds. */
  update?: { version: string; notes: string } | null;
}

export interface DemoBackend {
  /** Resolves once the app has started discovery and the first devices were announced. */
  started: Promise<void>;
  emit: (event: string, payload: unknown) => Promise<void>;
}

type Args = Record<string, unknown>;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const PREVIEW_SOURCE = `import { mount } from "svelte";
import App from "./App.svelte";

// The one entry point: mount the app into the page.
const target = document.getElementById("app");
if (!target) throw new Error("No #app element");

mount(App, { target });
`;

function filePreview(path: string): FilePreview {
  const info = demoFileInfo(path);
  const extension = fileExtension(info.name);
  const readable = [".ts", ".md", ".txt", ".json", ".css", ".js"].includes(extension);
  return {
    name: info.name,
    size_bytes: info.size_bytes,
    extension,
    content: readable ? PREVIEW_SOURCE : null,
    line_count: readable ? PREVIEW_SOURCE.split("\n").length - 1 : 0,
    truncated: false,
  };
}

export function installDemoBackend(options: DemoBackendOptions): DemoBackend {
  const { world } = options;
  const store = new Map<string, unknown>();
  if (!options.empty) store.set("app-state", world.saved);
  // The history database, kept in memory: id -> message, in insertion order.
  const history = new Map<string, { id: string; timestamp: string }>();
  if (!options.empty) for (const message of world.messages) history.set(message.id, message);
  const historyInOrder = () =>
    [...history.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  let announce!: () => void;
  const started = new Promise<void>((resolve) => (announce = resolve));

  const send = (event: string, payload: unknown) => emit(event, payload);

  async function startDiscovery() {
    // What the backend says when another app holds the transfer port.
    if (options.discoveryFails) {
      throw new Error(
        "Cannot listen on TCP port 29171 after 5 attempts: Only one usage of each socket " +
          "address (protocol/network address/port) is normally permitted. (os error 10048)",
      );
    }
    const tailscale: TailscaleStatus =
      options.empty || options.nobodyOnline
        ? { state: "stopped", message: "Tailscale is installed but not connected" }
        : { state: "available", message: "Connected to the tailnet" };
    await send("tailscale_status", tailscale);
    await send("lan_log", { level: "info", text: "LAN service started on port 29171" });
    if (!options.empty && !options.nobodyOnline) {
      for (const peer of world.online) await send("lan_peer_discovered", peer);
    }
    announce();
  }

  /** A send that takes a moment, reports progress and is confirmed by the peer. */
  async function sendFiles(args: Args): Promise<SendOutcome> {
    const paths = (args.paths as string[]) ?? [];
    const total = paths.reduce((sum, path) => sum + demoFileInfo(path).size_bytes, 0) * 40;
    const base = {
      direction: "send",
      message_id: args.messageId as string,
      peer_id: args.peerId as string,
      total_bytes: total,
      total_files: paths.length,
    } satisfies Partial<TransferProgress>;
    await send("lan_transfer_progress", { ...base, phase: "start", sent_bytes: 0, sent_files: 0 });
    for (let step = 1; step <= 8; step += 1) {
      await wait(450);
      await send("lan_transfer_progress", {
        ...base,
        phase: "transferring",
        sent_bytes: Math.round((total * step) / 8),
        sent_files: Math.floor((paths.length * step) / 8),
      });
    }
    await send("lan_transfer_progress", { ...base, phase: "done", sent_bytes: total });
    return { status: "delivered" };
  }

  /** The peer answers a text, so arrivals can be watched without a second device. */
  function answerLater(args: Args) {
    const text = String(args.text ?? "");
    setTimeout(() => {
      void send("lan_text_received", {
        peer_id: args.peerId,
        text: text.endsWith("?") ? "Good question — give me a minute" : "Got it 👍",
        id: crypto.randomUUID(),
      });
    }, 1600);
  }

  const identity: DeviceIdentity = {
    id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    alias: IS_MOBILE ? "My phone" : "Surface Laptop",
    device_type: IS_MOBILE ? "mobile" : "desktop",
  };
  const receive: ReceiveFolderSettings = {
    default_out_folder: options.empty || IS_MOBILE ? "" : world.receiveFolder,
    peer_folders: options.empty || IS_MOBILE ? {} : world.peerFolders,
    sort_by_date: !options.empty,
  };
  let firewall: FirewallStatus = { supported: true, configured: false };

  // Audio by path: the demo's clips, and what the microphone recorded here.
  const audio = new Map<string, string>(
    Object.values(DEMO_AUDIO).map((clip) => [clip.path, clip.url]),
  );
  let recordings = 0;

  /** What save_voice_note does: keep the bytes, named by what the recorder made. */
  function saveVoiceNote(body: unknown): string {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
    const head = String.fromCharCode(...bytes.slice(0, 4));
    const extension = head === "\x1aE\xdf\xa3" ? "weba" : head === "OggS" ? "ogg" : "m4a";
    const type = { weba: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4" }[extension];
    recordings += 1;
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const path = `C:\\Users\\Sam\\AppData\\Roaming\\com.landrop.app\\voice\\voice-note-${stamp.slice(0, 8)}-${stamp.slice(8)}-demo${recordings}.${extension}`;
    audio.set(path, URL.createObjectURL(new Blob([bytes.slice()], { type })));
    return path;
  }

  async function handle(cmd: string, args: Args): Promise<unknown> {
    switch (cmd) {
      // ── The store plugin: one store, kept in memory ──
      case "plugin:store|load":
        return 1;
      case "plugin:store|get":
        return [store.get(args.key as string) ?? null, store.has(args.key as string)];
      case "plugin:store|set":
        store.set(args.key as string, args.value);
        return null;

      // ── The history database ──
      case "history_load":
        return { messages: historyInOrder(), reset: false };
      case "history_apply": {
        const { upserts, deletes } = args as {
          upserts: { id: string; timestamp: string }[];
          deletes: string[];
        };
        for (const id of deletes) history.delete(id);
        for (const message of upserts) history.set(message.id, message);
        return null;
      }

      // ── Status and identity ──
      case "get_status":
        return {
          ok: true,
          app_version: "2.1.0",
          local_ip: "192.168.1.20",
        } satisfies StatusResponse;
      case "get_device_identity":
        return identity;
      case "set_device_alias":
        identity.alias = String(args.alias).trim();
        return identity.alias;
      case "get_platform_info":
        return {
          os: "windows",
          is_wayland: false,
          supports_global_hotkeys: true,
          supports_window_state_persistence: true,
        } satisfies PlatformInfo;
      case "get_receive_folder_settings":
        return receive;
      case "firewall_status":
        return firewall;
      case "allow_through_firewall":
        await wait(900);
        firewall = { supported: true, configured: true };
        return null;

      // ── Discovery and sending ──
      case "start_lan_service":
        return startDiscovery();
      case "refresh_lan_discovery":
        await wait(600);
        return null;
      case "lan_send_text":
        await wait(350);
        answerLater(args);
        return { status: "delivered" } satisfies SendOutcome;
      case "lan_send_files":
        return sendFiles(args);
      case "lan_send_chat_event":
        await wait(150);
        return { status: "delivered" } satisfies SendOutcome;
      case "lan_cancel_transfer":
        return true;

      // ── Files and media ──
      case "get_file_info":
        return demoFileInfo(args.path as string);
      case "read_file_preview":
        await wait(250);
        return filePreview(args.path as string);
      case "allow_media_paths":
        return (args.paths as string[]).filter((path) => path in DEMO_MEDIA || audio.has(path));
      case "save_voice_note":
        await wait(120);
        return saveVoiceNote(args);
      case "delete_history_files":
        for (const path of (args.paths as string[]) ?? []) {
          const url = audio.get(path);
          if (url && path.includes("-demo")) {
            URL.revokeObjectURL(url);
            audio.delete(path);
          }
        }
        return null;
      case "get_thumbnail":
        return (args.path as string) in DEMO_MEDIA ? args.path : null;
      case "get_clipboard_files":
      case "get_explorer_selection":
      case "take_notification_activations":
        return [];
      case "save_clipboard_image":
        return DEMO_PICTURES[1];
      case "plugin:file-helper|pickMedia":
        return { items: [{ path: DEMO_PICTURES[2], size: 240000, captured: true }] };
      case "plugin:dialog|open": {
        const picking = (args.options ?? {}) as { directory?: boolean; multiple?: boolean };
        if (picking.directory) return "C:\\Users\\Sam\\Projects\\brand-assets";
        return [DEMO_PICTURES[4], "C:\\Users\\Sam\\Documents\\meeting-notes.md"];
      }

      // ── Plugins the demo has nothing to say to ──
      case "plugin:global-shortcut|is_registered":
        return false;
      case "plugin:notification|is_permission_granted":
        return true;
      case "plugin:file-helper|loadUpdateDrafts":
        return {};
      case "plugin:file-helper|allowUpdates":
        return { allowed: true };
      case "plugin:file-helper|downloadUpdate":
      case "plugin:file-helper|installUpdate":
        await wait(700);
        return null;
      case "plugin:file-helper|checkUpdate":
        return options.update
          ? { version: options.update.version, body: options.update.notes, needsPermission: true }
          : {};
      case "plugin:updater|check":
        await wait(700);
        return options.update
          ? {
              rid: 7,
              currentVersion: "2.1.0",
              version: options.update.version,
              body: options.update.notes,
              rawJson: {},
            }
          : null;
      default:
        // Window controls, the clipboard, saved folders, opening files: accepted and ignored.
        return null;
    }
  }

  mockWindows("main");
  mockIPC((cmd, payload) => handle(cmd, (payload ?? {}) as Args), { shouldMockEvents: true });
  // The asset protocol: a demo path resolves to the demo's own picture or clip.
  const internals = (
    window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string } }
  ).__TAURI_INTERNALS__;
  internals.convertFileSrc = (path) => DEMO_MEDIA[path] ?? audio.get(path) ?? "";

  return { started, emit: send };
}

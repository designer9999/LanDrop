// Just enough of a browser driver for Measure-ViewSpeed.mjs: serve a built
// frontend, start a headless Chrome on it and talk to the page over the Chrome
// DevTools Protocol. Node.js has a WebSocket client, so this needs no package.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const TYPES = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Serve a folder on a free local port. */
export async function serve(directory) {
  const root = path.resolve(directory);
  if (!fs.existsSync(path.join(root, "index.html"))) {
    throw new Error(`${root} has no index.html; build it with: vite build --mode demo --outDir …`);
  }
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const file = path.join(root, pathname === "/" ? "index.html" : decodeURIComponent(pathname));
    if (
      !file.startsWith(root + path.sep) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    ) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
    });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (!found) throw new Error("No Chrome found; set CHROME_PATH");
  return found;
}

/** One DevTools connection. `on` listens to events, `send` resolves with a command's result. */
class Connection {
  #socket;
  #next = 1;
  #pending = new Map();
  #listeners = new Map();

  static async open(url) {
    const connection = new Connection();
    connection.#socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      connection.#socket.addEventListener("open", resolve, { once: true });
      connection.#socket.addEventListener(
        "error",
        () => reject(new Error(`No answer from ${url}`)),
        {
          once: true,
        },
      );
    });
    connection.#socket.addEventListener("message", ({ data }) =>
      connection.#receive(JSON.parse(data)),
    );
    connection.#socket.addEventListener("close", () => {
      for (const { reject } of connection.#pending.values())
        reject(new Error("The browser went away"));
      connection.#pending.clear();
    });
    return connection;
  }

  #receive(message) {
    if (message.id) {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) pending?.reject(new Error(`${pending.method}: ${message.error.message}`));
      else pending?.resolve(message.result);
      return;
    }
    for (const listener of this.#listeners.get(message.method) ?? []) listener(message.params);
  }

  send(method, params = {}) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event, listener) {
    this.#listeners.set(event, [...(this.#listeners.get(event) ?? []), listener]);
  }

  close() {
    this.#socket.close();
  }
}

/** The first page a DevTools endpoint offers. */
export async function connectToPage(endpoint) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const targets = await fetch(`${endpoint}/json/list`).then(
      (response) => response.json(),
      () => [],
    );
    const page = targets.find((target) => target.type === "page");
    if (page) return Connection.open(page.webSocketDebuggerUrl);
    await wait(100);
  }
  throw new Error(`No page at ${endpoint}`);
}

/** Start a headless Chrome with a profile of its own, removed again by `close`. */
export async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "landrop-view-speed-"));
  const chrome = spawn(
    findChrome(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-component-update",
      "--disable-background-networking",
      "--mute-audio",
      // Container and CI images often lack what the sandbox needs; the pages are our own.
      "--no-sandbox",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  const portFile = path.join(profile, "DevToolsActivePort");
  for (
    let attempt = 0;
    !fs.existsSync(portFile) || !fs.readFileSync(portFile, "utf8");
    attempt += 1
  ) {
    if (attempt > 300) throw new Error("Chrome did not start");
    await wait(100);
  }
  const [port] = fs.readFileSync(portFile, "utf8").split("\n");
  const page = await connectToPage(`http://127.0.0.1:${port}`);
  return {
    page,
    async close() {
      page.close();
      chrome.kill();
      await Promise.race([exited, wait(5000)]);
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

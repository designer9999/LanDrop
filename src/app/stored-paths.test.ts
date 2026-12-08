import { describe, expect, it, vi } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import { repairStoredMessagePaths } from "./stored-paths";

const laptop = { id: "laptop", alias: "Laptop", device_type: "desktop", ip: "192.168.1.10" };

function setup(existing: string[]) {
  const app = new AppState();
  app.upsertDevice(laptop);
  app.settings.updateReceiveOption("outFolder", "D:\\Downloads");
  const onDisk = new Set(existing);
  const fileExists = vi.fn(async (path: string) => onDisk.has(path));
  return { app, fileExists };
}

const received = (app: AppState, id: string, name: string, path: string) =>
  app.messages.receiveFiles({ peerId: "laptop", id, attachments: [{ name, path, type: "file" }] });

describe("repairStoredMessagePaths", () => {
  it("re-links a received file that now sits in the configured receive folder", async () => {
    const { app, fileExists } = setup(["D:\\Downloads\\a.txt"]);
    received(app, "m1", "a.txt", "C:\\Old\\a.txt");

    expect(await repairStoredMessagePaths(app, fileExists)).toBe(1);
    expect(app.messages.get("m1")?.attachments?.[0].path).toBe("D:\\Downloads\\a.txt");
  });

  it("leaves files that are still where the message says, and ones it cannot find anywhere", async () => {
    const { app, fileExists } = setup(["C:\\Old\\here.txt"]);
    received(app, "m1", "here.txt", "C:\\Old\\here.txt");
    received(app, "m2", "lost.txt", "C:\\Old\\lost.txt");

    expect(await repairStoredMessagePaths(app, fileExists)).toBe(0);
    expect(app.messages.get("m1")?.attachments?.[0].path).toBe("C:\\Old\\here.txt");
    expect(app.messages.get("m2")?.attachments?.[0].path).toBe("C:\\Old\\lost.txt");
  });

  it("looks in the folder set for that device before the default one", async () => {
    const { app, fileExists } = setup(["E:\\FromLaptop\\a.txt", "D:\\Downloads\\a.txt"]);
    app.devices.setPeerFolders({ laptop: "E:\\FromLaptop" });
    received(app, "m1", "a.txt", "C:\\Old\\a.txt");

    await repairStoredMessagePaths(app, fileExists);

    expect(app.messages.get("m1")?.attachments?.[0].path).toBe("E:\\FromLaptop\\a.txt");
  });

  it("re-links the files inside a received folder", async () => {
    const { app, fileExists } = setup(["D:\\Downloads\\trip", "D:\\Downloads\\trip\\a.jpg"]);
    app.messages.receiveFiles({
      peerId: "laptop",
      id: "m1",
      attachments: [
        {
          name: "trip",
          path: "C:\\Old\\trip",
          type: "folder",
          children: [{ name: "trip/a.jpg", path: "C:\\Old\\trip\\a.jpg", type: "image" }],
        },
      ],
    });

    expect(await repairStoredMessagePaths(app, fileExists)).toBe(2);
    const [folder] = app.messages.get("m1")?.attachments ?? [];
    expect(folder.path).toBe("D:\\Downloads\\trip");
    expect(folder.children?.[0].path).toBe("D:\\Downloads\\trip\\a.jpg");
  });

  it("asks nothing about a file the history already places in the receive folder", async () => {
    const { app, fileExists } = setup([]);
    received(app, "m1", "a.txt", "D:\\Downloads\\a.txt");

    expect(await repairStoredMessagePaths(app, fileExists)).toBe(0);
    expect(fileExists).not.toHaveBeenCalled();
  });

  it("re-links everything it finds in one change to the history", async () => {
    const { app, fileExists } = setup(["D:\\Downloads\\a.txt", "D:\\Downloads\\b.txt"]);
    received(app, "m1", "a.txt", "C:\\Old\\a.txt");
    received(app, "m2", "b.txt", "C:\\Old\\b.txt");
    const changed = vi.fn();
    app.messages.onChanged = changed;

    expect(await repairStoredMessagePaths(app, fileExists)).toBe(2);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(app.messages.get("m1")?.attachments?.[0].path).toBe("D:\\Downloads\\a.txt");
    expect(app.messages.get("m2")?.attachments?.[0].path).toBe("D:\\Downloads\\b.txt");
  });

  it("asks about the newest first, each path once, a few at a time", async () => {
    const { app } = setup(["D:\\Downloads\\shared.txt"]);
    for (let index = 0; index < 5; index += 1) {
      received(app, `m${index}`, `f${index}.txt`, `C:\\Old\\f${index}.txt`);
    }
    // The same file shown by two messages.
    received(app, "m5", "shared.txt", "C:\\Old\\shared.txt");
    received(app, "m6", "shared.txt", "C:\\Old\\shared.txt");
    const asked: string[] = [];
    let inFlight = 0;
    let most = 0;
    const fileExists = vi.fn(async (path: string) => {
      asked.push(path);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return path === "D:\\Downloads\\shared.txt";
    });

    expect(await repairStoredMessagePaths(app, fileExists, 2)).toBe(2);
    expect(most).toBeLessThanOrEqual(2);
    expect(asked[0]).toBe("C:\\Old\\shared.txt");
    expect(asked.filter((path) => path === "C:\\Old\\shared.txt")).toHaveLength(1);
    expect(app.messages.get("m5")?.attachments?.[0].path).toBe("D:\\Downloads\\shared.txt");
    expect(app.messages.get("m6")?.attachments?.[0].path).toBe("D:\\Downloads\\shared.txt");
  });

  it("only looks at received attachments, and only when a receive folder is set", async () => {
    const { app, fileExists } = setup(["D:\\Downloads\\mine.txt"]);
    app.messages.add({
      peerId: "laptop",
      direction: "sent",
      text: "",
      attachments: [{ name: "mine.txt", path: "C:\\Gone\\mine.txt", type: "file" }],
    });
    expect(await repairStoredMessagePaths(app, fileExists)).toBe(0);

    app.settings.updateReceiveOption("outFolder", undefined);
    received(app, "m1", "a.txt", "C:\\Old\\a.txt");
    expect(await repairStoredMessagePaths(app, fileExists)).toBe(0);
    expect(fileExists).not.toHaveBeenCalled();
  });
});

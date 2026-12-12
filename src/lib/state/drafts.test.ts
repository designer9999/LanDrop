import { describe, expect, it, vi } from "vitest";
import { DraftsState } from "./drafts.svelte";

const voice = { durationMs: 4200, waveform: "" };

it("keeps camera picks in the original draft and releases only unsent private copies", () => {
  const drafts = new DraftsState();
  const discard = vi.fn();
  drafts.onFilesDiscarded = discard;
  const photo = { path: "/private/photo.jpg", info: null, mediaSource: "capture" } as const;
  const clip = { path: "/private/movie.mp4", info: null, mediaSource: "library" } as const;
  drafts.addFiles("phone", [photo, clip, clip]);
  expect(drafts.get("phone").files).toEqual([photo, clip]);
  drafts.addFiles("laptop", []);
  expect(drafts.isEmpty("laptop")).toBe(true);
  drafts.removeSent("phone", [photo]);
  drafts.forget("phone");
  expect(discard).toHaveBeenCalledExactlyOnceWith([clip.path]);
});

it("protects overlapping attachment picks and releases cancelled or failed picks", async () => {
  const drafts = new DraftsState();
  await drafts.prepareAttachments(async () => {
    await expect(
      drafts.prepareAttachments(async () => {
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");
    expect(drafts.preparingAttachments).toBe(true);
  });
  expect(drafts.preparingAttachments).toBe(false);
});

describe("voice notes in drafts", () => {
  it("keeps a recording's metadata with the queued file", () => {
    const drafts = new DraftsState();
    drafts.addFile("laptop", "C:\\voice\\v.m4a", null, voice);
    drafts.addFile("laptop", "C:\\docs\\a.pdf", null);
    expect(drafts.get("laptop").files).toEqual([
      { path: "C:\\voice\\v.m4a", info: null, voice },
      { path: "C:\\docs\\a.pdf", info: null },
    ]);
  });

  it("lets go of a recording removed unsent, and of nothing else", () => {
    const drafts = new DraftsState();
    const discarded = vi.fn();
    drafts.onFilesDiscarded = discarded;
    drafts.addFile("laptop", "C:\\voice\\v.m4a", null, voice);
    drafts.addFile("laptop", "C:\\docs\\a.pdf", null);
    drafts.removeFile("laptop", "C:\\docs\\a.pdf");
    expect(discarded).not.toHaveBeenCalled();
    drafts.removeFile("laptop", "C:\\voice\\v.m4a");
    expect(discarded).toHaveBeenCalledWith(["C:\\voice\\v.m4a"]);
    expect(drafts.get("laptop").files).toEqual([]);
    drafts.removeFile("laptop", "C:\\voice\\v.m4a");
    expect(discarded).toHaveBeenCalledOnce();
  });

  it("lets go of the recordings of a forgotten conversation", () => {
    const drafts = new DraftsState();
    const discarded = vi.fn();
    drafts.onFilesDiscarded = discarded;
    drafts.addFile("laptop", "C:\\voice\\v.m4a", null, voice);
    drafts.forget("laptop");
    expect(discarded).toHaveBeenCalledWith(["C:\\voice\\v.m4a"]);
    drafts.forget("phone");
    expect(discarded).toHaveBeenCalledOnce();
  });

  it("does not let go of a recording that was sent", () => {
    const drafts = new DraftsState();
    const discarded = vi.fn();
    drafts.onFilesDiscarded = discarded;
    drafts.addFile("laptop", "C:\\voice\\v.m4a", null, voice);
    drafts.removeSent("laptop", drafts.get("laptop").files);
    expect(drafts.get("laptop").files).toEqual([]);
    expect(discarded).not.toHaveBeenCalled();
  });
});

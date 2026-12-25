import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { selectArm64Libraries, verifyReadelf } from "./Verify-AndroidElfAlignment.mjs";

const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");

test("the shared Android build forwards the source Cargo config through both compilations", () => {
  // Gradle starts a second Tauri CLI process from the package root, where Cargo
  // does not find src-tauri/.cargo/config.toml. Without the explicit --config
  // the 16 KB linker flags are silently dropped from the packaged library.
  const action = read("../.github/actions/build-android-apk/action.yml");
  const step = action.split("- name: Build Android APK")[1]?.split("- name:")[0];
  assert(step, "Android build step is missing");
  assert.match(
    step,
    /run: pnpm tauri android build .* -- --locked --config "\$PWD\/src-tauri\/\.cargo\/config\.toml"\n/,
  );
});

test("The rehearsal and the release build Android only through the shared action", () => {
  for (const workflow of ["rehearsal.yml", "release.yml"]) {
    const text = read(`../.github/workflows/${workflow}`);
    assert.match(text, /uses: \.\/\.github\/actions\/build-android-apk\n/, workflow);
    assert.doesNotMatch(text, /tauri android build/, `${workflow}: bypasses the shared build`);
  }
});

const valid = `ELF Header:
  Class:                             ELF64
  Type:                              DYN (Shared object file)
  Machine:                           AArch64
Program Headers:
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x004000 0x004000 R   0x4000
  LOAD           0x004000 0x0000000000004000 0x0000000000004000 0x004000 0x004000 R E 0x4000
  LOAD           0x008000 0x0000000000008000 0x0000000000008000 0x004000 0x004000 RW  0x4000
  GNU_RELRO      0x008000 0x0000000000008000 0x0000000000008000 0x004000 0x004000 R   0x1
`;

test("accepts 16 KB ELF, including CRLF output", () => {
  assert.deepEqual(verifyReadelf(valid), { loadCount: 3, relroCount: 1 });
  assert.deepEqual(verifyReadelf(valid.replaceAll("\n", "\r\n")), { loadCount: 3, relroCount: 1 });
});

test("accepts larger power-of-two LOAD alignment", () => {
  const larger =
    valid
      .split("\n")
      .filter((line) => !line.includes("0x004000") && !line.includes("GNU_RELRO"))
      .join("\n") +
    "\n  LOAD 0x000000 0x0000000000000000 0x0000000000000000 0x008000 0x008000 R E 0x10000\n";
  assert.equal(verifyReadelf(larger).loadCount, 1);
});

test("rejects 4 KB LOAD alignment even when ZIP might be aligned", () => {
  assert.throws(() => verifyReadelf(valid.replaceAll("0x4000", "0x1000")), /LOAD alignment/);
});

test("rejects unaligned RELRO independently of correct LOAD alignment", () => {
  const bad = valid.replace(
    /^ {2}GNU_RELRO.*$/m,
    "  GNU_RELRO 0x008000 0x0000000000008000 0x0000000000008000 0x004000 0x005000 R 0x1",
  );
  assert.throws(() => verifyReadelf(bad), /GNU_RELRO end/);
});

// Real AndroidX layout. The writable .bss starts on a separate 16 KB page.
const isolated =
  valid.split("Program Headers:")[0] +
  `Program Headers:
  LOAD 0x001c40 0x005c40 0x005c40 0x000390 0x000390 RW 0x4000
  LOAD 0x001fd0 0x009fd0 0x009fd0 0x000000 0x000010 RW 0x4000
  GNU_RELRO 0x001c40 0x005c40 0x005c40 0x000390 0x0003c0 R 0x1
`;

test("accepts a dedicated RELRO load with or without trailing page padding", () => {
  assert.equal(verifyReadelf(isolated).relroCount, 1);
  assert.equal(verifyReadelf(isolated.replace("0x000390 RW", "0x0003c0 RW")).relroCount, 1);
});

test("rejects a writable tail, a second writable mapping on the page, and mismatched ranges", () => {
  for (const invalid of [
    isolated.replace("0x000390 RW", "0x0003c1 RW"),
    isolated.replaceAll("0x009fd0", "0x005fd0"),
    isolated.replace("0x000390 0x0003c0", "0x000370 0x0003c0"),
    isolated.replace("GNU_RELRO 0x001c40", "GNU_RELRO 0x000000"),
    isolated.replace("0x0003c0 R", "0x0013c0 R"),
  ])
    assert.throws(() => verifyReadelf(invalid), /GNU_RELRO end/);
});

test("uses virtual address plus MemSiz, not file size or offset", () => {
  const changed = valid.replace(
    /^ {2}GNU_RELRO.*$/m,
    "  GNU_RELRO 0x007123 0x0000000000008100 0x0000000000008100 0x001234 0x003f00 R 0x1",
  );
  assert.equal(verifyReadelf(changed).relroCount, 1);
});

test("missing RELRO is page-compatible but reported as zero", () => {
  assert.equal(verifyReadelf(valid.replace(/^ {2}GNU_RELRO.*\n/m, "")).relroCount, 0);
});

test("rejects missing or malformed LOAD tables and wrong ELF architecture", () => {
  for (const invalid of [
    valid.replace(/^ {2}LOAD.*\n/gm, ""),
    valid.replace("LOAD           0x000000", "LOAD broken"),
    valid.replace("ELF64", "ELF32"),
    valid.replace("AArch64", "X86-64"),
    valid.replace("DYN (Shared object file)", "EXEC (Executable file)"),
    valid.replaceAll("0x4000", "0x5000"),
    valid.replace("LOAD           0x004000", "LOAD           0x004001"),
  ])
    assert.throws(() => verifyReadelf(invalid));
});

test("checks every packaged arm64 library", () => {
  assert.deepEqual(
    selectArm64Libraries("classes.dex\nlib/arm64-v8a/libz.so\nlib/arm64-v8a/liba.so\n"),
    ["lib/arm64-v8a/liba.so", "lib/arm64-v8a/libz.so"],
  );
});

test("rejects wrong ABI, missing libraries, duplicates and path traversal", () => {
  for (const invalid of [
    "classes.dex\n",
    "lib/x86_64/liba.so\n",
    "lib/arm64-v8a/../liba.so\n",
    "lib/arm64-v8a/liba.so\nlib/arm64-v8a/liba.so\n",
    "lib/arm64-v8a/liba.so\nlib/arm64-v8a/liba.so/file\n",
  ])
    assert.throws(() => selectArm64Libraries(invalid));
});

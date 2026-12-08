import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const resources = new URL("../src-tauri/gen/android/app/src/main/res/", import.meta.url);
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
// The only launcher bitmap the app references: android:icon="@mipmap/ic_launcher".
// API 26+ resolves that name to the adaptive XML below; older Android uses the PNG.
const launcherDp = 48;

test("the legacy launcher bitmap has the required pixel size at every density", () => {
  for (const [density, scale] of Object.entries(densities)) {
    const label = `mipmap-${density}/ic_launcher.png`;
    const data = fs.readFileSync(new URL(label, resources));
    assert(data.length >= 24, `${label}: truncated PNG`);
    assert.equal(data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${label}: not PNG`);
    assert.equal(data.toString("ascii", 12, 16), "IHDR", `${label}: missing PNG header`);
    assert.equal(data.readUInt32BE(16), launcherDp * scale, `${label}: incorrect width`);
    assert.equal(data.readUInt32BE(20), launcherDp * scale, `${label}: incorrect height`);
  }
});

test("the manifest references only the launcher icon that is kept", () => {
  const manifest = fs.readFileSync(new URL("../AndroidManifest.xml", resources), "utf8");
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
  assert.doesNotMatch(manifest, /ic_launcher_round|ic_launcher_foreground/);
});

test("modern Android launchers use full-bleed adaptive layers, not a padded bitmap", () => {
  for (const api of [26, 33]) {
    const xml = fs.readFileSync(
      new URL(`mipmap-anydpi-v${api}/ic_launcher.xml`, resources),
      "utf8",
    );
    assert.match(xml, /<adaptive-icon\s/);
    assert.match(xml, /<background android:drawable="@drawable\/ic_launcher_background"/);
    assert.match(xml, /<foreground android:drawable="@drawable\/ic_launcher_brand_foreground"/);
    if (api === 33) {
      assert.match(xml, /<monochrome android:drawable="@drawable\/ic_launcher_brand_foreground"/);
    }
    assert.doesNotMatch(xml, /@mipmap|<inset/);
  }
  const foreground = fs.readFileSync(
    new URL("drawable/ic_launcher_brand_foreground.xml", resources),
    "utf8",
  );
  const status = fs.readFileSync(new URL("drawable/ic_stat_landrop.xml", resources), "utf8");
  assert.match(foreground, /android:width="108dp"/);
  assert.match(foreground, /android:height="108dp"/);
  assert.match(foreground, /android:fillColor="#FFF4DC"/);
  assert.equal(
    foreground.match(/android:pathData="([^"]+)"/)?.[1],
    status.match(/android:pathData="([^"]+)"/)?.[1],
  );
  const background = fs.readFileSync(
    new URL("drawable/ic_launcher_background.xml", resources),
    "utf8",
  );
  assert.match(background, /<solid android:color="#FF4A0A"/);
});

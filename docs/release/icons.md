# Application icons

Every application icon is generated from one master image,
[`assets/branding/landrop-icon.png`](../../assets/branding/landrop-icon.png). Its
provenance is recorded [beside it](../../assets/branding/README.md). Do not edit the
generated files by hand; change the master and regenerate.

## Regenerate

Run on Windows with the project's installed, pinned Tauri CLI:

```powershell
powershell -NoProfile -File scripts/Update-LanDropIcons.ps1
```

The script:

1. checks that the master is square, at least 512 pixels wide, and has transparent
   corners;
2. runs `tauri icon` into a new temporary folder through pnpm;
3. checks that every expected file exists and that the Android launcher bitmap has the
   right pixel size at each density, before touching the repository;
4. copies the results over the existing assets listed below.

Options:

| Option | Effect |
| --- | --- |
| `-PreflightOnly` | Do steps 1 to 3 and stop. The repository is not changed |
| `-CliProjectPath <path>` | Use the Tauri CLI installed in another native Windows checkout |

The temporary folder is kept and its path is printed. Signing material, themes and
native project configuration are never touched.

## What is generated

| Asset | Used for |
| --- | --- |
| `src-tauri/icons/icon.ico` (16, 24, 32, 48, 64 and 256 px frames) | Windows executable, installer, uninstaller and shortcuts |
| `src-tauri/icons/icon.icns`, `icon.png`, `32x32.png`, `128x128.png`, `128x128@2x.png` | macOS and Linux bundles |
| `src-tauri/icons/64x64.png` | Tray icon, embedded in the binary |
| `public/app-icon.png` (128 px) | In-app branding and Windows notifications |
| `src-tauri/gen/android/app/src/main/res/mipmap-*/ic_launcher.png` | Android launcher on Android 7 (API 24 and 25) |

`tauri icon` also emits round and foreground launcher bitmaps, adaptive-icon XML and
iOS and Windows Store images. LanDrop does not use them, so the script does not copy
them.

## What is hand-written

These Android resources are vector drawables kept in the repository. The script leaves
them alone.

| Resource | Purpose |
| --- | --- |
| `mipmap-anydpi-v26/ic_launcher.xml`, `mipmap-anydpi-v33/ic_launcher.xml` | Adaptive launcher icon for Android 8 and later. The API 33 version adds the monochrome layer for themed icons |
| `drawable/ic_launcher_background.xml` | The orange background that fills the launcher mask |
| `drawable/ic_launcher_brand_foreground.xml` | The speed-folder shape in cream, 108 dp, inside the adaptive safe zone |
| `drawable/ic_stat_landrop.xml` | Monochrome status-bar icon of the foreground-service notification; shares its path data with the launcher foreground |
| `drawable/tv_banner.xml` | Android TV launcher banner |

Android 8 and later use the adaptive layers instead of letting the launcher shrink a
rounded-square bitmap inside a white circle. See
[Android's adaptive-icon guidance](https://developer.android.com/develop/ui/compose/system/icon_design_adaptive).

## Checks

`scripts/Verify-AndroidIcons.test.mjs` runs with the other script tests (see
[CONTRIBUTING.md](../../CONTRIBUTING.md)). It checks the launcher bitmap's pixel size at
every density, that the manifest references only `@mipmap/ic_launcher`, that the
adaptive XML uses the background and foreground drawables rather than a padded bitmap,
and that the status icon and launcher foreground share one shape. Rust unit tests
check that the tray image fills its canvas with transparent corners, that the ICO
contains small and large frames, and that the in-app image equals the 128 px bundle
icon.

Not verified: tray rendering at every display scale (Tauri's tray uses the single 64 px
image), and Android TV navigation with a remote.

## History

Tauri CLI releases before 2.12.0 generated a 49 px launcher bitmap at `hdpi` instead of
72 px ([tauri-apps/tauri#16101](https://github.com/tauri-apps/tauri/pull/16101)). The
script used to repair those files; with the CLI pinned at 2.13 the repair was removed
and the size check in step 3 remains. The September 2026 production review is in the
[archive](../archive/icon-production.md).

<!--
  About this install: version and addresses, checking for and installing
  updates (desktop) or fetching the latest APK (Android), and how LanDrop works.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { openUrl } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { getUpdaterState } from "$lib/state/updater-state.svelte";

  interface Props {
    open?: boolean;
  }

  let { open = $bindable(false) }: Props = $props();

  const app = getAppState();
  const updater = getUpdaterState();

  const androidApkUrl =
    "https://github.com/designer9999/LanDrop/releases/latest/download/landrop-android-arm64-release.apk";
  const androidReleaseUrl = "https://github.com/designer9999/LanDrop/releases/latest";

  async function checkForUpdates() {
    if (IS_MOBILE) {
      try {
        await openUrl(androidApkUrl);
        notify("APK download opened — install it from Downloads");
      } catch {
        await openUrl(androidReleaseUrl);
        notify("GitHub release opened — download the Android APK");
      }
      return;
    }
    await updater.check();
    if (updater.error) notify(updater.error);
    else if (updater.phase === "available") notify(`Update v${updater.version} available`);
    else if (updater.phase === "idle") notify("You're on the latest version");
  }
</script>

<SettingsSection
  icon="info"
  title="About"
  collapsible
  bind:open
  bodyClass="gap-3 mt-4"
  tight={false}
>
  <div class="flex items-center gap-3 p-4 rounded-xl bg-surface-container">
    <img src="/app-icon.png" alt="" width="40" height="40" />
    <div class="flex-1">
      <div class="text-sm text-on-surface font-medium">LanDrop v{app.appVersion}</div>
      <div class="text-xs text-on-surface-variant font-mono">{app.devices.localIp}</div>
      {#if app.devices.tailscaleStatus}
        <div class="text-xs text-on-surface-variant">
          Tailscale: {app.devices.tailscaleStatus.message}
        </div>
      {/if}
    </div>
  </div>

  <Button
    variant="elevated"
    full
    onclick={checkForUpdates}
    disabled={!IS_MOBILE &&
      (updater.busy || updater.phase === "downloaded" || updater.phase === "ready")}
  >
    <Icon
      name={IS_MOBILE
        ? "download"
        : updater.hasChecked && updater.phase === "idle"
          ? "check_circle"
          : updater.phase === "error"
            ? "error"
            : "system_update"}
      size={18}
    />
    {IS_MOBILE
      ? "Download latest Android APK"
      : updater.phase === "checking"
        ? "Checking..."
        : updater.phase === "error" && updater.errorPhase === "check"
          ? "Retry update check"
          : "Check for updates"}
  </Button>

  {#if IS_MOBILE}
    <div class="android-update-help">
      <Icon name="install_mobile" size={16} />
      <span>
        After download, open the APK from Downloads or the browser notification, then tap Update or
        Install.
      </span>
    </div>
  {:else}
    <div
      id="app-update-panel"
      class="flex flex-col gap-3 text-sm text-on-surface-variant"
      aria-live="polite"
    >
      {#if updater.phase === "available" || updater.phase === "downloaded" || updater.phase === "downloading" || updater.phase === "installing" || (updater.phase === "error" && updater.errorPhase === "install")}
        <p class="text-on-surface font-medium">LanDrop v{updater.version} is available</p>
        <p>
          Choose Update now to download and install. On Windows, LanDrop closes and the installer
          restarts it.
        </p>
        {#if updater.phase === "downloading"}
          <p>
            Downloading update{updater.progressPercent !== null
              ? `: ${updater.progressPercent}%`
              : "..."}
          </p>
          <progress
            class="w-full"
            max="100"
            value={updater.progressPercent ?? undefined}
            aria-label="Update download progress"
          ></progress>
        {:else if updater.phase === "installing"}
          <p>Installing update...</p>
        {:else}
          <Button
            full
            onclick={() => void updater.install()}
            disabled={!!updater.blockedReason || updater.busy}
          >
            <Icon name="system_update" size={18} />
            {updater.phase === "error"
              ? "Retry update"
              : updater.phase === "downloaded"
                ? "Install downloaded update"
                : "Update now"}
          </Button>
        {/if}
        {#if updater.releaseNotes}
          <details>
            <summary class="cursor-pointer">Release notes</summary>
            <p class="mt-2 whitespace-pre-wrap break-words">{updater.releaseNotes}</p>
          </details>
        {/if}
      {:else if updater.phase === "ready"}
        <p>Update installed. Restart LanDrop when you're ready.</p>
        <Button full onclick={() => void updater.restart()} disabled={!!updater.blockedReason}>
          Restart now
        </Button>
      {:else if updater.hasChecked && updater.phase === "idle"}
        <p>You're on the latest version.</p>
      {/if}
      {#if updater.blockedReason && (updater.version || updater.phase === "ready")}
        <p>{updater.blockedReason}</p>
      {/if}
      {#if updater.error}
        <p class="text-error" role="alert">{updater.error}</p>
      {/if}
      <p class="text-xs">
        LanDrop checks for updates automatically. Installation always starts with your approval.
      </p>
    </div>
  {/if}

  <div class="text-sm text-on-surface-variant leading-relaxed">
    <p class="font-medium text-on-surface mb-1">How it works</p>
    <ol class="list-decimal list-inside flex flex-col gap-1">
      <li>Install LanDrop on your devices</li>
      <li>Devices running LanDrop on your LAN or Tailscale network appear automatically</li>
      <li>Drop files or type messages — transferred instantly</li>
      <li>LAN is preferred; Tailscale connects colleagues on other networks</li>
      <li>Tailscale must be connected on both devices and allow LanDrop traffic</li>
    </ol>
  </div>
</SettingsSection>

<style>
  .android-update-help {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--md-sys-color-primary) 10%, transparent);
    color: var(--md-sys-color-on-surface-variant);
    font-size: 12px;
    line-height: 16px;
  }
  .android-update-help :global(.material-symbols-rounded) {
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
    margin-top: 1px;
  }
</style>

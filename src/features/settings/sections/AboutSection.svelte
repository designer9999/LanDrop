<!--
  About this install: the version, checking for and installing updates
  (desktop) or fetching the latest APK (Android), and how LanDrop works.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { openUrl } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { getUpdaterState } from "$lib/state/updater-state.svelte";

  const app = getAppState();
  const updater = getUpdaterState();

  const androidApkUrl =
    "https://github.com/designer9999/LanDrop/releases/latest/download/landrop-android-arm64-release.apk";
  const androidReleaseUrl = "https://github.com/designer9999/LanDrop/releases/latest";

  /** An update was found and has not been installed yet. */
  const pending = $derived(
    updater.phase === "available" ||
      updater.phase === "downloaded" ||
      updater.phase === "downloading" ||
      updater.phase === "installing" ||
      (updater.phase === "error" && updater.errorPhase === "install"),
  );
  const upToDate = $derived(updater.hasChecked && updater.phase === "idle");

  const checkLabel = $derived(
    IS_MOBILE
      ? "Download the latest version"
      : updater.phase === "checking"
        ? "Checking for updates…"
        : updater.phase === "error" && updater.errorPhase === "check"
          ? "Try the update check again"
          : "Check for updates",
  );
  const checkStatus = $derived(
    IS_MOBILE
      ? "Opens the Android APK on GitHub"
      : pending
        ? `Version ${updater.version} is available`
        : updater.phase === "ready"
          ? "Update installed: restart to finish"
          : upToDate
            ? "You're on the latest version"
            : updater.phase === "error" && updater.errorPhase === "check"
              ? "The last check failed"
              : "LanDrop also checks by itself",
  );
  const checkIcon = $derived(
    IS_MOBILE
      ? "download"
      : upToDate
        ? "check_circle"
        : updater.phase === "error"
          ? "error"
          : "system_update",
  );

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

<SettingsSection title="About" id="settings-about">
  <ListItem supportingText="Version {app.appVersion}">
    {#snippet leading()}
      <img class="app-icon" src="/app-icon.png" alt="" />
    {/snippet}
    LanDrop
  </ListItem>
  <ListItem
    supportingText={checkStatus}
    disabled={!IS_MOBILE &&
      (updater.busy || updater.phase === "downloaded" || updater.phase === "ready")}
    onclick={checkForUpdates}
  >
    {#snippet leading()}
      <span
        class={upToDate ? "text-success" : updater.phase === "error" ? "text-error" : undefined}
      >
        <Icon name={checkIcon} />
      </span>
    {/snippet}
    {checkLabel}
  </ListItem>

  {#if !IS_MOBILE}
    <div class="live" aria-live="polite">
      {#if pending}
        <SettingsBlock>
          <h3 class="update-title type-title-medium">LanDrop {updater.version} is available</h3>
          {#if updater.phase === "downloading"}
            <p class="type-body-medium">
              Downloading{updater.progressPercent !== null ? `: ${updater.progressPercent}%` : "…"}
            </p>
            <ProgressIndicator
              value={updater.progressPercent ?? undefined}
              max={100}
              aria-label="Downloading the update"
            />
          {:else if updater.phase === "installing"}
            <p class="type-body-medium">Installing…</p>
            <ProgressIndicator aria-label="Installing the update" />
          {:else}
            <p class="type-body-medium">
              Update now downloads and installs it. On Windows, LanDrop closes and the installer
              opens it again.
            </p>
            {#if updater.blockedReason}
              <p class="type-body-medium text-on-surface">{updater.blockedReason}</p>
            {/if}
            <div class="update-actions">
              <Button
                onclick={() => void updater.install()}
                disabled={!!updater.blockedReason || updater.busy}
              >
                <Icon name="system_update" />
                {updater.phase === "error"
                  ? "Try again"
                  : updater.phase === "downloaded"
                    ? "Install"
                    : "Update now"}
              </Button>
            </div>
          {/if}
          {#if updater.releaseNotes}
            <details class="notes">
              <summary class="notes-summary type-label-large">
                <span class="notes-chevron"><Icon name="expand_more" size={20} /></span>
                What's new
              </summary>
              <p class="notes-text type-body-medium">{updater.releaseNotes}</p>
            </details>
          {/if}
          {#if updater.error}
            <p class="type-body-medium text-error" role="alert">{updater.error}</p>
          {/if}
        </SettingsBlock>
      {:else if updater.phase === "ready"}
        <SettingsBlock>
          <h3 class="update-title type-title-medium">Update installed</h3>
          <p class="type-body-medium">Restart LanDrop when you're ready to use the new version.</p>
          {#if updater.blockedReason}
            <p class="type-body-medium">{updater.blockedReason}</p>
          {/if}
          <div class="update-actions">
            <Button onclick={() => void updater.restart()} disabled={!!updater.blockedReason}>
              Restart now
            </Button>
          </div>
        </SettingsBlock>
      {:else if updater.error}
        <SettingsBlock>
          <p class="type-body-medium text-error" role="alert">{updater.error}</p>
        </SettingsBlock>
      {/if}
    </div>
  {/if}

  <SettingsBlock label="How LanDrop works">
    <ol class="steps type-body-medium">
      <li>Install LanDrop on each of your devices.</li>
      <li>Devices on the same network or tailnet find each other by themselves.</li>
      <li>Type a message or drop files to send them straight to the other device.</li>
      <li>The local network is used when it can be; Tailscale reaches devices elsewhere.</li>
    </ol>
  </SettingsBlock>

  {#snippet note()}
    <p>
      {IS_MOBILE
        ? "After the download, open the APK from Downloads or the browser's notification and tap Update."
        : "An update is never installed without your go-ahead."}
    </p>
  {/snippet}
</SettingsSection>

<style>
  .app-icon {
    inline-size: var(--md-comp-list-list-item-leading-avatar-size);
    block-size: var(--md-comp-list-list-item-leading-avatar-size);
  }
  .live {
    display: contents;
  }
  .update-title {
    margin: 0;
    color: var(--md-sys-color-on-surface);
  }
  p {
    margin: 0;
  }
  .update-actions {
    display: flex;
    gap: var(--md-sys-measurement-space100);
  }
  .notes-summary {
    display: inline-flex;
    align-items: center;
    gap: var(--md-sys-measurement-space50);
    list-style: none;
    color: var(--md-sys-color-primary);
    cursor: pointer;
  }
  .notes-summary::-webkit-details-marker {
    display: none;
  }
  .notes-chevron {
    display: inline-flex;
    transition: rotate var(--app-motion-spring-fast-spatial);
  }
  .notes[open] .notes-chevron {
    rotate: 180deg;
  }
  @media (prefers-reduced-motion: reduce) {
    .notes-chevron {
      transition: none;
    }
  }
  .notes-text {
    margin-block-start: var(--md-sys-measurement-space100);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .steps {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space50);
    margin: 0;
    padding-inline-start: var(--md-sys-measurement-space250);
    list-style: decimal;
  }
</style>

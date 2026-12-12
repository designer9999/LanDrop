<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import Preference from "../Preference.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { openUrl } from "$lib/platform/files";
  import { IS_ANDROID, IS_MOBILE } from "$lib/platform/platform";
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
    updater.phase === "checking"
      ? "Checking for updates…"
      : updater.errorPhase === "check"
        ? "Try again"
        : "Check for updates",
  );
  const checkStatus = $derived(
    upToDate
      ? "You're on the latest version"
      : updater.errorPhase === "check"
        ? "The last check failed"
        : "Look for the latest version on GitHub",
  );

  async function downloadApk() {
    try {
      await openUrl(androidApkUrl);
      notify("APK download opened — install it from Downloads");
    } catch {
      await openUrl(androidReleaseUrl).then(
        () => notify("Choose the Android APK on the release page"),
        () => notify("Couldn't open the release page. Check your browser and try again."),
      );
    }
  }

  async function checkForUpdates() {
    await updater.check();
    if (updater.error) notify(updater.error);
    else if (updater.phase === "idle") notify("You're on the latest version");
  }
</script>

<SettingsSection>
  <ListItem supportingText="Version {app.appVersion}">
    {#snippet leading()}
      <img class="size-(--md-comp-list-list-item-leading-avatar-size)" src="/app-icon.png" alt="" />
    {/snippet}
    LanDrop
  </ListItem>
  <Preference
    icon="system_update"
    label="Install updates automatically"
    description={IS_MOBILE
      ? "Updates when idle. Android may ask for approval."
      : "Waits for drafts and transfers, then installs and restarts when idle."}
    checked={app.settings.autoUpdate}
    disabled={updater.phase === "installing"}
    onchange={(enabled) => (app.settings.autoUpdate = enabled)}
  />
  {#if !pending && updater.phase !== "ready"}
    <ListItem supportingText={checkStatus} disabled={updater.busy} onclick={checkForUpdates}>
      {#snippet leading()}
        <span
          class={upToDate ? "text-success" : updater.phase === "error" ? "text-error" : undefined}
        >
          <Icon
            name={upToDate ? "check_circle" : updater.phase === "error" ? "error" : "refresh"}
          />
        </span>
      {/snippet}
      {checkLabel}
    </ListItem>
  {/if}

  <div class="contents" aria-live="polite">
    {#if pending}
      <SettingsBlock>
        <h3 class="text-on-surface type-title-medium">LanDrop {updater.version} is available</h3>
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
          {#if updater.blockedReason}
            <p class="type-body-medium text-on-surface">{updater.blockedReason}</p>
          {:else if updater.permissionRequired}
            <p class="type-body-medium">
              Android will ask you to allow updates from LanDrop. Return here to continue.
            </p>
          {:else if IS_ANDROID && app.drafts.hasAny && !updater.error}
            <p class="type-body-medium">
              Your drafts and attachments will be saved on this device.
            </p>
          {:else if !updater.error}
            <p class="type-body-medium">
              {app.settings.autoUpdate
                ? "LanDrop will update when you're done."
                : "LanDrop closes briefly to install this update."}
            </p>
          {/if}
          <div class="flex gap-2 flex-wrap">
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
            <summary
              class="notes-summary inline-flex items-center gap-1 list-none text-primary cursor-pointer type-label-large"
            >
              <span class="notes-chevron"><Icon name="expand_more" size={20} /></span>
              What's new
            </summary>
            <p class="mt-2 whitespace-pre-wrap wrap-anywhere type-body-medium">
              {updater.releaseNotes}
            </p>
          </details>
        {/if}
        {#if updater.error}
          <p class="type-body-medium text-error" role="alert">{updater.error}</p>
        {/if}
      </SettingsBlock>
    {:else if updater.phase === "ready"}
      <SettingsBlock>
        <h3 class="text-on-surface type-title-medium">Update installed</h3>
        {#if IS_ANDROID}
          <p class="type-body-medium">Reopen LanDrop to use the new version.</p>
        {:else}
          <p class="type-body-medium">Restart LanDrop when you're ready to use the new version.</p>
          {#if updater.blockedReason}
            <p class="type-body-medium">{updater.blockedReason}</p>
          {/if}
          <div class="flex gap-2 flex-wrap">
            <Button onclick={() => void updater.restart()} disabled={!!updater.blockedReason}>
              Restart now
            </Button>
          </div>
        {/if}
      </SettingsBlock>
    {:else if updater.error}
      <SettingsBlock>
        <p class="type-body-medium text-error" role="alert">{updater.error}</p>
      </SettingsBlock>
    {/if}
  </div>

  {#if IS_MOBILE}
    <ListItem supportingText="Download the Android APK from GitHub" onclick={downloadApk}>
      {#snippet leading()}<Icon name="download" />{/snippet}
      Download manually
    </ListItem>
  {/if}

  <SettingsBlock label="How LanDrop works">
    <ol class="flex flex-col gap-1 ps-5 list-decimal type-body-medium">
      <li>Install LanDrop on each of your devices.</li>
      <li>Devices on the same network or tailnet find each other by themselves.</li>
      <li>Choose a device, write a message or attach files, then press Send.</li>
      <li>LanDrop uses your local network when available and Tailscale for remote devices.</li>
    </ol>
  </SettingsBlock>

  {#snippet note()}
    <p>
      LanDrop checks GitHub at launch and every 24 hours while running. You can also check manually.
    </p>
  {/snippet}
</SettingsSection>

<style>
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
</style>

<!--
  Shown until the first device or conversation exists: what the app is doing
  right now, what it needs from you, and how to help it along.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import { refreshLanDiscovery } from "$lib/platform/lan";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  const app = getAppState();
  const problem = $derived(app.devices.discoveryError);
  const tailscale = $derived(app.devices.tailscaleStatus);

  const STEPS = [
    {
      icon: "install_desktop",
      title: "Install LanDrop on your other device",
      text: "It runs on Windows, macOS, Linux and Android.",
    },
    {
      icon: "wifi",
      title: "Put both on the same network",
      text: "The same Wi-Fi or LAN, or the same Tailscale tailnet when you are apart.",
    },
    {
      icon: "forum",
      title: "Open LanDrop on both",
      text: "The other device appears here by itself. Choose it to chat and send files.",
    },
  ];

  let rescanning = $state(false);
  async function rescan() {
    if (rescanning) return;
    rescanning = true;
    try {
      await refreshLanDiscovery();
      app.devices.discoveryError = "";
    } catch (error) {
      notify(`Couldn't rescan: ${errorText(error)}`);
    } finally {
      rescanning = false;
    }
  }
</script>

<div class="welcome">
  <div class="welcome-card enter-rise">
    <img src="/app-icon.png" alt="" width="56" height="56" />
    <h2 class="type-headline-small">Welcome to LanDrop</h2>
    <p class="welcome-lead type-body-large">
      Chat and send files straight between your own devices, over your network or Tailscale.
    </p>

    <ol class="steps">
      {#each STEPS as step, index (step.icon)}
        <li class="step">
          <span class="step-mark"><Icon name={step.icon} /></span>
          <span class="step-text">
            <span class="type-title-small">{index + 1}. {step.title}</span>
            <span class="type-body-medium">{step.text}</span>
          </span>
        </li>
      {/each}
    </ol>

    <div class="status" class:status-problem={!!problem} role="status">
      {#if problem}
        <Icon name="wifi_off" />
      {:else}
        <LoadingIndicator size={32} aria-label="Looking for devices" />
      {/if}
      <span class="status-text">
        <span class="type-title-small">
          {problem ? "LanDrop can't look for devices" : "Looking for devices…"}
        </span>
        <span class="type-body-small">
          {problem ||
            (tailscale
              ? `Searching your network. Tailscale: ${tailscale.message}.`
              : "Searching your network and your tailnet.")}
        </span>
      </span>
      <Button variant="tonal" disabled={rescanning} onclick={rescan}>
        {problem ? "Try again" : "Rescan"}
      </Button>
    </div>

    <Button variant="text" onclick={() => (app.activeView = "settings")}>
      <Icon name="settings" />
      Name this device in Settings
    </Button>
  </div>
</div>

<style>
  .welcome {
    flex: 1;
    display: flex;
    min-block-size: 0;
    padding: var(--md-spec-layout-margin-compact);
    overflow-y: auto;
  }
  .welcome-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    inline-size: 100%;
    max-inline-size: var(--app-notice-max-width);
    /* Centred while it fits, scrolling from its top when it does not. */
    margin: auto;
    text-align: center;
  }
  .welcome-card h2,
  .welcome-card p {
    margin: 0;
  }
  .welcome-lead {
    color: var(--md-sys-color-on-surface-variant);
  }

  .steps {
    display: flex;
    flex-direction: column;
    gap: var(--md-comp-list-segmented-gap);
    inline-size: 100%;
    margin: var(--md-sys-measurement-space100) 0 0;
    padding: 0;
    border-radius: var(--md-comp-list-container-shape);
    list-style: none;
    overflow: hidden;
    text-align: start;
  }
  .step {
    display: flex;
    align-items: center;
    gap: var(--md-comp-list-list-item-between-space);
    min-block-size: var(--md-comp-list-list-item-two-line-container-height);
    padding: var(--md-comp-list-list-item-top-space) var(--md-comp-list-list-item-leading-space);
    border-radius: var(--md-comp-list-list-item-container-expressive-shape);
    background-color: var(--md-sys-color-surface-container);
  }
  .step-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    inline-size: var(--md-comp-list-list-item-leading-avatar-size);
    block-size: var(--md-comp-list-list-item-leading-avatar-size);
    border-radius: var(--md-sys-shape-corner-medium);
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }
  .step-text,
  .status-text {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .step-text > :last-child,
  .status-text > :last-child {
    color: var(--md-sys-color-on-surface-variant);
  }

  .status {
    display: flex;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
    inline-size: 100%;
    padding: var(--md-sys-measurement-space150) var(--md-sys-measurement-space200);
    border-radius: var(--md-comp-list-container-shape);
    background-color: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-primary);
    text-align: start;
  }
  .status-text > :first-child {
    color: var(--md-sys-color-on-surface);
  }
  .status-problem {
    color: var(--md-sys-color-error);
  }
</style>

<!--
  Sorting received files into a folder per day.
-->
<script lang="ts">
  import Switch from "$lib/ui/Switch.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { setReceiveSortByDate } from "$lib/platform/settings";
  import { getAppState } from "$lib/state/app-state.svelte";

  const { settings } = getAppState();
  let open = $state(false);
</script>

<SettingsSection icon="folder_copy" title="Sorting" collapsible bind:open>
  <div class="flex items-center justify-between py-1">
    <div>
      <div class="text-sm text-on-surface">Date folders</div>
      <div class="text-xs text-on-surface-variant">
        Create a new daily folder like <span class="font-mono">08.04.2026</span> inside your receive folder
      </div>
    </div>
    <Switch
      checked={settings.receiveOptions.sortByDate ?? false}
      onchange={(v) => {
        settings.updateReceiveOption("sortByDate", v);
        setReceiveSortByDate(v).catch(() => {});
      }}
    />
  </div>

  <div class="sorting-preview">
    <div class="sorting-preview-title">Example</div>
    <div class="sorting-preview-path">
      {(settings.receiveOptions.outFolder ?? "Your default save folder") +
        ((settings.receiveOptions.sortByDate ?? false) ? "\\08.04.2026" : "")}
    </div>
    <div class="sorting-preview-note">
      Incoming files will go to the selected receive folder first, then into the date folder when
      enabled.
    </div>
  </div>
</SettingsSection>

<style>
  .sorting-preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border-radius: 12px;
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
  }
  .sorting-preview-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .sorting-preview-path {
    font-size: 12px;
    color: var(--md-sys-color-on-surface);
    font-family: var(--font-mono);
    word-break: break-all;
  }
  .sorting-preview-note {
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.8;
    line-height: 1.4;
  }
</style>

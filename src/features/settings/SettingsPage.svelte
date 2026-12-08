<!--
  The settings page: one group per concern, each in its own file under
  sections/. The page orders them and scrolls; it is a single column no wider
  than the app's reading width.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { smoothScroll } from "$lib/ui/motion";
  import AboutSection from "./sections/AboutSection.svelte";
  import DebugLogSection from "./sections/DebugLogSection.svelte";
  import DeviceSection from "./sections/DeviceSection.svelte";
  import HotkeysSection from "./sections/HotkeysSection.svelte";
  import NotificationsSection from "./sections/NotificationsSection.svelte";
  import ReceiveSection from "./sections/ReceiveSection.svelte";
  import TailscaleSection from "./sections/TailscaleSection.svelte";
  import ThemeSection from "./sections/ThemeSection.svelte";

  /** Bring the update panel into view (an update notification was clicked). */
  export function showUpdateDetails() {
    void tick().then(() =>
      document
        .getElementById("settings-about")
        ?.scrollIntoView({ block: "start", behavior: smoothScroll() }),
    );
  }
</script>

<div class="page">
  <div class="column">
    <DeviceSection />
    <ThemeSection />
    <ReceiveSection />
    <NotificationsSection />
    <TailscaleSection />
    <HotkeysSection />
    <AboutSection />
    <DebugLogSection />
  </div>
</div>

<style>
  .page {
    flex: 1;
    min-block-size: 0;
    padding: 0 var(--md-spec-layout-margin-compact) var(--md-spec-layout-margin);
    overflow-y: auto;
    /* Hint the compositor for smoother scrolling on WebKitGTK (Linux). */
    contain: layout paint;
  }
  .column {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space200);
    max-inline-size: var(--app-content-max-width);
    margin-inline: auto;
  }
</style>

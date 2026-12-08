<!--
  The settings page: one section per concern, each in its own file under
  sections/. The page only orders them.
-->
<script lang="ts">
  import { tick } from "svelte";
  import AboutSection from "./sections/AboutSection.svelte";
  import DebugLogSection from "./sections/DebugLogSection.svelte";
  import DeviceSection from "./sections/DeviceSection.svelte";
  import HotkeysSection from "./sections/HotkeysSection.svelte";
  import NotificationsSection from "./sections/NotificationsSection.svelte";
  import ReceiveSection from "./sections/ReceiveSection.svelte";
  import SortingSection from "./sections/SortingSection.svelte";
  import TailscaleSection from "./sections/TailscaleSection.svelte";
  import ThemeSection from "./sections/ThemeSection.svelte";

  let aboutOpen = $state(false);

  /** Open the About section on the update panel (an update notification was clicked). */
  export function showUpdateDetails() {
    aboutOpen = true;
    void tick().then(() =>
      document.getElementById("app-update-panel")?.scrollIntoView({ block: "nearest" }),
    );
  }
</script>

<div class="flex flex-col gap-4">
  <DeviceSection />
  <ThemeSection />
  <ReceiveSection />
  <NotificationsSection />
  <TailscaleSection />
  <HotkeysSection />
  <SortingSection />
  <AboutSection bind:open={aboutOpen} />
  <DebugLogSection />
</div>

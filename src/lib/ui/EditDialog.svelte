<!-- Shared save, failure and discard behavior for explicitly saved forms. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Dialog from "./Dialog.svelte";
  import { errorText } from "$lib/utils/errors";
  interface Props {
    open: boolean;
    headline: string;
    dirty: boolean;
    valid?: boolean;
    save: () => Promise<void>;
    onclose?: () => void;
    children: Snippet;
  }

  let {
    open = $bindable(false),
    headline,
    dirty,
    valid = true,
    save,
    onclose,
    children,
  }: Props = $props();
  let discarding = $state(false);
  let saving = $state(false);
  let error = $state("");

  function close() {
    open = false;
    error = "";
    discarding = false;
    onclose?.();
  }
  function guard() {
    discarding = dirty;
    return !dirty;
  }
  async function commit() {
    if (saving || !valid || !dirty) return;
    saving = true;
    error = "";
    try {
      await save();
      close();
    } catch (cause) {
      error = "Couldn't save changes. " + errorText(cause);
    } finally {
      saving = false;
    }
  }
</script>

<Dialog
  bind:open
  {headline}
  dismissible={!saving}
  beforeClose={guard}
  onclose={close}
  confirmLabel={saving ? "Saving…" : "Save"}
  confirmDisabled={!valid || !dirty || saving}
  onconfirm={commit}
>
  <div inert={saving}>{@render children()}</div>
  {#if error}
    <p
      class="mt-3 text-error"
      role="alert"
      {@attach (node) => node.scrollIntoView({ block: "nearest" })}
    >
      {error}
    </p>
  {/if}
</Dialog>
<Dialog
  bind:open={discarding}
  role="alertdialog"
  headline="Discard changes?"
  dismissLabel="Keep editing"
  confirmLabel="Discard"
  onconfirm={close}
>
  <p>Your changes haven't been saved.</p>
</Dialog>

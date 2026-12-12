<!--
  A text file's content, read-only: highlighted, with line numbers, and with
  Copy and Show in folder. A file that has no text to show says so and offers
  to open it instead. A centred Overlay sized for reading: it takes the window
  on a compact one and stops at the content width on a wide one.
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { duration } from "$lib/design/tokens";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import Overlay from "$lib/ui/Overlay.svelte";
  import EmptyState from "../../common/EmptyState.svelte";
  import { saveToDevice } from "../save-to-device";
  import { fileIcon } from "../message/file-icon";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { openFile, showInExplorer } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import type { FilePreview } from "$lib/platform/types";
  import { highlight } from "$lib/chat/rich-text";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";
  import { fileNameFromPath, fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    open: boolean;
    preview: FilePreview | null;
    path: string;
    loading: boolean;
    onclose: () => void;
  }

  let { open = $bindable(false), preview, path, loading, onclose }: Props = $props();

  const uid = $props.id();
  let copied = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  // Map common extensions to highlight.js language names
  const EXT_MAP: Record<string, string> = {
    js: "javascript",
    ts: "typescript",
    jsx: "javascript",
    tsx: "typescript",
    py: "python",
    rb: "ruby",
    rs: "rust",
    go: "go",
    java: "java",
    kt: "kotlin",
    swift: "swift",
    cs: "csharp",
    cpp: "cpp",
    c: "c",
    h: "c",
    php: "php",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    ps1: "shell",
    json: "json",
    yaml: "yaml",
    yml: "yaml",
    toml: "ini",
    xml: "xml",
    html: "xml",
    htm: "xml",
    css: "css",
    scss: "scss",
    less: "less",
    sql: "sql",
    md: "markdown",
    txt: "",
    csv: "",
    log: "",
    svelte: "xml",
    vue: "xml",
    dockerfile: "bash",
    makefile: "makefile",
    gitignore: "",
    env: "bash",
  };

  const name = $derived(preview?.name ?? fileNameFromPath(path, "File"));
  const ext = $derived((preview?.extension ?? "").replace(".", "").toLowerCase());
  const lang = $derived(EXT_MAP[ext] ?? "");
  const facts = $derived(
    preview
      ? [
          fileSizeStr(preview.size_bytes),
          preview.line_count
            ? `${preview.line_count} line${preview.line_count === 1 ? "" : "s"}`
            : "",
          lang,
          preview.truncated ? "beginning only" : "",
        ].filter(Boolean)
      : [],
  );
  const lineNumbers = $derived(
    preview?.content
      ? Array.from({ length: preview.content.split("\n").length }, (_, index) => index + 1)
      : [],
  );

  async function handleCopy() {
    if (!preview?.content) return;
    try {
      await copyToClipboard(preview.content);
    } catch (error) {
      notify(`Couldn't copy: ${errorText(error)}`);
      return;
    }
    copied = true;
    notify("Copied to clipboard");
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied = false), 2 * duration["extra-long1"]);
  }

  onDestroy(() => clearTimeout(copiedTimer));

  function showInFolder() {
    showInExplorer(path).catch((error) => notify(`Couldn't show the file: ${errorText(error)}`));
  }

  function openWithDefaultApp() {
    openFile(path).catch((error) => notify(`Couldn't open the file: ${errorText(error)}`));
  }
</script>

<Overlay
  bind:open
  aria-labelledby="{uid}-name"
  {onclose}
  class="w-full h-full max-w-(--app-content-max-width) overflow-hidden flex flex-col bg-surface-container-high text-on-surface rounded-extra-large shadow-level3"
>
  {#snippet children({ close })}
    <header class="app-bar ps-4 gap-0">
      <span class="inline-flex text-primary"><Icon name={fileIcon(name)} /></span>
      <div class="min-w-0 flex-1 px-3">
        <h2 id="{uid}-name" class="truncate type-title-medium">{name}</h2>
        {#if facts.length > 0}
          <p class="truncate text-on-surface-variant tabular-nums type-body-small">
            {facts.join(" · ")}
          </p>
        {/if}
      </div>
      {#if preview?.content}
        <IconButton
          title={copied ? "Copied" : preview.truncated ? "Copy preview" : "Copy all"}
          onclick={handleCopy}
        >
          <Icon name={copied ? "check" : "content_copy"} />
        </IconButton>
      {/if}
      {#if IS_MOBILE && !loading}
        <IconButton title="Save" onclick={() => saveToDevice([{ path, type: "file" }])}>
          <Icon name="download" />
        </IconButton>
      {:else if preview?.content}
        <IconButton title="Show in folder" onclick={showInFolder}>
          <Icon name="folder_open" />
        </IconButton>
      {/if}
      <IconButton title={IS_MOBILE ? "Close" : "Close (Esc)"} aria-label="Close" onclick={close}>
        <Icon name="close" />
      </IconButton>
    </header>

    <div
      class="flex flex-1 min-h-0 mx-2 mb-2 rounded-large bg-surface-container-lowest overflow-hidden"
    >
      {#if loading}
        <div class="flex-1 grid place-items-center">
          <LoadingIndicator aria-label="Loading the preview" />
        </div>
      {:else if preview?.content}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          class="code flex flex-1 items-start min-w-0 overflow-auto type-body-medium"
          tabindex="0"
          role="region"
          aria-label="Content of {name}"
        >
          <div
            class="sticky start-0 flex flex-col shrink-0 py-4 px-3 bg-surface-container-lowest text-on-surface-variant tabular-nums text-end select-none"
            aria-hidden="true"
          >
            {#each lineNumbers as number (number)}<span>{number}</span>{/each}
          </div>
          <pre class="flex-1 py-4 pe-4 select-text cursor-text"><code
              {@attach highlight(lang, preview.content)}></code></pre>
        </div>
      {:else}
        <EmptyState icon="visibility_off" title="No preview for this file">
          <p>
            {IS_MOBILE
              ? "Open this file in another app on your device."
              : "Show the file in its folder to open it with another app."}
          </p>
          {#snippet actions()}
            <Button variant="tonal" onclick={IS_MOBILE ? openWithDefaultApp : showInFolder}>
              <Icon name={IS_MOBILE ? "open_in_new" : "folder_open"} />
              {IS_MOBILE ? "Open" : "Show in folder"}
            </Button>
          {/snippet}
        </EmptyState>
      {/if}
    </div>
  {/snippet}
</Overlay>

<style>
  .code {
    font-family: var(--app-font-mono);
  }
  pre {
    font: inherit;
  }
</style>

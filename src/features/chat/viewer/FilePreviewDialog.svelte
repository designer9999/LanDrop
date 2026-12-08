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
  import { fileIcon } from "../message/file-icon";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { openFile, showInExplorer } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import type { FilePreview } from "$lib/platform/types";
  import { loadHighlighter } from "$lib/chat/rich-text";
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

  /**
   * Attachment that (re-)highlights the code block whenever the content or
   * language changes. highlight.js is loaded on first use (shared with chat
   * code blocks); until it arrives, and if it cannot be loaded, the plain
   * text is shown.
   */
  function highlight(content: string, language: string) {
    return (node: HTMLElement) => {
      let cancelled = false;
      node.textContent = content;
      node.className = language ? `language-${language}` : "";
      loadHighlighter()
        .then((hljs) => {
          if (cancelled) return;
          node.textContent = content;
          // hljs refuses to re-highlight a node it has already processed.
          node.removeAttribute("data-highlighted");
          hljs.highlightElement(node);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    };
  }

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
  class="file-preview flex flex-col bg-surface-container-high text-on-surface rounded-extra-large shadow-level3"
>
  {#snippet children({ close })}
    <header class="head">
      <span class="head-icon"><Icon name={fileIcon(name)} /></span>
      <div class="head-text">
        <h2 id="{uid}-name" class="head-name type-title-medium">{name}</h2>
        {#if facts.length > 0}
          <p class="head-facts type-body-small">{facts.join(" · ")}</p>
        {/if}
      </div>
      {#if preview?.content}
        <IconButton title={copied ? "Copied" : "Copy all"} onclick={handleCopy}>
          <Icon name={copied ? "check" : "content_copy"} />
        </IconButton>
      {/if}
      {#if !IS_MOBILE}
        <IconButton title="Show in folder" onclick={showInFolder}>
          <Icon name="folder_open" />
        </IconButton>
      {/if}
      <IconButton title="Close (Esc)" aria-label="Close" onclick={close}>
        <Icon name="close" />
      </IconButton>
    </header>

    <div class="body">
      {#if loading}
        <div class="state"><LoadingIndicator aria-label="Loading the preview" /></div>
      {:else if preview?.content}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div class="code" tabindex="0" role="region" aria-label="Content of {name}">
          <div class="numbers" aria-hidden="true">
            {#each lineNumbers as number (number)}<span>{number}</span>{/each}
          </div>
          <pre><code {@attach highlight(preview.content, lang)}>{preview.content}</code></pre>
        </div>
      {:else}
        <EmptyState icon="visibility_off" title="No preview for this file">
          <p>LanDrop shows text and code. Open this one with the app your system uses for it.</p>
          {#snippet actions()}
            <Button variant="tonal" onclick={openWithDefaultApp}>
              <Icon name="open_in_new" />
              Open
            </Button>
          {/snippet}
        </EmptyState>
      {/if}
    </div>
  {/snippet}
</Overlay>

<style>
  /* The surface belongs to Overlay; only its size is set here. */
  :global(.file-preview) {
    inline-size: 100%;
    max-inline-size: var(--app-content-max-width);
    block-size: 100%;
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: var(--md-comp-app-bar-icon-button-space);
    min-block-size: var(--md-comp-app-bar-small-container-height);
    padding-inline: var(--md-sys-measurement-space200) var(--md-sys-measurement-space100);
  }
  .head-icon {
    display: inline-flex;
    color: var(--md-sys-color-primary);
  }
  .head-text {
    flex: 1;
    min-inline-size: 0;
    padding-inline: var(--md-sys-measurement-space150);
  }
  .head-text h2,
  .head-text p {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .head-facts {
    color: var(--md-sys-color-on-surface-variant);
    font-variant-numeric: tabular-nums;
  }

  .body {
    flex: 1;
    display: flex;
    min-block-size: 0;
    margin: 0 var(--md-sys-measurement-space100) var(--md-sys-measurement-space100);
    border-radius: var(--md-sys-shape-corner-large);
    background-color: var(--md-sys-color-surface-container-lowest);
    overflow: hidden;
  }
  .state {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .code {
    flex: 1;
    display: flex;
    align-items: flex-start;
    min-inline-size: 0;
    overflow: auto;
    font: var(--md-sys-typescale-body-medium);
    font-family: var(--app-font-mono);
  }
  .numbers {
    position: sticky;
    inset-inline-start: 0;
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    padding: var(--md-sys-measurement-space200) var(--md-sys-measurement-space150);
    background-color: var(--md-sys-color-surface-container-lowest);
    color: var(--md-sys-color-on-surface-variant);
    font-variant-numeric: tabular-nums;
    text-align: end;
    user-select: none;
  }
  pre {
    flex: 1;
    margin: 0;
    padding: var(--md-sys-measurement-space200) var(--md-sys-measurement-space200)
      var(--md-sys-measurement-space200) 0;
    font: inherit;
    white-space: pre;
    user-select: text;
    cursor: text;
  }
</style>

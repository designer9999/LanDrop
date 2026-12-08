<!--
  Message text: links, inline code and highlighted code blocks with Copy.
  Tokens become elements — message text is never parsed as HTML.

  `trailing` is the message's time line. It floats at the end of the text, so
  it shares the last line when there is room and takes its own when not, and
  the bubble is always wide enough for it.
-->
<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import { duration } from "$lib/design/tokens";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { loadHighlighter, tokenizeMessage } from "$lib/chat/rich-text";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { openChatLink } from "$lib/platform/files";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  interface Props {
    text: string;
    trailing?: Snippet;
  }

  let { text, trailing }: Props = $props();

  const tokens = $derived(tokenizeMessage(text));
  let copiedBlock = $state<number | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Highlight `code` into the node; re-runs with the new text when a message is
   * edited. highlight.js loads only once a message contains a code block, and
   * the plain text stays if it cannot be loaded.
   */
  function highlight(lang: string, code: string) {
    return (node: HTMLElement) => {
      let cancelled = false;
      node.textContent = code;
      loadHighlighter()
        .then((hljs) => {
          if (cancelled) return;
          node.textContent = code;
          node.removeAttribute("data-highlighted");
          if (lang && hljs.getLanguage(lang)) node.classList.add(`language-${lang}`);
          hljs.highlightElement(node);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    };
  }

  async function copyBlock(index: number, value: string) {
    try {
      await copyToClipboard(value);
    } catch (error) {
      notify(`Couldn't copy: ${errorText(error)}`);
      return;
    }
    copiedBlock = index;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copiedBlock = null), 2 * duration["extra-long1"]);
  }

  onDestroy(() => clearTimeout(copiedTimer));

  async function open(event: MouseEvent, href: string) {
    event.preventDefault();
    event.stopPropagation();
    try {
      await openChatLink(href);
    } catch (error) {
      notify(`Couldn't open link: ${errorText(error)}`);
    }
  }
</script>

<div class="rich">
  {#each tokens as token, index (index)}
    {#if token.type === "text"}{token.value}{:else if token.type === "link"}<a
        href={token.href}
        onclick={(event) => open(event, token.href)}
      >
        {token.value}
      </a>{:else if token.type === "code"}<code class="code-inline inset-tint">
        {token.value}
      </code>{:else}
      <div class="code">
        <div class="code-head">
          <span class="type-label-medium">{token.lang || "code"}</span>
          <Button
            variant="text"
            size="xsmall"
            aria-label={copiedBlock === index ? "Code copied" : "Copy code"}
            onclick={(event) => {
              event.stopPropagation();
              void copyBlock(index, token.value);
            }}
          >
            <Icon name={copiedBlock === index ? "check" : "content_copy"} />
            {copiedBlock === index ? "Copied" : "Copy"}
          </Button>
        </div>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre tabindex="0" aria-label="Code"><code {@attach highlight(token.lang, token.value)}
          ></code></pre>
      </div>
    {/if}
  {/each}{#if trailing}<span class="rich-trailing">{@render trailing()}</span>{/if}
</div>

<style>
  .rich {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  /* The floated time line clears itself, so the bubble wraps it. */
  .rich::after {
    content: "";
    display: block;
    clear: both;
  }
  .rich-trailing {
    float: right;
    display: inline-flex;
    /* Down to the bottom of the text's last line, clear of its last word. */
    margin-block-start: calc(
      var(--rich-text-line-height, var(--md-sys-typescale-body-large-line-height)) -
        var(--md-sys-typescale-body-small-line-height)
    );
    margin-inline-start: var(--md-sys-measurement-space150);
    white-space: nowrap;
  }

  a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: var(--md-sys-measurement-space25);
    cursor: pointer;
  }
  .code-inline {
    padding: 0 var(--md-sys-measurement-space50);
    border-radius: var(--md-sys-shape-corner-extra-small);
    font: var(--md-sys-typescale-body-medium);
    font-family: var(--app-font-mono);
  }

  /* A code block is a surface of its own inside the bubble. */
  .code {
    margin-block: var(--md-sys-measurement-space75);
    border-radius: var(--md-sys-shape-corner-medium);
    background-color: var(--md-sys-color-surface-container-lowest);
    color: var(--md-sys-color-on-surface);
    overflow: hidden;
    white-space: normal;
  }
  .code-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-inline: var(--md-sys-measurement-space150) var(--md-sys-measurement-space50);
    color: var(--md-sys-color-on-surface-variant);
  }
  pre {
    max-block-size: var(--app-log-max-height);
    margin: 0;
    padding: 0 var(--md-sys-measurement-space150) var(--md-sys-measurement-space150);
    overflow: auto;
    font: var(--md-sys-typescale-body-medium);
    font-family: var(--app-font-mono);
    white-space: pre;
  }
</style>

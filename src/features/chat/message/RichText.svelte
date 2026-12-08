<!--
  Message text: links, inline code and highlighted code blocks with Copy and
  a line-wrap toggle. Tokens become elements — message text is never parsed
  as HTML. While a search is on, what matches it is marked: the marks are
  text segments too (`markMatches`), and a code block with a match shows its
  plain text with the marks instead of its syntax colours.

  `trailing` is the message's time line. It floats at the end of the text, so
  it shares the last line when there is room and takes its own when not, and
  the bubble is always wide enough for it.
-->
<script lang="ts">
  import { onDestroy, untrack, type Snippet } from "svelte";
  import { duration } from "$lib/design/tokens";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { loadHighlighter, markMatches, tokenizeMessage, type Segment } from "$lib/chat/rich-text";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { openChatLink } from "$lib/platform/files";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  interface Props {
    text: string;
    /** The search being run: what matches it is marked. */
    query?: string;
    trailing?: Snippet;
  }

  let { text, query = "", trailing }: Props = $props();

  const tokens = $derived(markMatches(tokenizeMessage(text), query));
  let copiedBlock = $state<number | null>(null);
  /** Code blocks, by token index, whose long lines wrap instead of scrolling sideways. */
  let wrapped = $state<Record<number, boolean>>({});
  /** Code blocks, by token index, with more code beyond their start or end edge. */
  let edges = $state<Record<number, { start: boolean; end: boolean }>>({});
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

  /**
   * Note the sides of a code block that have more code beyond them, so the
   * block shows a fade there instead of looking cut off. Measured again on
   * scroll, on resize and when wrapping is switched (`wrap` changes).
   */
  function scrollEdges(index: number, wrap: boolean) {
    return (node: HTMLElement) => {
      const update = () => {
        const hidden = node.scrollWidth - node.clientWidth;
        const start = !wrap && node.scrollLeft > 1;
        const end = !wrap && node.scrollLeft < hidden - 1;
        // Read without subscribing: the attachment must not re-run on its own writes.
        const known = untrack(() => edges[index]);
        if (known?.start !== start || known.end !== end) edges[index] = { start, end };
      };
      update();
      node.addEventListener("scroll", update, { passive: true });
      const resize = new ResizeObserver(update);
      resize.observe(node);
      return () => {
        node.removeEventListener("scroll", update);
        resize.disconnect();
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

{#snippet marked(
  segments: Segment[],
)}{#each segments as segment, index (index)}{#if segment.match}<mark class="match">
        {segment.text}
      </mark>{:else}{segment.text}{/if}{/each}{/snippet}

<div class="rich">
  {#each tokens as token, index (index)}
    {#if token.type === "text"}{@render marked(token.segments)}{:else if token.type === "link"}<a
        href={token.href}
        onclick={(event) => open(event, token.href)}
      >
        {@render marked(token.segments)}
      </a>{:else if token.type === "code"}<code class="code-inline inset-tint">
        {@render marked(token.segments)}
      </code>{:else}
      {@const wrap = wrapped[index] ?? false}
      <div class="code">
        <div class="code-head">
          <span class="code-lang type-label-medium">{token.lang || "code"}</span>
          <IconButton
            size="xsmall"
            title="Wrap long lines"
            selected={wrap}
            onclick={(event) => {
              event.stopPropagation();
              wrapped[index] = !wrap;
            }}
          >
            <Icon name="wrap_text" />
          </IconButton>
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
        <div
          class="code-body"
          class:code-more-start={edges[index]?.start}
          class:code-more-end={edges[index]?.end}
        >
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <pre
            class:code-wrap={wrap}
            tabindex="0"
            aria-label="Code"
            {@attach scrollEdges(
              index,
              wrap,
            )}>{#if token.segments.some((segment) => segment.match)}<code
                >{@render marked(token.segments)}</code
              >{:else}<code {@attach highlight(token.lang, token.value)}></code>{/if}</pre>
        </div>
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

  /* A search match: the tertiary container, which differs in hue from every
     bubble (primary container, surface, error container) and from inline code. */
  .match {
    border-radius: var(--md-sys-shape-corner-extra-small);
    background-color: var(--md-sys-color-tertiary-container);
    color: var(--md-sys-color-on-tertiary-container);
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
    gap: var(--md-sys-measurement-space25);
    padding-inline: var(--md-sys-measurement-space150) var(--md-sys-measurement-space50);
    color: var(--md-sys-color-on-surface-variant);
  }
  .code-lang {
    flex: 1;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* A block that scrolls sideways fades out at each side with more code
     beyond it, and keeps a scrollbar in the outline colour: it reads as
     "more this way", not as code cut off at the bubble's edge. */
  .code-body {
    position: relative;
  }
  .code-body::before,
  .code-body::after {
    content: "";
    position: absolute;
    inset-block: 0 var(--app-scrollbar-size);
    inline-size: var(--app-code-scroll-fade);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--app-motion-spring-fast-effects);
  }
  .code-body::before {
    inset-inline-start: 0;
    background: linear-gradient(
      to right,
      var(--md-sys-color-surface-container-lowest),
      transparent
    );
  }
  .code-body::after {
    inset-inline-end: 0;
    background: linear-gradient(to left, var(--md-sys-color-surface-container-lowest), transparent);
  }
  .code-more-start::before,
  .code-more-end::after {
    opacity: 1;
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
  pre::-webkit-scrollbar-thumb {
    background: var(--md-sys-color-outline);
  }
  .code-wrap {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>

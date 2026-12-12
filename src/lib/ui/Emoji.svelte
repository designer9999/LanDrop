<!-- The same glyph is a menu preview, a reaction or a replayable message. -->
<script lang="ts">
  import { EMOJI, animatedGlyph } from "$lib/chat/emoji";
  import { emojiInk as ink } from "$lib/design/tokens";

  let { emoji, play = false }: { emoji: string; play?: boolean } = $props();
  const id = $props.id();
  const glyph = $derived(animatedGlyph(emoji));
  const motion = $derived(glyph && EMOJI[glyph][1]);
  const face = $derived("😁😂😍😎😉😮🥺😭😅😊".includes(emoji) && !!glyph);
  const happy = $derived(["😂", "😅", "😁", "😊"].includes(emoji));
</script>

<span class="emoji" class:play data-effect={motion} aria-hidden="true">
  {#if glyph === "🙏" || glyph === "👍" || glyph === "👎"}
    <svg viewBox="0 0 64 64" fill="url(#{id})">
      <defs>
        <linearGradient {id} x1=".35" y1="0" x2=".55" y2="1">
          <stop stop-color={ink.light} />
          <stop offset=".45" stop-color={ink.sun} />
          <stop offset="1" stop-color={ink.shade} />
        </linearGradient>
      </defs>
      {#if glyph === "🙏"}
        {#each [false, true] as right (right)}
          <g transform={right ? "translate(64 0) scale(-1 1)" : undefined}>
            <g class="palm">
              <path d="M9 45L16 31L22 9C24 1 31 1 31 9V36Q31 43 24 49L18 55Z" />
              <path
                d="M30 21Q27 18 25 24L22 34L18 39"
                fill="none"
                stroke={ink.shade}
                stroke-width="3"
                stroke-linecap="round"
              />
              <path
                fill={ink.water}
                d="M2 55L8 41Q9 39 11 40L24 51Q26 52 24 55L18 62H5Q1 62 2 55"
              />
              <path
                fill={ink.ink}
                opacity=".24"
                d="M2 55L8 41L11 43L7 55Q6 59 20 59L18 62H5Q1 62 2 55"
              />
            </g>
          </g>
        {/each}
      {:else}
        <g transform={glyph === "👎" ? "rotate(180 32 32)" : undefined}>
          <path
            d="M13 28Q26 23 30 7C32-1 41 2 41 12Q41 17 38 23H53C62 23 64 31 59 35Q63 42 56 46Q59 52 52 55Q53 61 45 61H31Q25 61 13 55Z"
          />
          <path
            d="M59 35H47M56 46H45M52 55H43"
            fill="none"
            stroke={ink.shade}
            stroke-width="3"
            stroke-linecap="round"
          />
          <rect x="3" y="26" width="13" height="32" rx="4" fill={ink.water} />
          <circle cx="9.5" cy="51" r="2.4" fill={ink.white} />
        </g>
      {/if}
    </svg>
  {:else if glyph === "🔥"}
    <svg viewBox="0 0 64 64">
      <defs>
        <linearGradient {id} x2="0" y2="1">
          <stop stop-color={ink.heart} />
          <stop offset=".65" stop-color={ink.shade} />
          <stop offset="1" stop-color={ink.sun} />
        </linearGradient>
      </defs>
      <path
        fill="url(#{id})"
        d="M8 39Q8 28 17 19Q16 27 21 30C32 21 31 10 27 1Q45 8 45 29Q50 27 50 21Q56 29 56 39A24 23 0 0 1 8 39"
      />
      <path
        class="expression"
        fill={ink.light}
        d="M19 49C19 39 33 36 34 23Q36 35 42 40C53 54 35 67 24 58Q19 55 19 49"
      />
    </svg>
  {:else if glyph === "💧"}
    <svg viewBox="0 0 64 64" fill="none">
      <defs>
        <linearGradient {id} x1=".2" y1="0" x2=".8" y2="1">
          <stop stop-color={ink.water} />
          <stop offset="1" stop-color="var(--md-sys-color-primary)" />
        </linearGradient>
      </defs>
      <path
        fill="url(#{id})"
        d="M30 3Q32 1 34 3C40 13 56 25 56 39A24 23 0 0 1 8 39C8 25 24 13 30 3"
      />
      <path
        d="M15 36Q16 29 24 21"
        stroke={ink.white}
        opacity=".75"
        stroke-width="4"
        stroke-linecap="round"
      />
      <g class="expression" stroke={ink.ink} stroke-width="4" stroke-linecap="round">
        <path d="M22 37v3m20-3v3M27 46q5 6 10 0" />
      </g>
    </svg>
  {:else if face || glyph === "❤️"}
    <svg viewBox="0 0 64 64" fill={ink.ink}>
      <defs>
        <radialGradient {id} cx=".42" cy=".28" r=".73">
          <stop stop-color={ink.light} />
          <stop offset=".6" stop-color={ink.sun} />
          <stop offset="1" stop-color={ink.shade} />
        </radialGradient>
        <linearGradient id="{id}-red" x2=".25" y2="1">
          <stop stop-color={ink.tongue} />
          <stop offset=".5" stop-color={ink.heart} />
          <stop offset="1" stop-color={ink.ruby} />
        </linearGradient>
      </defs>
      {#snippet heart()}
        <path
          fill="url(#{id}-red)"
          d="M32 59C29 59 3 42 3 23 3 6 22 0 32 15 42 0 61 6 61 23 61 42 35 59 32 59Z"
        />
        <path
          d="M10 23Q11 15 18 14"
          fill="none"
          stroke={ink.white}
          stroke-width="4"
          opacity=".8"
          stroke-linecap="round"
        />
      {/snippet}
      {#if !face}
        {@render heart()}
      {:else}
        <circle cx="32" cy="32" r="30" fill="url(#{id})" />
        <ellipse
          cx="20"
          cy="11"
          rx="7"
          ry="2.2"
          fill={ink.white}
          opacity=".62"
          transform="rotate(-25 20 11)"
        />
        <g class="expression" stroke-linecap="round" stroke-linejoin="round">
          <ellipse cx="13" cy="36" rx="6" ry="3.6" fill={ink.cheek} opacity=".6" />
          <ellipse cx="51" cy="36" rx="6" ry="3.6" fill={ink.cheek} opacity=".6" />
          {#if emoji === "😎"}
            <path d="M5 21Q18 19 32 22Q46 19 59 21L58 26C54 42 34 39 34 26H30C30 39 10 42 6 26Z" />
            <path d="M13 27L16 24M38 29L43 24" stroke={ink.white} stroke-width="3" opacity=".72" />
          {:else}
            {#each [false, true] as right (right)}
              <g transform={right ? "translate(64 0) scale(-1 1)" : undefined}>
                {#if emoji === "😍"}
                  <g transform="translate(6 15) scale(.43)">{@render heart()}</g>
                {:else if emoji === "🥺"}
                  <path d="M12 19Q21 19 24 13" fill="none" stroke={ink.ink} stroke-width="3" />
                  <circle cx="20" cy="30" r="8" />
                  <circle cx="17" cy="27" r="3.5" fill={ink.white} />
                  <circle cx="23" cy="33" r="1.7" fill={ink.white} />
                {:else if emoji === "😭"}
                  <path d="M13 26H24L23 57Q17 55 13 51Z" fill={ink.water} />
                  <path
                    d="M11 26Q15 22 25 26M11 18Q17 18 21 13"
                    fill="none"
                    stroke={ink.ink}
                    stroke-width="3.5"
                  />
                {:else if happy || (emoji === "😉" && right)}
                  <path d="M14 29Q19 19 25 29" fill="none" stroke={ink.ink} stroke-width="4.5" />
                {:else}
                  <ellipse cx="20" cy="26" rx="4" ry="6" />
                  <circle cx="19" cy="24" r="1.6" fill={ink.white} />
                {/if}
              </g>
            {/each}
          {/if}
          {#if emoji === "😮" || emoji === "😭"}
            <ellipse cx="32" cy="44" rx={emoji === "😭" ? 10 : 7} ry="10" />
            <ellipse cx="32" cy="49" rx="5" ry="3" fill={ink.tongue} />
          {:else if emoji === "🥺"}
            <path d="M26 47Q32 40 38 47" fill="none" stroke={ink.ink} stroke-width="3.6" />
          {:else if ["😉", "😊", "😎"].includes(emoji)}
            <path d="M21 41Q32 53 44 40" fill="none" stroke={ink.ink} stroke-width="4" />
          {:else}
            <path d="M14 36Q32 40 50 36C49 58 15 60 14 36Z" />
            <path d="M16 36Q32 39 48 36L46 41Q32 44 18 41Z" fill={ink.white} />
            <path d="M22 50Q32 42 42 50Q32 57 22 50" fill={ink.tongue} />
          {/if}
          {#if emoji === "😂" || emoji === "😅"}
            {#each emoji === "😂" ? ["translate(3 28) rotate(25 6 8)", "translate(49 28) rotate(-25 6 8)"] : ["translate(47 5)"] as transform (transform)}
              <g {transform}>
                <path d="M6 0C5 3 0 8 0 12A6 6 0 0 0 12 12C12 8 7 3 6 0" fill={ink.water} />
                <path d="M3 12L4 9" stroke={ink.white} stroke-width="2" />
              </g>
            {/each}
          {/if}
        </g>
      {/if}
    </svg>
  {:else}
    <span class="native">{emoji}</span>
  {/if}
  {#if play && glyph}
    <svg class="sparks" viewBox="0 0 80 80" fill="currentColor">
      <path
        d="M9 9Q9 18 1 18Q9 18 9 27Q9 18 17 18Q9 18 9 9M65 1Q65 10 56 10Q65 10 65 19Q65 10 74 10Q65 10 65 1"
      />
      <circle cx="73" cy="57" r="3.5" /><circle cx="15" cy="69" r="3" />
    </svg>
  {/if}
</span>

<style>
  .emoji {
    display: inline-flex;
    flex: none;
    position: relative;
    inline-size: 1em;
    block-size: 1em;
    line-height: 1;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    vertical-align: middle;
    --effect: ld-emoji-bounce;
  }
  /* A colour font can have an advance wider than 1em. Centre that full
     advance within the slot instead of letting it widen a grid track. */
  .native {
    flex: none;
    font-family: "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", emoji, sans-serif;
    white-space: nowrap;
  }
  .emoji > svg {
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .sparks {
    position: absolute;
    inset: 0;
    opacity: 0;
    color: var(--md-sys-color-primary);
  }
  [data-effect="laugh"] {
    --effect: ld-emoji-laugh;
  }
  [data-effect="beat"] {
    --effect: ld-emoji-beat;
  }
  [data-effect="sway"] {
    --effect: ld-emoji-sway;
  }
  [data-effect="flicker"] {
    --effect: ld-emoji-flicker;
  }
  [data-effect="launch"] {
    --effect: ld-emoji-launch;
  }

  @media (prefers-reduced-motion: no-preference) {
    .play .palm,
    :global(button:is(:hover, :focus-visible)) .emoji:not(.play) .palm {
      transform-origin: 50% 80%;
      animation: fold var(--md-sys-motion-duration-extra-long3) var(--md-sys-motion-easing-standard);
    }
    .play[data-effect],
    :global(button:is(:hover, :focus-visible)) .emoji:not(.play)[data-effect] {
      animation: var(--effect) var(--md-sys-motion-duration-extra-long3)
        var(--md-sys-motion-easing-standard);
    }
    .play .expression,
    :global(button:is(:hover, :focus-visible)) .emoji:not(.play) .expression {
      animation: smile var(--md-sys-motion-duration-extra-long2)
        var(--md-sys-motion-easing-standard);
    }
    .play .sparks {
      animation: sparkle var(--md-sys-motion-duration-extra-long3)
        var(--md-sys-motion-easing-standard);
    }
  }

  @keyframes fold {
    18%,
    54% {
      transform: rotate(-12deg);
    }
    34%,
    70% {
      transform: rotate(0deg);
    }
  }

  @keyframes smile {
    24% {
      transform: translateY(-5%);
    }
    52% {
      transform: translateY(3%);
    }
    72% {
      transform: translateY(-2%);
    }
  }
  @keyframes sparkle {
    0%,
    12% {
      opacity: 0;
      transform: scale(0.65) rotate(-20deg);
    }
    30% {
      opacity: 1;
    }
    80%,
    100% {
      opacity: 0;
      transform: scale(1.55) rotate(12deg);
    }
  }
  @keyframes -global-ld-emoji-bounce {
    12% {
      transform: translateY(6%) scale(1.1, 0.88);
    }
    34% {
      transform: translateY(-18%) scale(0.96, 1.12) rotate(-8deg);
    }
    54% {
      transform: translateY(3%) scale(1.08, 0.95);
    }
    73% {
      transform: translateY(-5%) rotate(4deg);
    }
  }
  @keyframes -global-ld-emoji-laugh {
    14%,
    48% {
      transform: rotate(-13deg) scale(1.14);
    }
    30%,
    65% {
      transform: rotate(10deg) translateY(-8%);
    }
  }
  @keyframes -global-ld-emoji-beat {
    15%,
    52% {
      transform: scale(1.23);
    }
    30%,
    72% {
      transform: scale(0.95);
    }
  }
  @keyframes -global-ld-emoji-sway {
    20%,
    56% {
      transform: rotate(-18deg) scale(1.08);
    }
    38%,
    78% {
      transform: rotate(14deg);
    }
  }
  @keyframes -global-ld-emoji-flicker {
    14%,
    48% {
      transform: skewX(6deg) scale(0.92, 1.16);
    }
    27%,
    63% {
      transform: skewX(-8deg) scale(1.1, 0.97);
    }
  }
  @keyframes -global-ld-emoji-launch {
    20% {
      transform: translate(-10%, 10%) scale(0.9);
    }
    48% {
      transform: translate(14%, -14%) scale(1.15);
    }
    75% {
      transform: translate(-3%, 3%);
    }
  }
</style>

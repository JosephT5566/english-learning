<script lang="ts">
  import type { ContextLine } from "$lib/review/presentation";

  let { lines, credit }: { lines: ContextLine[]; credit?: string | null } =
    $props();
</script>

{#if lines.length}
  <div
    class="my-auto flex w-full flex-col gap-2 px-1 py-2 text-left text-slate-800 [overflow-wrap:anywhere]"
  >
    {#each lines as line, index (index)}
      <p
        class:bubble={line.speaker}
        class:reply={line.speaker === "B"}
        class:sentence={!line.speaker}
      >
        {#if line.speaker}
          <span
            class="mb-0.5 block font-mono text-[10px] font-bold tracking-wider text-slate-600"
            >{`${line.speaker} `}</span
          >
        {/if}{#each line.segments as segment, j (j)}{#if segment.bold}<strong
              class="text-[#315f89]">{segment.text}</strong
            >{:else}{segment.text}{/if}{/each}
      </p>
    {/each}
    {#if credit}
      <p class="text-right text-xs text-slate-600">{credit}</p>
    {/if}
  </div>
{/if}

<style>
  .bubble {
    align-self: flex-start;
    max-width: 86%;
    border-radius: 1rem 1rem 1rem 0.375rem;
    padding: 0.5rem 0.75rem;
    background: #e8eef4;
    color: #20394e;
    font-size: 0.9375rem;
    line-height: 1.4;
  }
  .reply {
    align-self: flex-end;
    border-radius: 1rem 1rem 0.375rem 1rem;
    background: #d5e4f2;
  }
  .sentence {
    margin: 0.25rem 0.5rem;
    white-space: pre-line;
    font-size: 1.0625rem;
    line-height: 1.55;
  }
</style>

<script lang="ts">
  import { perf, type PerfSnapshot } from "$lib/engine/perf";

  interface Props {
    enabled: boolean;
    info: () => string;
  }

  let { enabled, info }: Props = $props();
  let text = $state("");

  function format(s: PerfSnapshot): string {
    if (s.frames === 0 && s.brushEvents === 0 && s.compositeCalls === 0) {
      return "PERF idle — draw a stroke to sample";
    }
    const lines = [
      `PERF  ${s.fps.toFixed(1)} fps · frame ${s.frameMsAvg.toFixed(1)}ms avg / ${s.frameMsMax.toFixed(1)} max · rAF ${s.rafMsAvg.toFixed(1)} / ${s.rafMsMax.toFixed(1)}`,
      `draw  ${s.screenMsAvg.toFixed(1)}ms avg / ${s.screenMsMax.toFixed(1)} max · partial ${s.screenPartialPct.toFixed(0)}%`,
      `comp  ${s.compositeMsAvg.toFixed(1)}ms avg / ${s.compositeMsMax.toFixed(1)} max · partial ${s.compositePartialPct.toFixed(0)}% (${s.partialCompositeCalls}/${s.compositeCalls}) · ${Math.round(s.dirtyAreaAvg)} px²`,
      `brush ${s.brushMsAvg.toFixed(2)}ms/ev / ${s.brushMsMax.toFixed(1)} max · ${s.brushEvents} ev · ${s.brushStamps} stamps · commit ${s.commitMsAvg.toFixed(1)}/${s.commitMsMax.toFixed(1)}ms`,
    ];
    return lines.join("\n");
  }

  $effect(() => {
    if (!enabled) return;

    let last = performance.now();
    const update = () => {
      const now = performance.now();
      const snapshot = perf.consume(now - last);
      last = now;
      text = `${format(snapshot)}\n${info()}`;
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  });
</script>

{#if enabled}
  <pre class="perf-hud" aria-hidden="true">{text}</pre>
{/if}

<style>
  .perf-hud {
    position: absolute;
    right: 10px;
    bottom: 10px;
    z-index: 5;
    max-width: min(62vw, 720px);
    margin: 0;
    padding: 8px 10px;
    border: 1px solid rgba(160, 255, 180, 0.25);
    border-radius: 8px;
    background-color: rgba(8, 12, 8, 0.82);
    color: #c8f7d0;
    font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
    font-size: 11px;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    pointer-events: none;
  }
</style>

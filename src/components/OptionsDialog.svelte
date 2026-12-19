<script lang="ts">
  import type { LineTotals, Theme } from '../lib/state/settings.ts';

  interface Props {
    theme: Theme;
    /** Tint clues of impossible lines (SPEC §6.5). */
    showErrors: boolean;
    /** Auto-X finished lines (SPEC §6.5). */
    autoX: boolean;
    /** Number shown next to each clue (SPEC §6.5). */
    lineTotals: LineTotals;
  }
  let { theme = $bindable(), showErrors = $bindable(), autoX = $bindable(), lineTotals = $bindable() }: Props = $props();

  const THEMES: [Theme, string][] = [
    ['system', 'Auto'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ];

  const TOTALS: [LineTotals, string][] = [
    ['off', 'Off'],
    ['sum', 'Sum'],
    ['slack', 'Slack'],
  ];

  let dialog: HTMLDialogElement;

  export function open() {
    dialog.showModal();
  }
</script>

<dialog bind:this={dialog} class="options" aria-labelledby="options-title">
  <h2 id="options-title">Options</h2>
  <fieldset>
    <legend>Theme</legend>
    {#each THEMES as [value, label] (value)}
      <label class="radio"><input type="radio" name="theme" {value} bind:group={theme} /> {label}</label>
    {/each}
  </fieldset>
  <label>
    <input type="checkbox" bind:checked={showErrors} />
    <span>
      Flag impossible lines
      <small>A clue turns red when that line's marks can no longer fit it.</small>
    </span>
  </label>
  <label>
    <input type="checkbox" bind:checked={autoX} />
    <span>
      Auto-X finished lines
      <small>When a line's filled cells match its clue, mark the rest empty.</small>
    </span>
  </label>
  <fieldset class="totals">
    <legend>Line totals</legend>
    {#each TOTALS as [value, label] (value)}
      <label class="radio"><input type="radio" name="line-totals" {value} bind:group={lineTotals} /> {label}</label>
    {/each}
    <small>
      A number at the outer end of every clue. Sum: the fewest cells the clue takes up, gaps included. Slack: the cells left over; any run longer
      than the slack has cells you can already fill.
    </small>
  </fieldset>
  <div class="actions"><button onclick={() => dialog.close()}>Done</button></div>
</dialog>

<style>
  h2 {
    margin: 0 0 1rem;
  }

  fieldset {
    border: none;
    padding: 0;
    margin: 0 0 1rem;
    display: flex;
    gap: 1.25rem;
    flex-wrap: wrap;
  }

  legend {
    font-weight: 600;
    margin-bottom: 0.4rem;
    padding: 0;
  }

  label.radio {
    margin: 0;
    align-items: center;
    gap: 0.35rem;
  }

  input[type='radio'] {
    margin: 0;
    accent-color: var(--accent);
  }

  label {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
    margin-bottom: 0.9rem;
    max-width: 24rem;
    cursor: pointer;
  }

  input[type='checkbox'] {
    margin-top: 0.2rem;
    width: 1.1rem;
    height: 1.1rem;
    accent-color: var(--accent);
  }

  small {
    display: block;
    color: var(--muted);
    margin-top: 0.15rem;
  }

  .totals {
    max-width: 24rem;
  }

  .totals small {
    flex-basis: 100%;
    margin-top: -0.75rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
  }
</style>

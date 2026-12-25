<script lang="ts">
  // One line when a number clearly grew, with the card one click away. Sharing or closing it keeps
  // it away for a month, per site or app.
  import { addDays, isoDate, pctChange } from '../lib/format';
  import { growth, highlight, shareable, type ShareSubject } from '../lib/share';
  import { load, save } from '../lib/storage';
  import Icon from './Icon.svelte';
  import ShareDialog from './ShareDialog.svelte';

  interface Props {
    subject: ShareSubject | null;
    /** Site or app ID the "not now" is remembered for. */
    id: string;
  }
  let { subject, id }: Props = $props();

  const key = $derived(`shareNudge:${id}`);
  const today = isoDate(new Date());
  let hiddenNow = $state<string[]>([]);
  const hidden = $derived(hiddenNow.includes(key) || load(key, '', (v) => typeof v === 'string') > today);
  const best = $derived(subject ? highlight(subject.metrics) : undefined);
  let open = $state(false);

  function later() {
    save(key, addDays(today, 30));
    hiddenNow = [...hiddenNow, key];
  }
</script>

{#if subject && best}
  {#if !hidden}
    <div class="nudge">
      <i class="dot" aria-hidden="true"></i>
      <p><strong>{pctChange(growth(best))}</strong> {best.phrase} vs the previous period. Worth showing off?</p>
      <button class="btn sm" aria-haspopup="dialog" onclick={() => (open = true)}><Icon name="share" size={13} /> Share it</button>
      <button class="btn sm ghost close" aria-label="Hide for a month" title="Hide for a month" onclick={later}><Icon name="x" size={14} /></button>
    </div>
  {/if}
  {#if open}
    <ShareDialog subject={{ ...subject, metrics: shareable(subject.metrics) }} metricId={best.id} onclose={() => (open = false)} onshared={later} />
  {/if}
{/if}

<style>
  .nudge {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 8px 8px 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--signal);
  }
  p {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    color: var(--text-2);
  }
  strong {
    color: var(--text);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .close {
    width: 28px;
    padding: 0;
  }
</style>

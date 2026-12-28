<script lang="ts">
  import { timeAgo } from '../lib/format';
  import { href, router } from '../lib/router.svelte';
  import { SOURCE_LABEL, syncWatch } from '../lib/sync.svelte';
  import Icon from './Icon.svelte';
  import ProgressBar from './ProgressBar.svelte';

  // Sidebar summary of the sync with a Sync now button. Once everything is in and healthy it
  // shrinks to one line: when the last run was.
  const p = $derived(syncWatch.progress);
  const visible = $derived(Boolean(p && (p.summary.sites > 0 || (p.summary.apps ?? 0) > 0)));
  const settled = $derived(Boolean(p && p.phase === 'done' && p.paused.length === 0 && p.summary.issues === 0));
  let failed = $state(false);

  async function syncNow() {
    failed = false;
    try {
      await syncWatch.syncNow();
    } catch {
      failed = true;
    }
  }
  const label = $derived.by(() => {
    if (!p) return '';
    if (p.phase === 'waiting') return 'Waiting for the first sync';
    if (p.phase === 'recent') return `Latest days: ${p.summary.sitesWithRecentData} of ${p.summary.sites} sites`;
    if (p.phase === 'history') return `History ${Math.floor(p.summary.historyPercent)}%`;
    return p.lastRun ? `Synced ${timeAgo(p.lastRun.at)}` : 'Synced';
  });
  const value = $derived(p ? (p.phase === 'recent' || p.phase === 'waiting' ? (p.summary.sitesWithRecentData / Math.max(1, p.summary.sites)) * 100 : p.summary.historyPercent) : 0);
  const note = $derived.by(() => {
    if (!p) return '';
    if (failed) return 'Sync now failed; see Settings → Sync';
    if (p.paused.length) return `${p.paused.map((x) => SOURCE_LABEL[x.source]).join(', ')} paused (rate limited)`;
    if (p.summary.issues) return `${p.summary.issues} ${p.summary.issues === 1 ? 'dataset' : 'datasets'} failing`;
    return '';
  });
</script>

{#if visible && p}
  <div class={['sync', { settled }]}>
    <a class="link" href={href('settings', 'sync')} aria-current={router.view === 'settings' && router.sub === 'sync' ? 'page' : undefined}>
      <div class="top">
        <Icon name="sync" size={14} />
        <span class="label truncate">{label}</span>
      </div>
      {#if !settled}<ProgressBar value={value} tone={p.phase === 'done' ? 'ok' : 'accent'} label="Sync progress" />{/if}
      {#if note}<span class={['note', 'truncate', { err: !p.paused.length }]}>{note}</span>{/if}
    </a>
    <button
      class="btn ghost sm icon now"
      onclick={syncNow}
      disabled={syncWatch.syncing}
      aria-label="Sync now"
      title={syncWatch.syncing ? 'Syncing…' : 'Sync now: pull what is new right away'}
    >
      <Icon name="sync" size={14} class={syncWatch.syncing ? 'spin' : ''} />
    </button>
  </div>
{/if}

<style>
  .sync {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    padding: 4px 4px 4px 8px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text-2);
    font-size: 12px;
  }
  .sync:hover {
    border-color: var(--border-2);
  }
  .link {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-width: 0;
    padding: 4px 0;
    color: inherit;
  }
  .link:hover {
    text-decoration: none;
    color: var(--text);
  }
  .settled .link {
    padding: 2px 0;
    align-self: center;
  }
  .now {
    flex: none;
    width: 28px;
  }
  .now :global(.spin) {
    animation: sync-spin 0.9s linear infinite;
  }
  @keyframes sync-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .now :global(.spin) {
      animation: none;
    }
  }
  .top {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .top :global(.icon) {
    color: var(--accent-text);
  }
  .label {
    font-weight: 500;
    min-width: 0;
  }
  .note {
    color: var(--warn);
    font-size: 11.5px;
  }
  .note.err {
    color: var(--neg);
  }
</style>

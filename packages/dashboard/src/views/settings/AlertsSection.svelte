<script lang="ts">
  // Alert channels: any webhook, or Echobell. Add, test and remove them.
  import Card from '../../components/Card.svelte';
  import EmptyState from '../../components/EmptyState.svelte';
  import ErrorBanner from '../../components/ErrorBanner.svelte';
  import Icon from '../../components/Icon.svelte';
  import Pill from '../../components/Pill.svelte';
  import Segmented from '../../components/Segmented.svelte';
  import Skeleton from '../../components/Skeleton.svelte';
  import { request } from '../../lib/api';
  import { dateTime, timeAgo } from '../../lib/format';
  import { resource } from '../../lib/resource.svelte';
  import type { AlertChannel, AlertChannelsResponse, AlertChannelType } from '../../lib/types';

  const list = resource<AlertChannelsResponse>(() => '/api/alerts');
  const channels = $derived(list.data?.channels ?? []);

  let form = $state<{ type: AlertChannelType; url: string } | null>(null);
  /** The channel (or `new`) a request is running for. */
  let busy = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let error = $state.raw<unknown>(null);

  const NAMES: Record<AlertChannelType, string> = { webhook: 'Webhook', echobell: 'Echobell' };

  async function run(id: string, fn: () => Promise<string | null>) {
    busy = id;
    notice = null;
    error = null;
    try {
      notice = await fn();
    } catch (err) {
      error = err;
    } finally {
      busy = null;
      list.reload();
    }
  }

  function add(e: SubmitEvent) {
    e.preventDefault();
    const body = JSON.stringify(form);
    void run('new', async () => {
      await request('/api/alerts', { method: 'POST', body, contentType: 'application/json' });
      form = null;
      return 'Channel added. Send a test to check it.';
    });
  }

  const test = (c: AlertChannel) =>
    run(c.id, async () => {
      const { notified } = await request<{ notified: boolean }>(`/api/alerts/${encodeURIComponent(c.id)}/test`, { method: 'POST' });
      return notified ? 'Test sent.' : 'Echobell notified nobody. Check that you subscribe to the channel.';
    });

  function remove(c: AlertChannel) {
    if (!window.confirm(`Stop sending alerts to ${c.host}?`)) return;
    void run(c.id, async () => {
      await request(`/api/alerts/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      return null;
    });
  }

  const open = () => {
    form = { type: 'webhook', url: '' };
    notice = null;
    error = null;
  };
</script>

{#snippet addButton()}
  <button class="btn primary sm" onclick={open}><Icon name="plus" size={14} /> Add channel</button>
{/snippet}

<Card title="Alerts" subtitle="Get notified when something needs you." id="settings-alerts">
  {#snippet actions()}
    {#if !form && channels.length}{@render addButton()}{/if}
  {/snippet}

  {#if notice}<p class="notice" role="status">{notice}</p>{/if}
  {#if error}<div class="mb"><ErrorBanner {error} title="That did not work" /></div>{/if}

  {#if form}
    <form onsubmit={add}>
      <Segmented
        label="Channel type"
        size="sm"
        options={[
          { value: 'webhook', label: 'Webhook' },
          { value: 'echobell', label: 'Echobell' },
        ]}
        value={form.type}
        onchange={(v: AlertChannelType) => form && (form.type = v)} />
      <div class="row">
        <label for="af-url">Webhook URL</label>
        <input
          id="af-url"
          class="input"
          type="url"
          placeholder={form.type === 'echobell' ? 'https://hook.echobell.one/t/…' : 'https://example.com/webhook'}
          bind:value={form.url}
          autocomplete="off"
          spellcheck="false"
          required />
        <p class="hint">
          {#if form.type === 'echobell'}
            Notifications and calls on your phone. Copy the URL from your channel in
            <a href="https://echobell.one" target="_blank" rel="noopener noreferrer">Echobell</a>, made by Searchkeep’s maintainer.
          {:else}
            Receives a JSON POST with <code>title</code>, <code>body</code> and <code>type</code>.
          {/if}
        </p>
      </div>
      <div class="form-actions">
        <button class="btn primary sm" type="submit" disabled={busy !== null || !form.url.trim()}>{busy === 'new' ? 'Adding…' : 'Add channel'}</button>
        <button class="btn ghost sm" type="button" onclick={() => (form = null)} disabled={busy !== null}>Cancel</button>
      </div>
    </form>
  {/if}

  {#if list.data}
    {#if channels.length}
      <ul>
        {#each channels as c (c.id)}
          <li>
            <div class="names">
              <span class="name">{NAMES[c.type]}</span>
              <span class="host">{c.host}</span>
            </div>
            {#if c.last}
              <span title={c.last.error ?? dateTime(c.last.at)}><Pill tone={c.last.ok ? 'ok' : 'error'}>{c.last.ok ? 'Delivered' : 'Failed'} {timeAgo(c.last.at)}</Pill></span>
            {/if}
            <div class="ops">
              <button class="btn sm" onclick={() => test(c)} disabled={busy !== null}>{busy === c.id ? 'Sending…' : 'Test'}</button>
              {#if c.origin === 'dashboard'}
                <button class="btn ghost sm icon" onclick={() => remove(c)} disabled={busy !== null} aria-label="Remove {c.host}" title="Remove"><Icon name="trash" size={14} /></button>
              {:else}
                <span class="hint" title="Set in the ALERT_WEBHOOK_URL Worker secret; change it there.">From secret</span>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {:else if !form}
      <EmptyState compact title="No channels yet" icon="bell">
        <p>Send alerts to any webhook, or to your phone with Echobell.</p>
        {#snippet actions()}{@render addButton()}{/snippet}
      </EmptyState>
    {/if}
  {:else if list.error}
    <ErrorBanner error={list.error} retry={list.reload} />
  {:else}
    <Skeleton rows={2} />
  {/if}

  {#snippet footer()}
    <span>Sent when a sync keeps failing, Searchkeep locks, weekly clicks drop 30%, or an app gets a 1–2★ review.</span>
  {/snippet}
</Card>

<style>
  .notice {
    margin: 0 0 14px;
    padding: 9px 12px;
    border-radius: var(--radius-sm);
    background: var(--accent-wash);
    color: var(--text-2);
    font-size: 13px;
  }
  .mb {
    margin-bottom: 14px;
  }
  form {
    display: grid;
    gap: 14px;
    justify-items: start;
    padding: 16px;
    margin-bottom: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .row {
    display: grid;
    gap: 6px;
    width: 100%;
    max-width: 520px;
  }
  label {
    font-size: 13px;
    font-weight: 550;
  }
  .hint {
    margin: 0;
    font-size: 12px;
    color: var(--text-3);
    line-height: 1.45;
  }
  .form-actions,
  .ops {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 12px 0;
    border-top: 1px solid var(--border);
  }
  li:first-child {
    border-top: 0;
  }
  .names {
    display: grid;
    flex: 1;
    min-width: 140px;
  }
  .name {
    font-size: 13.5px;
    font-weight: 550;
  }
  .host {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-3);
    overflow-wrap: anywhere;
  }
</style>

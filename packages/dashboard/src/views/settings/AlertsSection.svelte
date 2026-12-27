<script lang="ts">
  // Opt-in alerts: whether a webhook is set, what is sent, how to receive it on a phone, and a test.
  import Card from '../../components/Card.svelte';
  import CopyButton from '../../components/CopyButton.svelte';
  import ErrorBanner from '../../components/ErrorBanner.svelte';
  import Icon from '../../components/Icon.svelte';
  import Pill from '../../components/Pill.svelte';
  import Skeleton from '../../components/Skeleton.svelte';
  import { apiUrl, request } from '../../lib/api';
  import { dateTime, timeAgo } from '../../lib/format';
  import { resource } from '../../lib/resource.svelte';
  import type { AlertStatusResponse, AlertTestResponse } from '../../lib/types';

  const status = resource<AlertStatusResponse>(() => apiUrl('/api/alerts'));
  const enabled = $derived(Boolean(status.data?.enabled));
  const last = $derived(status.data?.last ?? null);

  let testing = $state(false);
  let result = $state.raw<AlertTestResponse | null>(null);
  let testError = $state.raw<unknown>(null);

  async function sendTest() {
    testing = true;
    result = null;
    testError = null;
    try {
      result = await request<AlertTestResponse>('/api/alerts/test', { method: 'POST' });
    } catch (err) {
      testError = err;
    } finally {
      testing = false;
      status.reload();
    }
  }

  const SECRET = 'ALERT_WEBHOOK_URL';
  const EVENTS = [
    { title: 'Sync keeps failing', text: 'A source has refused or failed several times in a row, for hours.' },
    { title: 'Searchkeep is locked', text: 'The Cloudflare Access setup no longer passes, so syncing stopped.' },
    { title: 'Clicks drop', text: 'Google clicks of a site fell by 30% or more from one week to the next.' },
    { title: 'Low-star reviews', text: 'One of your apps got a new review with one or two stars.' },
  ];
</script>

<Card title="Alerts" subtitle="Problems worth acting on, pushed to a webhook you choose. Off until you set one." id="settings-alerts" busy={status.loading && Boolean(status.data)}>
  {#snippet actions()}
    {#if status.data}<Pill tone={enabled ? 'ok' : 'neutral'}>{enabled ? 'On' : 'Off'}</Pill>{/if}
    {#if enabled}
      <button class="btn sm" onclick={sendTest} disabled={testing}><Icon name="bell" size={14} /> {testing ? 'Sending…' : 'Send a test'}</button>
    {/if}
  {/snippet}
  {#if status.error}
    <ErrorBanner error={status.error} retry={status.reload} />
  {:else if !status.data}
    <Skeleton kind="table" rows={4} />
  {:else}
    <div class="stack">
      {#if testError}
        <ErrorBanner error={testError} title="The test did not arrive" />
      {:else if result}
        <p class="result" role="status">
          {result.notified === false
            ? 'The webhook took the test but notified nobody. Check that you subscribe to the channel and that its conditions let the test through.'
            : 'Test sent. It should arrive within seconds.'}
        </p>
      {/if}
      {#if enabled}
        <p class="muted">
          Sent to <code>{status.data.host}</code>.
          {#if last}
            Last alert <span title={dateTime(last.at)}>{timeAgo(last.at)}</span>: {last.ok ? 'delivered' : `not delivered (${last.error})`}
          {:else}
            Nothing sent yet.
          {/if}
        </p>
      {/if}
      <ul class="events">
        {#each EVENTS as e (e.title)}
          <li><strong>{e.title}</strong><span>{e.text}</span></li>
        {/each}
      </ul>
    </div>
  {/if}
  {#snippet footer()}
    <span>An alert names the site or app and the numbers behind it, or a review’s title. Queries, pages and credentials are never sent.</span>
  {/snippet}
</Card>

{#if status.data && !enabled}
  <Card title="Get alerts on your phone with Echobell" subtitle="Echobell turns webhooks into push notifications, or calls for what cannot wait. For iPhone, Apple Watch and Android.">
    {#snippet actions()}
      <a class="btn primary sm" href="https://echobell.one" target="_blank" rel="noopener noreferrer">Get Echobell <Icon name="external" size={13} /></a>
    {/snippet}
    <ol class="steps">
      <li>In Echobell, create a channel, subscribe to it, and copy its webhook URL from the channel’s settings.</li>
      <li>
        <span>In Cloudflare, open your Worker’s <strong>Settings</strong> → <strong>Variables and Secrets</strong> and add the URL as a secret named</span>
        <span class="secret"><code>{SECRET}</code><CopyButton text={SECRET} /></span>
      </li>
      <li>Reload this page and send a test.</li>
    </ol>
    {#snippet footer()}
      <span>Echobell is made by the maintainer of Searchkeep. Any other https webhook that accepts JSON with <code>title</code> and <code>body</code> works too.</span>
    {/snippet}
  </Card>
{/if}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  p {
    margin: 0;
    font-size: 13px;
  }
  .result {
    padding: 9px 12px;
    border-radius: var(--radius-sm);
    background: var(--neutral-wash);
    color: var(--text);
  }
  .events {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px 24px;
  }
  .events li {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
  }
  .events strong {
    font-weight: 550;
  }
  .events span {
    color: var(--text-3);
    font-size: 12.5px;
  }
  .steps {
    margin: 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 680px;
    font-size: 13px;
    color: var(--text-2);
  }
  .secret {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    vertical-align: middle;
  }
</style>

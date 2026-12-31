<script lang="ts">
  import Card from '../components/Card.svelte';
  import DataTable from '../components/DataTable.svelte';
  import EmptyState from '../components/EmptyState.svelte';
  import ErrorBanner from '../components/ErrorBanner.svelte';
  import Icon from '../components/Icon.svelte';
  import LineChart, { type LineSeries } from '../components/LineChart.svelte';
  import Notes from '../components/Notes.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import PathText from '../components/PathText.svelte';
  import Segmented from '../components/Segmented.svelte';
  import ShareButton from '../components/ShareButton.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import Stat, { delta } from '../components/Stat.svelte';
  import { apiUrl } from '../lib/api';
  import { decimal, eachDay, int, pctChange, percent, rangeLabel } from '../lib/format';
  import { big, pctDelta } from '../lib/metrics';
  import { resource } from '../lib/resource.svelte';
  import { href } from '../lib/router.svelte';
  import type { ShareSubject } from '../lib/share';
  import { ui } from '../lib/state.svelte';
  import type { Column } from '../lib/table';
  import type { TrafficCounts, TrafficReferrer, TrafficResponse } from '../lib/types';

  type Metric = keyof TrafficCounts;
  type PageRow = TrafficResponse['pages'][number];
  const METRICS: Array<{ value: Metric; label: string }> = [
    { value: 'visits', label: 'Visits' },
    { value: 'pageViews', label: 'Page views' },
  ];
  let metric = $state<Metric>('visits');

  const traffic = resource<TrafficResponse>(() =>
    ui.siteId ? apiUrl('/api/traffic', { site: ui.siteId, ...ui.rangeParams({ relativeAll: true }), limit: 100 }) : null,
  );
  const d = $derived(traffic.data);
  const notConfigured = $derived(traffic.error?.code === 'not_configured');
  const empty = $derived(Boolean(d && d.totals.pageViews === 0));

  const stats = $derived(
    d
      ? METRICS.map(({ value: key, label }) => {
          const change = d.previous ? pctDelta(d.totals[key], d.previous[key]) : null;
          return {
            label,
            value: big(d.totals[key]),
            delta: delta(change, pctChange(change), true, 0.05),
            sub: d.previous ? `vs ${big(d.previous[key])}` : undefined,
          };
        })
      : [],
  );

  // Days without a row had no traffic: the range never starts before the first stored day.
  const trend = $derived.by(() => {
    if (!d) return null;
    const byDate = new Map(d.series.map((r) => [r.date ?? '', r]));
    const values = (dates: string[], key: Metric) => dates.map((x) => byDate.get(x)?.[key] ?? 0);
    const dates = eachDay(d.range.start, d.range.end);
    const prevDates = d.previousRange ? eachDay(d.previousRange.start, d.previousRange.end) : null;
    return { dates, prevDates, values };
  });
  const series = $derived.by((): LineSeries[] => {
    if (!trend) return [];
    const out: LineSeries[] = [{ key: 'cur', label: 'Current period', values: trend.values(trend.dates, metric), color: 'var(--chart)', area: true }];
    if (trend.prevDates) {
      out.push({ key: 'prev', label: 'Previous period', values: trend.values(trend.prevDates, metric), color: 'var(--prev)', dates: trend.prevDates });
    }
    return out;
  });

  const share = $derived.by((): ShareSubject | null => {
    if (!d || !trend || !ui.site) return null;
    return {
      name: ui.site.domain,
      anonymous: 'My site',
      range: d.range,
      metrics: METRICS.map(({ value: key, label }) => ({
        id: `traffic-${key}`,
        label,
        phrase: label.toLowerCase(),
        current: d.totals[key],
        previous: d.previous?.[key] ?? null,
        values: trend.values(trend.dates, key),
        ...(trend.prevDates ? { previousValues: trend.values(trend.prevDates, key) } : {}),
      })),
    };
  });

  const maxPage = $derived(Math.max(1, ...(d?.pages.map((r) => r.visits) ?? [])));
  const pageCols: Column<PageRow>[] = $derived([
    { key: 'path', label: 'Page', grow: true, sortable: true, render: pathCell },
    { key: 'visits', label: 'Visits', align: 'right', sortable: true, width: '110px', text: (r) => int(r.visits), bar: (r) => ({ value: r.visits, max: maxPage }) },
    { key: 'pageViews', label: 'Page views', align: 'right', sortable: true, width: '100px', text: (r) => int(r.pageViews) },
  ]);

  const TAGS: Record<TrafficReferrer['kind'], string> = { direct: 'no referrer', own: 'your site', ai: 'AI', other: '' };
  const referrerName = (r: TrafficReferrer) => (r.kind === 'direct' ? 'Direct' : r.refererHost);
  const maxReferrer = $derived(Math.max(1, ...(d?.referrers.map((r) => r.visits) ?? [])));
  const referrerCols: Column<TrafficReferrer>[] = $derived([
    { key: 'refererHost', label: 'Source', grow: true, sortable: true, sortValue: referrerName, render: referrerCell },
    { key: 'visits', label: 'Visits', align: 'right', sortable: true, width: '110px', text: (r) => int(r.visits), bar: (r) => ({ value: r.visits, max: maxReferrer }) },
    { key: 'share', label: 'Share', align: 'right', width: '80px', text: (r) => percent(d && d.totals.visits > 0 ? r.visits / d.totals.visits : null) },
  ]);
</script>

{#snippet pathCell(r: PageRow)}
  <PathText path={r.path} />
{/snippet}

{#snippet referrerCell(r: TrafficReferrer)}
  <span class="host">{referrerName(r)}</span>
  {#if TAGS[r.kind]}<span class="tag">{r.assistant ?? TAGS[r.kind]}</span>{/if}
{/snippet}

<PageHeader
  title="Traffic"
  meta={d ? `${rangeLabel(d.range)}${d.previousRange ? ` · vs ${rangeLabel(d.previousRange)}` : ''}` : traffic.error ? null : undefined}
>
  {#snippet controls()}<ShareButton subject={share} />{/snippet}
</PageHeader>

{#if notConfigured}
  <Card>
    <EmptyState title="Web Analytics is not set up for this site" icon="traffic">
      <p>Connect Cloudflare Web Analytics to this site in Settings.</p>
      {#snippet actions()}
        <a class="btn" href={href('settings', 'sites')}><Icon name="settings" size={14} /> Site settings</a>
      {/snippet}
    </EmptyState>
  </Card>
{:else if traffic.error}
  <ErrorBanner error={traffic.error} retry={traffic.reload} />
{:else if empty}
  <Card>
    <EmptyState title="No traffic recorded in this range" icon="traffic">
      <p>Visits appear here after the next sync once Cloudflare Web Analytics has recorded some.</p>
    </EmptyState>
  </Card>
{:else}
  <div class="stack">
    <Card title="All traffic" busy={traffic.loading && Boolean(d)}>
      {#snippet actions()}
        <Segmented label="Chart metric" options={METRICS} value={metric} onchange={(v) => (metric = v)} size="sm" />
      {/snippet}
      {#if !d || !trend}
        <Skeleton kind="stats" />
      {:else}
        <div class="stats">
          {#each stats as s (s.label)}
            <Stat {...s} size="lg" />
          {/each}
          <Stat label="Page views per visit" value={d.totals.visits > 0 ? decimal(d.totals.pageViews / d.totals.visits, 1) : '—'} size="lg" />
        </div>
        <div class="trend">
          <LineChart dates={trend.dates} {series} height={220} label="{metric === 'visits' ? 'Visits' : 'Page views'} per day" />
        </div>
      {/if}
      {#snippet footer()}
        <Notes notes={d?.notes} />
      {/snippet}
    </Card>

    <div class="grid-2 top">
      <Card title="Top pages" flush busy={traffic.loading && Boolean(d)}>
        {#if !d}
          <div class="pad"><Skeleton kind="table" rows={8} /></div>
        {:else}
          <DataTable label="Traffic by page" rows={d.pages} columns={pageCols} sort={{ key: 'visits', dir: 'desc' }} rowKey={(r) => r.path ?? ''} limit={15} />
        {/if}
      </Card>
      <Card title="Sources" flush busy={traffic.loading && Boolean(d)}>
        {#if !d}
          <div class="pad"><Skeleton kind="table" rows={8} /></div>
        {:else if d.referrers.length === 0}
          <EmptyState compact title="No visits in this range" icon="traffic" />
        {:else}
          <DataTable label="Visits by source" rows={d.referrers} columns={referrerCols} sort={{ key: 'visits', dir: 'desc' }} rowKey={(r) => r.refererHost} limit={15} />
        {/if}
      </Card>
    </div>
  </div>
{/if}

<style>
  .stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }
  .trend {
    margin-top: 16px;
  }
  .pad {
    padding: 4px 16px 16px;
  }
  .host {
    overflow-wrap: anywhere;
  }
  .tag {
    margin-left: 6px;
    font-size: 12px;
    color: var(--text-3);
    white-space: nowrap;
  }
</style>

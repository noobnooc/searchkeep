import { SearchkeepError, segmentsEnabled } from '../config.js';
import { addDays, previousPeriod, rangeLength, weekStart } from '../dates.js';
import {
  GOOGLE_BRANDED_VALUES,
  GENERATIVE_AI_SEARCH_TYPES,
  GSC_BRANDED_SINCE,
  GSC_GENERATIVE_AI_SINCE,
  GSC_SCOPES,
  PAGE_ONLY_SEARCH_TYPES,
  type DateRange,
  type GoogleBranded,
  type GscSearchType,
  type PerformanceDimension,
  type PerformanceFilters,
  type PerformanceRow,
  type SearchSource,
} from '../types.js';
import {
  ANONYMIZED_NOTE,
  clampLimit,
  metrics,
  pct,
  resolve,
  round,
  type AnalysisContext,
  type CommonParams,
  type Resolved,
} from './common.js';

const SEARCH_TYPE_NAMES: Record<GscSearchType, string> = {
  web: 'Web search',
  image: 'Image search',
  video: 'Video search',
  news: "Search's News tab",
  discover: 'Discover',
  googleNews: 'Google News',
  webMultimodal: 'Multimodal search (Lens, Circle to Search)',
};

/** Discover, Google News and multimodal search have no queries (and no positions): tools that need queries refuse them. */
function requireQueries(r: Resolved, what: string): void {
  if (PAGE_ONLY_SEARCH_TYPES.includes(r.searchType)) {
    throw new SearchkeepError(
      'bad_request',
      `${SEARCH_TYPE_NAMES[r.searchType]} reports pages only (no queries or positions), so ${what} cannot use it.`,
    );
  }
}

/** Notes about the search type of a result. */
function searchTypeNotes(r: Resolved): string[] {
  if (r.searchType === 'web') return [];
  const notes = [`Search type: ${SEARCH_TYPE_NAMES[r.searchType]} (searchType "${r.searchType}"), not web search.`];
  if (PAGE_ONLY_SEARCH_TYPES.includes(r.searchType))
    notes.push(`${SEARCH_TYPE_NAMES[r.searchType]} reports pages only, without queries or positions.`);
  return notes;
}

// ---------------------------------------------------------------------------
// query_performance
// ---------------------------------------------------------------------------

export interface QueryPerformanceParams extends CommonParams {
  dimensions?: PerformanceDimension[];
  queryContains?: string;
  pageContains?: string;
  country?: string;
  device?: string;
  /** Only this search appearance (e.g. VIDEO); with no or only time dimensions. */
  appearance?: string;
  /** Only Google's branded or non-branded totals (BRANDED or NON_BRANDED); with no or only time dimensions. */
  branded?: string;
  /** `generativeAi`: only clicks and impressions from Google's generative AI features; with page and time dimensions. */
  scope?: string;
  orderBy?: 'clicks' | 'impressions' | 'ctr' | 'position' | 'date';
  order?: 'asc' | 'desc';
}

const DIMENSIONS: PerformanceDimension[] = ['date', 'week', 'month', 'query', 'page', 'country', 'device', 'appearance', 'branded'];

const BRANDED_NOTE = `Branded / non-branded is Google's own classification (Search Console's brandedClassification, from ${GSC_BRANDED_SINCE}). It covers all web search traffic, anonymized queries included, and is independent of the brand regex. Search Console provides it only for eligible properties.`;

const GENERATIVE_AI_NOTE = `Generative AI scope: only clicks and impressions from Google's generative AI features (AI Overviews and AI Mode in web search, AI features in Discover), as Search Console reports them from ${GSC_GENERATIVE_AI_SINCE}. Search Console gives no queries and no positions for them, so position is empty. They are part of the search type's totals, not added to them.`;

const SEGMENT_NOTE =
  'Country/device rows of queries and pages are the opt-in segments (GSC_SEGMENT_SITES): the top 1,000 rows per day each, for the last 3 months.';

/** Most rows a time series returns: one per day for the longest window (`days` up to 3660). */
const MAX_SERIES_ROWS = 3660;

export async function queryPerformance(ctx: AnalysisContext, p: QueryPerformanceParams) {
  const r = await resolve(ctx, p, { limit: 50 });
  const dimensions = p.dimensions ?? [];
  // A series by date, week or month returns every period of the range unless a limit is given:
  // the default of 50 cut a 90-day series to its oldest 50 days.
  const timeOnly = dimensions.length > 0 && dimensions.every((d) => d === 'date' || d === 'week' || d === 'month');
  const limit = timeOnly ? clampLimit(p.limit, Math.min(rangeLength(r.range), MAX_SERIES_ROWS), MAX_SERIES_ROWS) : r.limit;
  for (const d of dimensions) {
    if (!DIMENSIONS.includes(d)) throw new SearchkeepError('bad_request', `Unknown dimension "${d}". Use: ${DIMENSIONS.join(', ')}.`);
  }
  if (p.orderBy !== undefined && !['clicks', 'impressions', 'ctr', 'position', 'date'].includes(p.orderBy)) {
    throw new SearchkeepError('bad_request', 'orderBy must be one of clicks, impressions, ctr, position, date.');
  }
  if (p.order !== undefined && p.order !== 'asc' && p.order !== 'desc')
    throw new SearchkeepError('bad_request', 'order must be asc or desc.');
  // Search Console reports countries as ISO 3166-1 alpha-3 codes; a two-letter code matched nothing.
  if (p.country !== undefined && !/^[a-z]{3}$/i.test(p.country.trim()))
    throw new SearchkeepError(
      'bad_request',
      `country takes ISO 3166-1 alpha-3 codes as Search Console reports them (usa, gbr, deu), not "${p.country}".`,
    );
  const hasBreakdown = Boolean(dimensions.some((d) => d === 'country' || d === 'device') || p.country || p.device);
  const hasQuery = Boolean(dimensions.includes('query') || p.queryContains || r.brand !== 'all');
  const hasPage = Boolean(dimensions.includes('page') || p.pageContains);
  const hasAppearance = Boolean(dimensions.includes('appearance') || p.appearance);
  const hasBranded = Boolean(dimensions.includes('branded') || p.branded);
  const bad = (message: string) => new SearchkeepError('bad_request', message);
  const branded = p.branded?.toUpperCase();
  if (branded !== undefined && !GOOGLE_BRANDED_VALUES.includes(branded as GoogleBranded))
    throw bad(`branded must be one of ${GOOGLE_BRANDED_VALUES.join(', ')}.`);
  if (hasBranded) {
    if (r.source === 'bing') throw bad("Bing does not report Google's branded classification.");
    if (r.brand !== 'all')
      throw bad('branded is Google\'s classification and brand is the brand regex: use one of them (leave brand at "all").');
    if (hasAppearance || hasBreakdown || hasQuery || hasPage)
      throw bad(
        "Google's branded classification is synced as site totals: combine it only with date, week or month, not with query, page, country, device or appearance.",
      );
    if (r.searchType !== 'web') throw bad("Google's branded classification is synced for web search only.");
  }
  if (hasAppearance) {
    if (r.source === 'bing') throw bad('Bing does not report search appearance.');
    if (hasBreakdown || hasQuery || hasPage)
      throw bad(
        'Search appearance is reported on its own: combine it only with date, week or month. Search Console does not group it with query, page, country or device.',
      );
    if (r.searchType !== 'web') throw bad('Search appearance is synced for web search only.');
  }
  const scope = p.scope === undefined ? undefined : (GSC_SCOPES.find((x) => x.toLowerCase() === p.scope!.toLowerCase()) ?? null);
  if (scope === null) throw bad(`scope must be ${GSC_SCOPES.join(' or ')}.`);
  if (scope) {
    if (r.source === 'bing') throw bad("scope is a Search Console option; Bing's AI citations are in geo_funnel.");
    if (!GENERATIVE_AI_SEARCH_TYPES.includes(r.searchType))
      throw bad(`Search Console has generative AI data for ${GENERATIVE_AI_SEARCH_TYPES.join(', ')} only.`);
    if (hasQuery || hasBreakdown || hasAppearance || hasBranded)
      throw bad(
        'Generative AI data is synced as site totals and pages: combine scope only with page, date, week or month, not with query, country, device, appearance, branded or brand.',
      );
  }
  if (hasBreakdown && r.source === 'bing') throw bad('Bing does not provide country/device breakdowns.');
  if (hasBreakdown && r.searchType !== 'web') throw bad('Country and device are synced for web search only.');
  if (hasBreakdown && (hasQuery || hasPage)) {
    if (hasQuery && hasPage) throw bad('country/device can be combined with query or with page, not with both.');
    if (!segmentsEnabled(ctx.config, r.site.id)) {
      throw bad(
        `country/device together with query or page needs the per-country and per-device segments, which are off for "${r.site.id}". Add the site id to the GSC_SEGMENT_SITES secret (or set it to "all"); they then sync for the last 3 months.`,
      );
    }
  }
  if (hasQuery && PAGE_ONLY_SEARCH_TYPES.includes(r.searchType))
    throw bad(`${SEARCH_TYPE_NAMES[r.searchType]} reports pages, not queries.`);
  if (r.source === 'bing' && dimensions.includes('query') && dimensions.includes('page')) {
    throw bad('Bing reports queries and pages separately; use one of them.');
  }
  const filters: PerformanceFilters = { brand: r.brand };
  if (p.queryContains) filters.queryContains = p.queryContains;
  if (p.pageContains) filters.pageContains = p.pageContains;
  if (p.country) filters.country = p.country.trim().toLowerCase();
  if (p.device) filters.device = p.device.toUpperCase();
  if (p.appearance) filters.appearance = p.appearance.toUpperCase();
  if (branded) filters.branded = branded as GoogleBranded;
  // One row more than returned, to tell whether the limit cut anything.
  const fetched = await ctx.store.queryPerformance({
    siteId: r.site.id,
    source: r.source,
    searchType: r.searchType,
    ...(scope ? { scope } : {}),
    range: r.range,
    dimensions,
    filters,
    orderBy:
      p.orderBy ?? (dimensions.some((d) => d === 'date' || d === 'week' || d === 'month') && dimensions.length === 1 ? 'date' : 'clicks'),
    order: p.order ?? (dimensions.length === 1 && ['date', 'week', 'month'].includes(dimensions[0]!) ? 'asc' : 'desc'),
    limit: limit + 1,
  });
  const rows = fetched.slice(0, limit);
  const notes = [...r.notes, ...searchTypeNotes(r)];
  if (fetched.length > limit)
    notes.push(`Only the first ${limit} rows are returned (limit); more match. Narrow the filters or raise limit.`);
  if (r.source === 'gsc' && hasQuery) notes.push(ANONYMIZED_NOTE);
  if (hasBreakdown && (hasQuery || hasPage)) notes.push(SEGMENT_NOTE);
  if (r.source === 'bing' && !hasQuery && !hasPage)
    notes.push("Bing reports no position for site totals; the position shown is the impression-weighted average of Bing's query rows.");
  if (hasAppearance && rows.length === 0 && !ctx.config.gsc.searchAppearance)
    notes.push('Search appearance is not synced (GSC_SEARCH_APPEARANCE is false).');
  if (hasBranded) notes.push(BRANDED_NOTE);
  if (hasBranded && rows.length === 0 && !ctx.config.gsc.branded)
    notes.push("Google's branded classification is not synced (GSC_BRANDED is false).");
  if (hasBranded && r.range.start < GSC_BRANDED_SINCE)
    notes.push(`Search Console has no branded classification before ${GSC_BRANDED_SINCE}.`);
  if (scope) {
    notes.push(GENERATIVE_AI_NOTE);
    if (rows.length === 0 && !ctx.config.gsc.generativeAi) notes.push('Generative AI data is not synced (GSC_GENERATIVE_AI is false).');
    if (r.range.start < GSC_GENERATIVE_AI_SINCE) notes.push(`Search Console has no generative AI data before ${GSC_GENERATIVE_AI_SINCE}.`);
  }
  return {
    site: r.site.id,
    source: r.source,
    ...(r.searchType !== 'web' ? { searchType: r.searchType } : {}),
    ...(scope ? { scope } : {}),
    range: r.range,
    dimensions,
    brand: r.brand,
    rows,
    notes,
  };
}

// ---------------------------------------------------------------------------
// compare_periods
// ---------------------------------------------------------------------------

export interface ComparePeriodsParams extends CommonParams {
  dimension?: 'query' | 'page';
  compareStart?: string;
  compareEnd?: string;
}

export async function comparePeriods(ctx: AnalysisContext, p: ComparePeriodsParams) {
  const r = await resolve(ctx, p, { limit: 20 });
  const dimension = p.dimension ?? 'query';
  if (dimension === 'query') requireQueries(r, 'a query comparison');
  let previous: DateRange;
  if (p.compareStart || p.compareEnd) {
    // One end is enough: the other is derived so both periods have the same length.
    const len = rangeLength(r.range);
    const start = p.compareStart ?? addDays(p.compareEnd!, -(len - 1));
    const end = p.compareEnd ?? addDays(p.compareStart!, len - 1);
    previous = (await resolve(ctx, { ...p, start, end })).range;
  } else {
    previous = previousPeriod(r.range);
  }
  const base = { siteId: r.site.id, source: r.source, searchType: r.searchType, filters: { brand: r.brand } } as const;
  const [curTotals, prevTotals, cur, prev] = await Promise.all([
    ctx.store.queryPerformance({ ...base, range: r.range, dimensions: [], limit: 1 }),
    ctx.store.queryPerformance({ ...base, range: previous, dimensions: [], limit: 1 }),
    ctx.store.queryPerformance({ ...base, range: r.range, dimensions: [dimension], orderBy: 'clicks', order: 'desc', limit: 5000 }),
    ctx.store.queryPerformance({ ...base, range: previous, dimensions: [dimension], orderBy: 'clicks', order: 'desc', limit: 5000 }),
  ]);
  const key = (row: PerformanceRow) => (dimension === 'query' ? row.query : row.page) ?? '';
  const prevMap = new Map(prev.map((row) => [key(row), row]));
  const curMap = new Map(cur.map((row) => [key(row), row]));
  const keys = new Set([...curMap.keys(), ...prevMap.keys()]);
  const changes = [...keys].map((k) => {
    const a = prevMap.get(k);
    const b = curMap.get(k);
    return {
      [dimension]: k,
      clicks: b?.clicks ?? 0,
      previousClicks: a?.clicks ?? 0,
      clicksDelta: (b?.clicks ?? 0) - (a?.clicks ?? 0),
      impressions: b?.impressions ?? 0,
      previousImpressions: a?.impressions ?? 0,
      impressionsDelta: (b?.impressions ?? 0) - (a?.impressions ?? 0),
      position: b?.position ?? null,
      previousPosition: a?.position ?? null,
      positionDelta: b?.position != null && a?.position != null ? round(b.position - a.position, 2) : null,
      status: !a ? 'new' : !b ? 'lost' : 'changed',
    };
  });
  const gainers = changes
    .filter((c) => c.clicksDelta > 0)
    .sort((x, y) => y.clicksDelta - x.clicksDelta)
    .slice(0, r.limit);
  const losers = changes
    .filter((c) => c.clicksDelta < 0)
    .sort((x, y) => x.clicksDelta - y.clicksDelta)
    .slice(0, r.limit);
  const t = (rows: PerformanceRow[]) => rows[0] ?? metrics(0, 0, null);
  const ct = t(curTotals);
  const pt = t(prevTotals);
  const change = (a: number, b: number) => (a === 0 ? null : pct((b - a) / a));
  const notes = [...r.notes, ...searchTypeNotes(r)];
  if (rangeLength(r.range) !== rangeLength(previous)) notes.push('The two periods have different lengths; compare averages with care.');
  if (r.source === 'gsc' && dimension === 'query') notes.push(ANONYMIZED_NOTE);
  return {
    site: r.site.id,
    source: r.source,
    ...(r.searchType !== 'web' ? { searchType: r.searchType } : {}),
    dimension,
    current: { range: r.range, ...strip(ct) },
    previous: { range: previous, ...strip(pt) },
    change: { clicksPct: change(pt.clicks, ct.clicks), impressionsPct: change(pt.impressions, ct.impressions) },
    gainers,
    losers,
    notes,
  };
}

function strip(row: PerformanceRow) {
  return { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position };
}

// ---------------------------------------------------------------------------
// find_quick_wins
// ---------------------------------------------------------------------------

export interface QuickWinsParams extends CommonParams {
  minPosition?: number;
  maxPosition?: number;
  minImpressions?: number;
}

/** Benchmark CTR by position used when the site has too little data of its own. */
export const BENCHMARK_CTR: Record<number, number> = {
  1: 0.28,
  2: 0.16,
  3: 0.11,
  4: 0.08,
  5: 0.06,
  6: 0.045,
  7: 0.035,
  8: 0.028,
  9: 0.023,
  10: 0.02,
  11: 0.012,
  12: 0.011,
  13: 0.01,
  14: 0.009,
  15: 0.008,
  16: 0.007,
  17: 0.007,
  18: 0.006,
  19: 0.006,
  20: 0.005,
};

export function benchmarkCtr(position: number): number {
  const p = Math.max(1, Math.min(20, Math.round(position)));
  return BENCHMARK_CTR[p] ?? 0.004;
}

export async function findQuickWins(ctx: AnalysisContext, p: QuickWinsParams) {
  const r = await resolve(ctx, p, { limit: 25 });
  requireQueries(r, 'quick wins');
  const minPosition = p.minPosition ?? 8;
  const maxPosition = p.maxPosition ?? 20;
  const minImpressions = p.minImpressions ?? Math.max(10, Math.round(rangeLength(r.range) * 2));
  const dims: PerformanceDimension[] = r.source === 'gsc' ? ['query', 'page'] : ['query'];
  const rows = await ctx.store.queryPerformance({
    siteId: r.site.id,
    source: r.source,
    searchType: r.searchType,
    range: r.range,
    dimensions: dims,
    filters: { brand: r.brand },
    having: { minImpressions, minPosition, maxPosition },
    orderBy: 'impressions',
    order: 'desc',
    limit: 2000,
  });
  // One row per query: keep the page with most impressions.
  const best = new Map<string, PerformanceRow>();
  for (const row of rows) {
    const k = row.query ?? '';
    const prev = best.get(k);
    if (!prev || row.impressions > prev.impressions) best.set(k, row);
  }
  const target = benchmarkCtr(3);
  const wins = [...best.values()]
    .map((row) => ({
      query: row.query,
      ...(row.page ? { page: row.page } : {}),
      clicks: row.clicks,
      impressions: row.impressions,
      ctr: row.ctr,
      position: row.position,
      /** Extra clicks if this query reached position ~3 at benchmark CTR. */
      potentialExtraClicks: Math.max(0, Math.round(row.impressions * target - row.clicks)),
    }))
    .sort((a, b) => b.potentialExtraClicks - a.potentialExtraClicks)
    .slice(0, r.limit);
  return {
    site: r.site.id,
    source: r.source,
    range: r.range,
    criteria: { minPosition, maxPosition, minImpressions },
    quickWins: wins,
    notes: [
      ...r.notes,
      ...searchTypeNotes(r),
      'potentialExtraClicks assumes a benchmark CTR for position 3; treat it as a ranking signal, not a forecast.',
    ],
  };
}

// ---------------------------------------------------------------------------
// find_cannibalization
// ---------------------------------------------------------------------------

export interface CannibalizationParams extends CommonParams {
  minImpressions?: number;
  /** Minimum share of the query's impressions a page must have to count. Default 0.1. */
  minShare?: number;
}

export async function findCannibalization(ctx: AnalysisContext, p: CannibalizationParams) {
  const r = await resolve(ctx, { ...p, source: 'gsc' }, { limit: 25 });
  requireQueries(r, 'cannibalization');
  const minImpressions = p.minImpressions ?? 10;
  const minShare = p.minShare ?? 0.1;
  const rows = await ctx.store.queryPerformance({
    siteId: r.site.id,
    source: 'gsc',
    searchType: r.searchType,
    range: r.range,
    dimensions: ['query', 'page'],
    filters: { brand: r.brand },
    having: { minImpressions },
    orderBy: 'impressions',
    order: 'desc',
    limit: 10_000,
  });
  const byQuery = new Map<string, PerformanceRow[]>();
  for (const row of rows) {
    const list = byQuery.get(row.query!) ?? [];
    list.push(row);
    byQuery.set(row.query!, list);
  }
  const issues = [];
  for (const [query, pages] of byQuery) {
    if (pages.length < 2) continue;
    const total = pages.reduce((s, x) => s + x.impressions, 0);
    const competing = pages.filter((x) => x.impressions / total >= minShare);
    if (competing.length < 2) continue;
    issues.push({
      query,
      impressions: total,
      clicks: pages.reduce((s, x) => s + x.clicks, 0),
      pages: competing
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 5)
        .map((x) => ({
          page: x.page,
          impressions: x.impressions,
          clicks: x.clicks,
          position: x.position,
          share: round(x.impressions / total, 3),
        })),
    });
  }
  issues.sort((a, b) => b.impressions - a.impressions);
  const notes = [...r.notes, ...searchTypeNotes(r)];
  if (p.source === 'bing') notes.push('Cannibalization needs query × page data, which only Search Console provides; GSC was used.');
  return {
    site: r.site.id,
    source: 'gsc' as SearchSource,
    range: r.range,
    criteria: { minImpressions, minShare },
    issues: issues.slice(0, r.limit),
    notes,
  };
}

// ---------------------------------------------------------------------------
// find_ctr_anomalies
// ---------------------------------------------------------------------------

export interface CtrAnomalyParams extends CommonParams {
  minImpressions?: number;
  /** Flag when CTR is below this fraction of the expected CTR. Default 0.5. */
  threshold?: number;
}

export async function findCtrAnomalies(ctx: AnalysisContext, p: CtrAnomalyParams) {
  const r = await resolve(ctx, p, { limit: 25 });
  requireQueries(r, 'CTR anomalies');
  const minImpressions = p.minImpressions ?? Math.max(50, rangeLength(r.range) * 5);
  const threshold = p.threshold ?? 0.5;
  const rows = await ctx.store.queryPerformance({
    siteId: r.site.id,
    source: r.source,
    searchType: r.searchType,
    range: r.range,
    dimensions: ['query'],
    filters: { brand: r.brand },
    having: { minImpressions, maxPosition: 20 },
    orderBy: 'impressions',
    order: 'desc',
    limit: 5000,
  });
  // Expected CTR per position bucket, calibrated on this site's own data.
  const buckets = new Map<number, number[]>();
  for (const row of rows) {
    if (row.position == null) continue;
    const b = Math.max(1, Math.min(20, Math.round(row.position)));
    const list = buckets.get(b) ?? [];
    list.push(row.ctr);
    buckets.set(b, list);
  }
  const expectedFor = (position: number) => {
    const b = Math.max(1, Math.min(20, Math.round(position)));
    const list = buckets.get(b);
    if (list && list.length >= 8) {
      const sorted = [...list].sort((x, y) => x - y);
      return { ctr: sorted[Math.floor(sorted.length / 2)]!, basis: 'site' as const };
    }
    return { ctr: benchmarkCtr(position), basis: 'benchmark' as const };
  };
  const anomalies = rows
    .filter((row) => row.position != null)
    .map((row) => {
      const exp = expectedFor(row.position!);
      return {
        query: row.query,
        clicks: row.clicks,
        impressions: row.impressions,
        ctr: row.ctr,
        position: row.position,
        expectedCtr: round(exp.ctr, 4),
        expectedBasis: exp.basis,
        lostClicks: Math.max(0, Math.round(row.impressions * exp.ctr - row.clicks)),
      };
    })
    .filter((a) => a.ctr < a.expectedCtr * threshold && a.lostClicks > 0)
    .sort((a, b) => b.lostClicks - a.lostClicks)
    .slice(0, r.limit);
  return {
    site: r.site.id,
    source: r.source,
    range: r.range,
    criteria: { minImpressions, threshold },
    anomalies,
    notes: [
      ...r.notes,
      ...searchTypeNotes(r),
      "Expected CTR is the median CTR of this site's queries at the same rounded position (benchmark curve when fewer than 8 samples). Low CTR often means a weak title/snippet, a SERP feature above you, or mismatched intent.",
    ],
  };
}

// ---------------------------------------------------------------------------
// find_content_decay
// ---------------------------------------------------------------------------

export interface ContentDecayParams extends CommonParams {
  /** Weeks of history to analyse. Default 16. */
  weeks?: number;
  /** Minimum clicks per week at the baseline peak. Default 5. */
  minWeeklyClicks?: number;
  /** Minimum decline from the baseline (0..1). Default 0.3. */
  minDecline?: number;
}

export async function findContentDecay(ctx: AnalysisContext, p: ContentDecayParams) {
  const weeks = Math.max(8, Math.min(104, Math.floor(p.weeks ?? 16)));
  const r0 = await resolve(ctx, { ...p, start: undefined, days: 7 }, { limit: 25 });
  // Whole weeks ending at the last complete week of data.
  const lastWeekStart = weekStart(addDays(r0.range.end, -6));
  const range: DateRange = { start: addDays(lastWeekStart, -(weeks - 1) * 7), end: addDays(lastWeekStart, 6) };
  const minWeekly = p.minWeeklyClicks ?? 5;
  const minDecline = p.minDecline ?? 0.3;
  const rows = await ctx.store.queryPerformance({
    siteId: r0.site.id,
    source: r0.source,
    searchType: r0.searchType,
    range,
    dimensions: ['page', 'week'],
    filters: { brand: r0.brand },
    orderBy: 'clicks',
    order: 'desc',
    limit: 50_000,
  });
  const weekKeys: string[] = [];
  for (let i = 0; i < weeks; i++) weekKeys.push(addDays(range.start, i * 7));
  const series = new Map<string, number[]>();
  for (const row of rows) {
    const s = series.get(row.page!) ?? new Array(weeks).fill(0);
    const idx = weekKeys.indexOf(row.week!);
    if (idx >= 0) s[idx] += row.clicks;
    series.set(row.page!, s);
  }
  const decaying = [];
  for (const [page, s] of series) {
    const recent = avg(s.slice(-4));
    let peak = 0;
    let peakWeek = 0;
    for (let i = 0; i + 4 <= s.length - 4; i++) {
      const a = avg(s.slice(i, i + 4));
      if (a > peak) {
        peak = a;
        peakWeek = i;
      }
    }
    if (peak < minWeekly) continue;
    const decline = 1 - recent / peak;
    const trend = slope(s.slice(peakWeek));
    if (decline >= minDecline && trend < 0) {
      decaying.push({
        page,
        peakWeeklyClicks: round(peak, 1),
        peakWeekOf: weekKeys[peakWeek],
        recentWeeklyClicks: round(recent, 1),
        declinePct: pct(decline),
        lostClicksPerWeek: round(peak - recent, 1),
        weekly: s,
      });
    }
  }
  decaying.sort((a, b) => b.lostClicksPerWeek - a.lostClicksPerWeek);
  return {
    site: r0.site.id,
    source: r0.source,
    range,
    weeks: weekKeys,
    criteria: { minWeeklyClicks: minWeekly, minDecline },
    decaying: decaying.slice(0, clampLimit(p.limit, 25)),
    notes: [
      ...r0.notes.filter((n) => !n.startsWith('Bing data is weekly')),
      ...searchTypeNotes(r0),
      'Compares the last 4 weeks with the best earlier 4-week window and requires a downward trend since that peak.',
    ],
  };
}

function avg(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length;
}

function slope(ys: number[]): number {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = avg(ys);
  let num = 0;
  let den = 0;
  ys.forEach((y, x) => {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  });
  return den === 0 ? 0 : num / den;
}

import { findSite, SearchkeepError, type SearchkeepConfig } from '../config.js';
import { addDays, assertRange, isIsoDate, rangeLength, toIsoDate, weekStart } from '../dates.js';
import type { Store } from '../store.js';
import {
  GSC_SEARCH_TYPES,
  type BrandFilter,
  type DateRange,
  type GscSearchType,
  type IsoDate,
  type Metrics,
  type SearchSource,
  type SiteConfig,
} from '../types.js';
import { classifyBrandQueries } from '../brand.js';

export interface AnalysisContext {
  store: Store;
  config: SearchkeepConfig;
  now?: () => Date;
}

/** Parameters shared by most analysis functions and MCP tools. */
export interface CommonParams {
  /** Site id or domain; optional when only one site is configured. */
  site?: string;
  /** YYYY-MM-DD; defaults to `end - days + 1`. */
  start?: string;
  /** YYYY-MM-DD; defaults to the latest date with data. */
  end?: string;
  /** Window length when start is omitted. Default 28. */
  days?: number;
  source?: SearchSource;
  /** Search Console search type (web, image, video, news, discover, googleNews, webMultimodal). Default web. */
  searchType?: GscSearchType;
  brand?: BrandFilter;
  limit?: number;
}

export interface Resolved {
  site: SiteConfig;
  source: SearchSource;
  searchType: GscSearchType;
  range: DateRange;
  brand: BrandFilter;
  limit: number;
  notes: string[];
}

export const MAX_LIMIT = 500;

/** The longest window `days` can ask for. */
export const MAX_DAYS = 3660;

/** Most rows a time series returns: one per day of the longest window. */
export const MAX_SERIES_ROWS = MAX_DAYS;

export function clampLimit(limit: number | undefined, fallback: number, max = MAX_LIMIT): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(limit)));
}

/** Window length in days: whole, at least 1 and at most `MAX_DAYS`. */
export function clampDays(days: number | undefined, fallback: number): number {
  return clampLimit(days, fallback, MAX_DAYS);
}

/**
 * Rows of a result grouped only by time: every period of the range unless a limit is given. They
 * are ordered oldest first, so the default limit of other groupings would cut the newest ones.
 * `perDay` is how many rows a day can have (one per store, for example).
 */
export function seriesLimit(limit: number | undefined, range: DateRange, perDay = 1): number {
  const max = MAX_SERIES_ROWS * perDay;
  return clampLimit(limit, Math.min(rangeLength(range) * perDay, max), max);
}

/** Note for a list its limit cut. */
export const cutNote = (limit: number) =>
  `Only the first ${limit} rows are returned (limit); more match. Narrow the filters or raise limit.`;

/** The dates a request asks for: `start` and `end`, or the last `days` days up to `end` (or the newest day). */
export async function resolveRange(
  p: Pick<CommonParams, 'start' | 'end' | 'days'>,
  newest: () => Promise<IsoDate> | IsoDate,
  defaultDays = 28,
): Promise<DateRange> {
  if (p.end !== undefined && !isIsoDate(p.end)) throw new SearchkeepError('bad_request', 'end must be YYYY-MM-DD.');
  if (p.start !== undefined && !isIsoDate(p.start)) throw new SearchkeepError('bad_request', 'start must be YYYY-MM-DD.');
  const end = p.end ?? (await newest());
  const start = p.start ?? addDays(end, -(clampDays(p.days, defaultDays) - 1));
  try {
    return assertRange({ start, end });
  } catch (e) {
    throw new SearchkeepError('bad_request', (e as Error).message);
  }
}

export async function resolve(ctx: AnalysisContext, p: CommonParams, defaults: { days?: number; limit?: number } = {}): Promise<Resolved> {
  const site = findSite(ctx.config, p.site);
  const source: SearchSource = p.source ?? 'gsc';
  if (source !== 'gsc' && source !== 'bing') throw new SearchkeepError('bad_request', 'source must be "gsc" or "bing".');
  const searchType: GscSearchType = p.searchType ?? 'web';
  if (!GSC_SEARCH_TYPES.includes(searchType))
    throw new SearchkeepError('bad_request', `searchType must be one of ${GSC_SEARCH_TYPES.join(', ')}.`);
  if (searchType !== 'web' && source !== 'gsc')
    throw new SearchkeepError('bad_request', 'searchType is a Search Console option; Bing reports web search only.');
  const notes: string[] = [];
  if (searchType !== 'web' && !ctx.config.gsc.searchTypes.includes(searchType)) {
    notes.push(`The ${searchType} search type is not synced (GSC_SEARCH_TYPES), so there is no data for it.`);
  }
  const now = ctx.now ? ctx.now() : new Date();
  let range = await resolveRange(
    p,
    async () => (await ctx.store.latestDate(site.id, source)) ?? toIsoDate(new Date(now.getTime() - 86_400_000)),
    defaults.days,
  );
  if (source === 'bing') {
    // Bing reports weekly buckets; align to whole weeks so comparisons are fair.
    range = { start: weekStart(range.start), end: addDays(weekStart(range.end), 6) };
    notes.push('Bing data is weekly; the date range was aligned to whole weeks (Monday–Sunday).');
  }
  const brand: BrandFilter = p.brand ?? 'all';
  if (brand !== 'all') {
    await classifyBrandQueries(ctx.store, ctx.config, site);
    if (!(site.brandRegex ?? ctx.config.brandRegex)) {
      notes.push("No brand regex is configured (BRAND_REGEX or the site's brandRegex), so every query counts as non-brand.");
    }
  }
  return { site, source, searchType, range, brand, limit: clampLimit(p.limit, defaults.limit ?? 50), notes };
}

export function metrics(clicks: number, impressions: number, position: number | null): Metrics {
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? round(clicks / impressions, 4) : 0,
    position: position === null ? null : round(position, 2),
  };
}

export function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function pct(n: number): number {
  return round(n * 100, 1);
}

export const ANONYMIZED_NOTE = 'Google hides anonymized (rare) queries, so totals grouped by query are lower than site totals.';

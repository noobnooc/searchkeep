import { findSite, SearchkeepError } from '../config.js';
import { AI_REFERRER_HOSTS } from '../crawlers.js';
import { addDays, daysBetween } from '../dates.js';
import { GSC_GENERATIVE_AI_SINCE, type CrawlerKind, type CrawlerQuery, type DateRange } from '../types.js';
import {
  clampDays,
  clampLimit,
  cutNote,
  MAX_SERIES_ROWS,
  resolve,
  seriesLimit,
  type AnalysisContext,
  type CommonParams,
} from './common.js';

/** Keys the per-page funnel rows can be sorted by, descending. */
export const GEO_SORT_KEYS = ['crawled', 'cited', 'aiVisits', 'clicks', 'impressions', 'googleAiClicks', 'googleAiImpressions'] as const;
export type GeoSortKey = (typeof GEO_SORT_KEYS)[number];

/** The funnel's steps, in order. */
export const GEO_STEPS = ['crawled', 'cited', 'aiVisits', 'clicks'] as const;
export type GeoStep = (typeof GEO_STEPS)[number];

/** One funnel step, counted only over pages that also reached every earlier step with data. */
export interface GeoFunnelStep {
  step: GeoStep;
  /** The step's measure summed over those pages. */
  total: number;
  /** How many of those pages reached this step; null when the step has no data (it passes pages through). */
  pages: number | null;
}

export interface GeoFunnelParams extends CommonParams {
  pageContains?: string;
  sortBy?: GeoSortKey;
}

const AI_HOSTS = Object.keys(AI_REFERRER_HOSTS);
const CRAWLER_GROUPS: CrawlerQuery['groupBy'] = ['crawler', 'operator', 'purpose', 'path', 'status', 'date'];
/** Most rows of a daily series split by something else: the four crawler purposes over the longest window. */
const MAX_SPLIT_SERIES_ROWS = 4 * MAX_SERIES_ROWS;

/** Row limit of a grouping: every day when grouped by date alone, a higher maximum when a series is split. */
function groupLimit(p: CommonParams, groupBy: readonly string[], range: DateRange): number {
  if (groupBy.length === 1 && groupBy[0] === 'date') return seriesLimit(p.limit, range);
  return clampLimit(p.limit, 50, groupBy.includes('date') && !groupBy.includes('path') ? MAX_SPLIT_SERIES_ROWS : undefined);
}

/**
 * Per page: crawled by AI bots → cited by AI answers → visited from AI
 * assistants → clicked from search. The steps come from different sources and
 * are joined on the normalized page path. `totals` sums each step over all
 * pages; `funnel` follows pages through the steps. Next to the steps, each page
 * has Google's generative AI clicks and impressions (AI Overviews and AI Mode,
 * Search Console's `generativeAi` scope), and `googleAi` sums them.
 */
export async function geoFunnel(ctx: AnalysisContext, p: GeoFunnelParams) {
  const sortBy = p.sortBy ?? 'crawled';
  if (!GEO_SORT_KEYS.includes(sortBy)) throw new SearchkeepError('bad_request', `sortBy must be one of ${GEO_SORT_KEYS.join(', ')}.`);
  const site = findSite(ctx.config, p.site);
  // The steps come from sources with different lags: Cloudflare has yesterday, Search Console's
  // final data ends 2-3 days earlier. A window ending on the newest day had crawls and AI visits
  // but no clicks for its last days, which made Clicks look 10-40% short. By default the window
  // ends on the last day every synced step has; a source more than a week behind (one that stopped
  // syncing) does not hold the others back, and a note names it.
  const latest = await latestByStep(ctx, site.id);
  const synced = [latest.crawled, latest.aiVisits, latest.clicks].filter((d): d is string => d !== null);
  const newest = synced.length ? synced.reduce((a, b) => (a > b ? a : b)) : undefined;
  // A step more than a week behind is left out; the others still end on the same day.
  const current = newest ? synced.filter((d) => daysBetween(d, newest) <= MAX_STEP_LAG_DAYS) : [];
  const aligned = current.length ? current.reduce((a, b) => (a < b ? a : b)) : newest;
  const end = p.end ?? (p.start ? undefined : aligned);
  const r = await resolve(ctx, { ...p, source: 'gsc', searchType: 'web', brand: 'all', ...(end ? { end } : {}) }, { limit: 50 });
  const range = r.range;
  const siteId = r.site.id;
  const big = 5000;
  const [crawled, cited, referrals, gscPages, bingPages, googleAiPages] = await Promise.all([
    ctx.store.queryCrawlers({ siteId, range, groupBy: ['path'], limit: big, ...(p.pageContains ? { pathContains: p.pageContains } : {}) }),
    ctx.store.queryAiCitations(siteId, range, big),
    ctx.store.queryReferrals({ siteId, range, refererHosts: AI_HOSTS, groupBy: ['path'], limit: big }),
    ctx.store.queryPerformance({
      siteId,
      source: 'gsc',
      range,
      dimensions: ['page'],
      filters: p.pageContains ? { pageContains: p.pageContains } : {},
      limit: big,
    }),
    ctx.store.queryPerformance({
      siteId,
      source: 'bing',
      range,
      dimensions: ['page'],
      filters: p.pageContains ? { pageContains: p.pageContains } : {},
      limit: big,
    }),
    // Google's AI Overviews and AI Mode in web search: part of the GSC clicks and impressions above.
    ctx.store.queryPerformance({
      siteId,
      source: 'gsc',
      scope: 'generativeAi',
      range,
      dimensions: ['page'],
      filters: p.pageContains ? { pageContains: p.pageContains } : {},
      limit: big,
    }),
  ]);
  interface Row {
    page: string;
    crawled: number;
    cited: number;
    aiVisits: number;
    clicks: number;
    impressions: number;
    googleAiClicks: number;
    googleAiImpressions: number;
  }
  const rows = new Map<string, Row>();
  const get = (page: string): Row => {
    let row = rows.get(page);
    if (!row) {
      row = { page, crawled: 0, cited: 0, aiVisits: 0, clicks: 0, impressions: 0, googleAiClicks: 0, googleAiImpressions: 0 };
      rows.set(page, row);
    }
    return row;
  };
  const match = (page: string) => !p.pageContains || page.toLowerCase().includes(p.pageContains.toLowerCase());
  for (const c of crawled) if (c.path && match(c.path)) get(c.path).crawled += c.requests;
  for (const c of cited) if (match(c.page)) get(c.page).cited += c.value;
  for (const v of referrals) if (v.path && match(v.path)) get(v.path).aiVisits += v.visits;
  for (const g of [...gscPages, ...bingPages]) {
    if (!g.page) continue;
    const row = get(g.page);
    row.clicks += g.clicks;
    row.impressions += g.impressions;
  }
  for (const g of googleAiPages) {
    if (!g.page) continue;
    const row = get(g.page);
    row.googleAiClicks += g.clicks;
    row.googleAiImpressions += g.impressions;
  }
  const all = [...rows.values()];
  const googleAi = all.reduce((t, x) => ({ clicks: t.clicks + x.googleAiClicks, impressions: t.impressions + x.googleAiImpressions }), {
    clicks: 0,
    impressions: 0,
  });
  const totals = all.reduce(
    (t, x) => ({
      crawled: t.crawled + x.crawled,
      cited: t.cited + x.cited,
      aiVisits: t.aiVisits + x.aiVisits,
      clicks: t.clicks + x.clicks,
    }),
    { crawled: 0, cited: 0, aiVisits: 0, clicks: 0 },
  );
  // Follow pages through the steps, so each step's total only counts pages that reached every
  // earlier step. Steps without any data pass pages through instead of emptying the funnel.
  let reached = all;
  const funnel: GeoFunnelStep[] = GEO_STEPS.map((step) => {
    if (totals[step] === 0) return { step, total: 0, pages: null };
    reached = reached.filter((x) => x[step] > 0);
    return { step, total: reached.reduce((n, x) => n + x[step], 0), pages: reached.length };
  });
  const notes: string[] = [];
  for (const [step, last] of Object.entries(latest) as Array<[GeoStep, string | null]>) {
    if (last !== null && last < range.end)
      notes.push(`${STEP_NAMES[step]} data ends on ${last}, before the window does (${range.end}): that step is short for the last days.`);
  }
  if (totals.crawled === 0)
    notes.push(
      'No AI crawler data: set cloudflareZoneId for this site (the zone must be proxied through Cloudflare) and give the API token Zone Analytics Read.',
    );
  if (totals.cited === 0)
    notes.push(
      'No AI citation data yet. Bing AI Performance is not exposed by the Bing Webmaster API; import its CSV export from the dashboard (Settings → Import) to fill the "cited" step.',
    );
  if (totals.aiVisits === 0)
    notes.push(
      'No AI referral visits: set webAnalyticsSiteTag (Cloudflare Web Analytics) for this site. AI visits are page loads whose referrer is a known AI assistant.',
    );
  if (googleAi.impressions === 0) {
    if (!ctx.config.gsc.generativeAi)
      notes.push("Google's generative AI clicks and impressions are not synced (GSC_GENERATIVE_AI is false).");
    else if (range.end >= GSC_GENERATIVE_AI_SINCE)
      notes.push(
        `No impressions from Google's AI Overviews or AI Mode in this range (Search Console has them from ${GSC_GENERATIVE_AI_SINCE}; a new deployment backfills them over its first syncs).`,
      );
  }
  const crawledNotCited = all
    .filter((x) => x.crawled > 0 && x.cited === 0)
    .sort((a, b) => b.crawled - a.crawled)
    .slice(0, 10)
    .map((x) => x.page);
  return {
    site: siteId,
    range,
    /** The last day with data of each step (null: none synced yet). */
    latestDates: latest,
    totals,
    funnel,
    /** Clicks and impressions from Google's AI Overviews and AI Mode (part of the Search Console ones). */
    googleAi,
    pages: all.sort((a, b) => b[sortBy] - a[sortBy] || b.clicks - a.clicks).slice(0, r.limit),
    insights: { crawledButNeverCited: totals.cited > 0 ? crawledNotCited : [] },
    notes,
  };
}

export interface AiCrawlersParams extends Omit<CommonParams, 'source' | 'brand'> {
  groupBy?: CrawlerQuery['groupBy'];
  crawler?: string;
  pathContains?: string;
}

export async function aiCrawlers(ctx: AnalysisContext, p: AiCrawlersParams) {
  return crawlerTraffic(ctx, p, 'ai');
}

/**
 * Requests from search engine crawlers (Googlebot, Bingbot, ...) recorded by Cloudflare: the
 * closest substitute for Search Console's Crawl stats report, which has no API.
 */
export async function searchCrawlers(ctx: AnalysisContext, p: AiCrawlersParams) {
  return crawlerTraffic(ctx, p, 'search');
}

async function crawlerTraffic(ctx: AnalysisContext, p: AiCrawlersParams, kind: CrawlerKind) {
  const r = await resolve(ctx, { ...p, source: 'gsc', searchType: 'web' }, { days: 7, limit: 50 });
  const groupBy: CrawlerQuery['groupBy'] = p.groupBy && p.groupBy.length > 0 ? p.groupBy : ['crawler'];
  for (const g of groupBy) {
    if (!CRAWLER_GROUPS.includes(g)) throw new SearchkeepError('bad_request', `Unknown groupBy "${g}". Use: ${CRAWLER_GROUPS.join(', ')}.`);
  }
  const range = await crawlerRange(ctx, r.site.id, p, r.range, kind === 'ai' ? 'ai_crawlers' : 'search_crawlers');
  const limit = groupLimit(p, groupBy, range);
  const query = {
    siteId: r.site.id,
    kind,
    range,
    ...(p.crawler ? { crawler: p.crawler } : {}),
    ...(p.pathContains ? { pathContains: p.pathContains } : {}),
  };
  // One row more than returned, to tell whether the limit cut anything.
  const fetched = await ctx.store.queryCrawlers({ ...query, groupBy, limit: limit + 1 });
  const cut = fetched.length > limit;
  const rows = fetched.slice(0, limit);
  // The total covers every request, also those in rows the limit cut.
  const total = cut
    ? ((await ctx.store.queryCrawlers({ ...query, groupBy: [], limit: 1 }))[0]?.requests ?? 0)
    : rows.reduce((s, x) => s + x.requests, 0);
  const notes: string[] = [];
  if (cut) notes.push(cutNote(limit));
  if (rows.length === 0)
    notes.push(
      `No ${kind === 'ai' ? 'AI' : 'search engine'} crawler requests recorded for this range. Check that cloudflareZoneId is set and the zone is proxied (orange cloud).`,
    );
  if (kind === 'search') {
    notes.push(
      'Requests are matched by user agent, so impostors that send a search engine\'s user agent are counted too. Up to 2,000 page × status rows are kept per day; requests to the other pages are summed under "(other pages)".',
    );
  }
  return { site: r.site.id, range, groupBy, totalRequests: total, rows, notes };
}

/** Crawler data has its own latest date; default the window to it rather than to GSC's. */
async function crawlerRange(
  ctx: AnalysisContext,
  siteId: string,
  p: CommonParams,
  fallback: DateRange,
  dataset: 'ai_crawlers' | 'search_crawlers',
): Promise<DateRange> {
  if (p.end || p.start) return fallback;
  const cov = await ctx.store.coverage(siteId);
  const c = cov.find((x) => x.dataset === dataset);
  if (!c?.lastDate) return fallback;
  return { start: addDays(c.lastDate, -(clampDays(p.days, 7) - 1)), end: c.lastDate };
}

export interface AiReferralsParams extends Omit<CommonParams, 'source' | 'brand'> {
  groupBy?: Array<'path' | 'refererHost' | 'date'>;
}

export async function aiReferrals(ctx: AnalysisContext, p: AiReferralsParams) {
  const site = findSite(ctx.config, p.site);
  if (!site.webAnalyticsSiteTag) throw new SearchkeepError('not_configured', 'webAnalyticsSiteTag is not set for this site.');
  const end = p.end ?? (p.start ? undefined : await latestOf(ctx, site.id, ['web_analytics']));
  const r = await resolve(ctx, { ...p, source: 'gsc', searchType: 'web', ...(end ? { end } : {}) }, { limit: 50 });
  const groupBy = p.groupBy && p.groupBy.length > 0 ? p.groupBy : (['refererHost'] as const);
  for (const g of groupBy) {
    if (!['path', 'refererHost', 'date'].includes(g))
      throw new SearchkeepError('bad_request', `Unknown groupBy "${g}". Use: path, refererHost, date.`);
  }
  const limit = groupLimit(p, groupBy, r.range);
  const fetched = await ctx.store.queryReferrals({
    siteId: site.id,
    range: r.range,
    refererHosts: AI_HOSTS,
    groupBy: [...groupBy],
    limit: limit + 1,
  });
  const rows = fetched.slice(0, limit);
  return {
    site: site.id,
    range: r.range,
    rows: rows.map((x) => (x.refererHost ? { ...x, assistant: AI_REFERRER_HOSTS[x.refererHost] ?? x.refererHost } : x)),
    notes: [
      ...(fetched.length > limit ? [cutNote(limit)] : []),
      'AI referrals are Web Analytics page loads whose referrer host is a known AI assistant. Many assistants strip referrers, so this undercounts.',
    ],
  };
}

/** Newest date across the given datasets (from store coverage), or undefined when none has data. */
/** A step whose data ends more than this many days before the newest step's does not move the default window. */
const MAX_STEP_LAG_DAYS = 7;
const STEP_NAMES: Record<GeoStep, string> = {
  crawled: 'AI crawler',
  cited: 'Imported AI citation',
  aiVisits: 'Web Analytics',
  clicks: 'Search Console',
};

/**
 * The last synced day of each funnel step's source. Citations are imported by hand, so they never
 * set the window; their date is reported all the same.
 */
async function latestByStep(ctx: AnalysisContext, siteId: string): Promise<Record<GeoStep, string | null>> {
  const cov = await ctx.store.coverage(siteId);
  const last = (dataset: string) =>
    cov.find((c) => c.dataset === dataset && (dataset !== 'search' || c.source === 'gsc'))?.lastDate ?? null;
  return { crawled: last('ai_crawlers'), aiVisits: last('web_analytics'), clicks: last('search'), cited: last('ai_citations') };
}

async function latestOf(ctx: AnalysisContext, siteId: string, datasets: string[]): Promise<string | undefined> {
  const cov = await ctx.store.coverage(siteId);
  const dates = cov
    .filter((c) => datasets.includes(c.dataset) && (c.dataset !== 'search' || c.source === 'gsc') && c.lastDate)
    .map((c) => c.lastDate!);
  return dates.length ? dates.sort().at(-1) : undefined;
}
